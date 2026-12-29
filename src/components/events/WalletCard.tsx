// A picture of one ticket, to keep in the phone. Google Wallet makes a pass from its QR code, so no wallet account is needed.
// An iPhone does the same only with Apple Intelligence, which knows neither Russian nor Hebrew: there the picture stays in Photos.
// It is drawn on the page: nothing is sent anywhere.
import { useEffect, useRef, useState } from 'preact/hooks';
import QRCode from 'qrcode';
import type { Lang } from '../../lib/config';
import { eventsText } from '../../i18n/events';

export interface WalletTicket { code: string; short: string; title: string; when: string; place: string; type: string; seat: string }

const W = 1080, PAD = 72;
const DISPLAY = 'Montserrat, Rubik, sans-serif', MONO = '"JetBrains Mono", Rubik, monospace';

async function draw(x: WalletTicket, lang: Lang): Promise<Blob> {
  const parts = [
    { text: x.title, size: 76, weight: 900, color: '#f3f1ea', gap: 0, lines: 4 },
    { text: x.when, size: 46, weight: 700, color: '#ffe500', gap: 30, lines: 2 },
    { text: x.place, size: 36, weight: 500, color: '#f3f1ea', gap: 14, lines: 2 },
    { text: x.seat, size: 68, weight: 900, color: '#0a0a0a', gap: 0, lines: 2 },
    { text: x.type, size: 44, weight: 700, color: '#0a0a0a', gap: 16, lines: 2 },
    { text: x.short, size: 40, weight: 700, color: '#4a4a45', gap: 16, lines: 1, mono: true },
  ];
  const fontOf = (p: { weight: number; mono?: boolean }, size: number) => `${p.weight} ${size}px ${p.mono ? MONO : DISPLAY}`;
  await Promise.allSettled(parts.map((p) => document.fonts.load(fontOf(p, p.size), p.text)));

  const canvas = document.createElement('canvas');
  const c = canvas.getContext('2d')!;
  /** Lines that fit the width; the letters get smaller until all of the text fits. */
  const fit = (p: (typeof parts)[number]) => {
    for (let size = p.size; ; size -= 4) {
      c.font = fontOf(p, size);
      const rows: string[] = [];
      for (const word of p.text.split(/\s+/).filter(Boolean)) {
        const longer = rows.length ? `${rows.at(-1)} ${word}` : word;
        if (rows.length && c.measureText(longer).width <= W - PAD * 2) rows[rows.length - 1] = longer;
        else rows.push(word);
      }
      if (size <= 24 || (rows.length <= p.lines && rows.every((r) => c.measureText(r).width <= W - PAD * 2))) return { ...p, size, rows };
    }
  };
  const laid = parts.map(fit);
  const heightOf = (list: typeof laid) => list.reduce((sum, p) => sum + (p.rows.length ? p.gap + p.rows.length * p.size * 1.2 : 0), 0);
  const top = laid.slice(0, 3), bottom = laid.slice(3);
  const QR = 800, band = PAD * 2 + heightOf(top);
  canvas.width = W;
  canvas.height = Math.ceil(band + 40 + QR + 24 + heightOf(bottom) + PAD);

  c.fillStyle = '#ffffff';
  c.fillRect(0, 0, W, canvas.height);
  c.fillStyle = '#0a0a0a';
  c.fillRect(0, 0, W, band);
  c.direction = lang === 'he' ? 'rtl' : 'ltr';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  const write = (list: typeof laid, from: number) => {
    let y = from;
    for (const p of list) {
      if (!p.rows.length) continue;
      y += p.gap;
      c.font = fontOf(p, p.size);
      c.fillStyle = p.color;
      for (const row of p.rows) {
        c.fillText(row, W / 2, y + p.size * 0.6);
        y += p.size * 1.2;
      }
    }
  };
  write(top, PAD);
  const qr = document.createElement('canvas');
  await QRCode.toCanvas(qr, x.code, { width: QR, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#0a0a0a', light: '#ffffff' } });
  c.drawImage(qr, (W - QR) / 2, band + 40, QR, QR);
  write(bottom, band + 40 + QR + 24);
  return new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('no picture'))), 'image/png'));
}

export const phone = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) ? 'ios'
    : /Android/.test(navigator.userAgent) ? 'android' : null;

export function WalletCard({ ticket, lang, onClose }: { ticket: WalletTicket; lang: Lang; onClose: () => void }) {
  const t = eventsText[lang].wallet;
  const dialog = useRef<HTMLDialogElement>(null);
  const [file, setFile] = useState<File>();
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  const [device] = useState(phone);

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let url = '', gone = false;
    draw(ticket, lang).then((blob) => {
      if (gone) return;
      url = URL.createObjectURL(blob);
      setFile(new File([blob], `2m-ticket-${ticket.short}.png`, { type: 'image/png' }));
      setSrc(url);
    }, () => !gone && setFailed(true));
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, []);

  // A download on an iPhone lands in Files, not in Photos: its share sheet saves to Photos.
  const sheet = device === 'ios' && !!file && !!navigator.canShare?.({ files: [file] });
  const share = () => navigator.share({ files: [file!] }).catch(() => {}); // closed without saving
  const steps = [
    ...(device === 'android' ? [] : [{ key: 'ios', name: 'iPhone', list: [device === 'ios' && !sheet ? t.iosHold : t.iosSave, t.iosShow] }]),
    ...(device === 'ios' ? [] : [{ key: 'android', name: 'Android', list: [t.androidSave, t.androidAdd] }]),
  ];

  return (
    <dialog ref={dialog} class="ev ev-wallet" aria-labelledby="ev-wallet-title" onClose={onClose} onClick={(e) => e.target === e.currentTarget && dialog.current?.close()}>
      <div class="ev-wallet-in">
        <header>
          <h2 class="ev-h3" id="ev-wallet-title">{t.title}</h2>
          <button type="button" class="ev-close" aria-label={t.close} onClick={() => dialog.current?.close()}>×</button>
        </header>
        <div class="ev-wallet-body">
          <div class="ev-wallet-pic">
            {src ? <img src={src} alt={`${ticket.title}, ${ticket.seat || ticket.type}, ${ticket.short}`} /> : <p role="status">{failed ? t.failed : t.making}</p>}
          </div>
          <div>
            {src && (sheet ? <button type="button" class="btn ev-btn" onClick={share}>{t.save}</button>
              : device !== 'ios' && <a class="btn ev-btn" href={src} download={file!.name}>{t.save}</a>)}
            {!device && <p>{t.openOnPhone}</p>}
            {steps.map((s) => (
              <div key={s.key}>
                {!device && <p class="ev-wallet-phone">{s.name}</p>}
                <ol>{s.list.map((x) => <li key={x}>{x}</li>)}</ol>
              </div>
            ))}
            {device !== 'android' && t.iosExtra && <p class="ev-hint">{t.iosExtra}</p>}
            {device !== 'ios' && <p class="ev-hint">{t.noButton}</p>}
          </div>
        </div>
      </div>
    </dialog>
  );
}
