import { useEffect, useRef, useState } from 'preact/hooks';
import QrScanner from 'qr-scanner';
import { dateTime } from '../../lib/format';
import type { Lang } from '../../lib/config';
import type { Texts } from './texts';
import type { Gate, LogEntry } from './useGate';
import { shortCode, useWakeLock } from './util';

type Cam = 'starting' | 'on' | 'denied' | 'failed';
const inApp = () => navigator.userAgent.includes('2MStaffApp'); // the Android app, see android/
const SAME_CODE_REST = 2500; // a ticket still held to the camera is not a new scan

export function Scanner({ gate, t, lang, eventId }: { gate: Gate; t: Texts; lang: Lang; eventId: string }) {
  useWakeLock();
  const video = useRef<HTMLVideoElement>(null);
  const scanner = useRef<QrScanner | null>(null);
  const last = useRef({ code: '', at: 0 });
  const fresh = useRef(gate);
  fresh.current = gate;
  const [cam, setCam] = useState<Cam>('starting');
  const [torch, setTorch] = useState<boolean | null>(null); // null = no torch
  const [attempt, setAttempt] = useState(0);
  const [typed, setTyped] = useState('');

  useEffect(() => {
    if (!video.current) return;
    let gone = false;
    setCam('starting');
    setTorch(null);
    // In the app, read codes with the page's own decoder: WebView's built-in one goes through Google's services,
    // which can fail or be missing.
    if (inApp()) QrScanner['_disableBarcodeDetector'] = true;
    const s = new QrScanner(
      video.current,
      ({ data }) => {
        const code = data.trim();
        const now = Date.now();
        if (code === last.current.code && now - last.current.at < SAME_CODE_REST) {
          last.current.at = now;
          return;
        }
        if (!code || fresh.current.isOpen()) return;
        last.current = { code, at: now };
        void fresh.current.check(code);
      },
      { preferredCamera: 'environment', maxScansPerSecond: 8, highlightScanRegion: true, returnDetailedScanResult: true },
    );
    scanner.current = s;
    s.start().then(
      async () => {
        if (gone) return;
        setCam('on');
        if (await s.hasFlash().catch(() => false)) if (!gone) setTorch(false);
      },
      async () => {
        // qr-scanner hides the reason: ask the camera again to learn it.
        let denied = false;
        try {
          (await navigator.mediaDevices.getUserMedia({ video: true })).getTracks().forEach((x) => x.stop());
        } catch (e) {
          denied = ['NotAllowedError', 'SecurityError'].includes((e as DOMException)?.name);
        }
        if (!gone) setCam(denied ? 'denied' : 'failed');
      },
    );
    return () => {
      gone = true;
      s.destroy();
      scanner.current = null;
    };
  }, [attempt]);

  const submit = (e: Event) => {
    e.preventDefault();
    if (typed.length !== 9 || gate.isOpen()) return;
    void gate.check(typed);
    setTyped('');
    (document.activeElement as HTMLElement | null)?.blur();
  };

  const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const steps = inApp() ? ([['Android', t.appSteps]] as const) : ([['iPhone', t.iphoneSteps], ['Android', t.androidSteps]] as const);
  const log = gate.log.filter((x) => x.event === eventId);

  return (
    <div>
      <div class={`st-camera${cam === 'denied' || cam === 'failed' ? ' st-camera-off' : ''}`}>
        <video ref={video} playsInline muted />
        {cam === 'starting' && <p class="st-camera-msg">{t.startingCamera}</p>}
        {cam === 'on' && torch !== null && (
          <button type="button" class={`st-torch${torch ? ' st-on' : ''}`} aria-pressed={torch} onClick={() => scanner.current?.toggleFlash().then(() => setTorch(!!scanner.current?.isFlashOn()))}>
            {t.torch}
          </button>
        )}
      </div>
      {cam === 'on' && <p class="st-hint">{t.aim}</p>}
      {(cam === 'denied' || cam === 'failed') && (
        <div class="st-box st-box-alert" role="alert">
          <h3>{cam === 'denied' ? t.cameraDenied : t.cameraMissing}</h3>
          {cam === 'denied' ? (
            (ios ? steps : [...steps].reverse()).map(([device, list]) => (
              <div key={device}>
                <p class="st-label">{device}</p>
                <ol>{list.map((x) => <li key={x}>{x}</li>)}</ol>
              </div>
            ))
          ) : (
            <p>{t.cameraMissingText}</p>
          )}
          <button type="button" class="st-btn st-main" onClick={() => setAttempt((n) => n + 1)}>{t.retryCamera}</button>
        </div>
      )}

      <form class="st-box" onSubmit={submit}>
        <label class="st-label" for="st-code">{t.manual}</label>
        <p class="st-help">{t.shortCode}</p>
        <div class="st-row">
          <input
            id="st-code" class="st-input st-code" dir="ltr" value={typed} placeholder="XXXX-XXXX" maxLength={9}
            autocapitalize="characters" autocomplete="off" autocorrect="off" spellcheck={false} enterkeyhint="go"
            onInput={(e) => {
              const el = e.currentTarget;
              el.value = shortCode(el.value);
              setTyped(el.value);
            }}
          />
          <button type="submit" class="st-btn st-main st-auto" disabled={typed.length !== 9}>{t.check}</button>
        </div>
      </form>

      <div class="st-box">
        <p class="st-label">{t.lastScans}</p>
        {!log.length && <p class="st-help">{t.noScans}</p>}
        <ul class="st-log">
          {log.map((x) => <LogRow key={`${x.at}${x.code}`} x={x} t={t} lang={lang} />)}
        </ul>
      </div>
    </div>
  );
}

function LogRow({ x, t, lang }: { x: LogEntry; t: Texts; lang: Lang }) {
  const word = { ok: t.okTitle, unpaid: t.unpaidTitle, used: t.usedTitle, cancelled: t.cancelledTitle, wrong_event: t.wrongEventTitle, not_found: t.notFoundTitle, noanswer: t.noAnswerTitle }[x.state];
  const tone = x.state === 'ok' ? 'ok' : x.state === 'unpaid' ? 'warn' : 'bad';
  return (
    <li>
      <span class={`st-dot st-${tone}`} aria-hidden="true">{tone === 'ok' ? '✓' : tone === 'warn' ? '₪' : '✕'}</span>
      <span class="st-log-main">
        <strong>{word}</strong>
        <span><bdi>{x.name}</bdi> <bdi dir="ltr">{x.label}</bdi></span>
      </span>
      <time>{dateTime(new Date(x.at).toISOString(), lang).split(', ').pop()}</time>
    </li>
  );
}
