import { useEffect, useRef, useState } from 'preact/hooks';
import { db, staffEvents, staffMe } from '../../lib/api';
import { LANGS, TZ, type Lang } from '../../lib/config';
import { dateShort, timeRange, tr } from '../../lib/format';
import type { StaffEvent, StaffMe } from '../../lib/types';
import { Desk } from './Desk';
import { Result } from './Result';
import { Scanner } from './Scanner';
import { SignIn } from './SignIn';
import { TEXTS, type Texts } from './texts';
import { useGate } from './useGate';
import { load, save, unlockSound, within } from './util';
import './staff.css';

const firstLang = (): Lang => {
  const stored = load<Lang | null>('st-lang', null);
  if (stored && LANGS.includes(stored)) return stored;
  for (const l of navigator.languages ?? [navigator.language]) {
    const two = l.slice(0, 2).toLowerCase();
    if (two === 'he' || two === 'iw') return 'he';
    if (two === 'ru' || two === 'en') return two;
  }
  return 'en';
};

// Opened from the admin panel: the admin's own sign-in, straight at the cash desk (/staff/?admin&e=<event>)
// or at the scanner (&scan).
const asked = new URLSearchParams(location.search);
const AREA = asked.has('admin') ? 'admin' : 'staff';

type Session = { k: 'loading' } | { k: 'out'; notStaff?: boolean } | { k: 'offline' } | { k: 'in'; me: StaffMe };

export default function StaffApp() {
  const [lang, setLang] = useState<Lang>(firstLang);
  const [session, setSession] = useState<Session>({ k: 'loading' });
  const t = TEXTS[lang];

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr';
  }, [lang]);
  const choose = (l: Lang) => {
    setLang(l);
    save('st-lang', l);
  };

  const enter = async () => {
    setSession({ k: 'loading' });
    try {
      const { data } = await within(db(AREA).auth.getSession(), 10000);
      if (!data.session) {
        if (AREA === 'admin') return location.replace('/admin/');
        return setSession({ k: 'out' });
      }
      const me = await within(staffMe(), 10000);
      if (me) return setSession({ k: 'in', me });
      await db().auth.signOut({ scope: 'local' });
      setSession({ k: 'out', notStaff: true });
    } catch {
      setSession({ k: 'offline' });
    }
  };
  const signOut = async () => {
    await db().auth.signOut({ scope: 'local' }).catch(() => {});
    setSession({ k: 'out' });
  };
  useEffect(() => {
    void enter();
    const { data } = db(AREA).auth.onAuthStateChange((e) => {
      if (e === 'SIGNED_OUT') setSession((s) => (s.k === 'in' ? { k: 'out' } : s));
    });
    document.addEventListener('pointerdown', unlockSound);
    return () => {
      data.subscription.unsubscribe();
      document.removeEventListener('pointerdown', unlockSound);
    };
  }, []);

  const langSwitch = (
    <div class="st-langs" role="group" aria-label="Language">
      {(['ru', 'he', 'en'] as const).map((l) => (
        <button type="button" key={l} lang={l} aria-pressed={l === lang} onClick={() => choose(l)}>
          {{ ru: 'RU', he: 'עב', en: 'EN' }[l]}
        </button>
      ))}
    </div>
  );

  if (session.k === 'in') return <Inside me={session.me} t={t} lang={lang} langSwitch={langSwitch} onSignOut={signOut} />;
  return (
    <main class="st-app">
      <div class="st-top-plain">
        <span class="st-brand">2M <span>MEDIA</span></span>
        {langSwitch}
      </div>
      {session.k === 'loading' && <p class="st-center">{t.loading}</p>}
      {session.k === 'offline' && (
        <div class="st-signin">
          <p class="st-error" role="alert">{t.noConnection}</p>
          <button type="button" class="st-btn st-main" onClick={enter}>{t.retry}</button>
          <button type="button" class="st-link" onClick={signOut}>{t.signOut}</button>
        </div>
      )}
      {session.k === 'out' && (
        <>
          {session.notStaff && <p class="st-error st-center" role="alert">{t.notStaff}</p>}
          <SignIn t={t} onDone={enter} />
        </>
      )}
    </main>
  );
}

const day = (iso: string | number) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const isToday = (e: StaffEvent) => {
  const today = day(Date.now());
  return day(e.starts_at) <= today && today <= day(e.ends_at ?? e.starts_at);
};
/** Today's only event wins; otherwise the one chosen before, if it still makes sense. */
function preselect(events: StaffEvent[]): string | null {
  const today = events.filter((e) => e.status === 'published' && isToday(e));
  if (today.length === 1) return today[0]!.id;
  const before = load<string | null>('st-event', null);
  return (today.length ? today : events).some((e) => e.id === before) ? before : null;
}

function Inside({ me, t, lang, langSwitch, onSignOut }: { me: StaffMe; t: Texts; lang: Lang; langSwitch: preact.JSX.Element; onSignOut: () => void }) {
  const [events, setEvents] = useState<StaffEvent[] | null>(null);
  const [offline, setOffline] = useState(false);
  const [eventId, setEventId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [tab, setTab] = useState<'scan' | 'desk'>(AREA === 'admin' && !asked.has('scan') ? 'desk' : 'scan');
  const [deskSeen, setDeskSeen] = useState(tab === 'desk');
  const [sound, setSound] = useState(() => load('st-sound', true));
  const chosen = useRef(false);

  const refresh = async () => {
    try {
      const list = await within(staffEvents(), 10000);
      setEvents(list);
      setOffline(false);
      if (!chosen.current) {
        chosen.current = true;
        setEventId(list.find((e) => e.id === asked.get('e'))?.id ?? preselect(list));
      }
    } catch {
      setOffline(true);
    }
  };
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => document.visibilityState === 'visible' && void refresh(), 10000);
    return () => clearInterval(timer);
  }, []);

  const event = events?.find((e) => e.id === eventId) ?? null;
  const gate = useGate(event?.id ?? '', sound, () => void refresh());
  const desk = me.role !== 'controller';
  const pick = (id: string) => {
    setEventId(id);
    save('st-event', id);
    setPicking(false);
  };
  const sorted = [...(events ?? [])].sort((a, b) => Number(isToday(b)) - Number(isToday(a)) || a.starts_at.localeCompare(b.starts_at));
  const showPicker = picking || (!!events && !event);

  return (
    <div class="st-app">
      <header class="st-header">
        <div class="st-who">
          <span class="st-who-name">
            <bdi>{me.name}</bdi>
            <small>{t.role[me.role]}</small>
          </span>
          <button type="button" class="st-icon" aria-pressed={sound} aria-label={sound ? t.soundOn : t.soundOff} title={sound ? t.soundOn : t.soundOff} onClick={() => { setSound(!sound); save('st-sound', !sound); }}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 9h4l5-4v14l-5-4H4z" />
              {sound ? <path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a9 9 0 0 1 0 12" /> : <path d="M16 9l6 6M22 9l-6 6" />}
            </svg>
          </button>
          {AREA === 'admin' ? <a class="st-link" href="/admin/">{t.toAdmin}</a> : (
            <button type="button" class="st-icon" aria-label={t.signOut} title={t.signOut} onClick={() => confirm(t.signOutAsk) && onSignOut()}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H4v16h6M14 8l4 4-4 4M18 12H9" /></svg>
            </button>
          )}
          {langSwitch}
        </div>
        {event && (
          <button type="button" class="st-event" onClick={() => setPicking(!picking)} aria-expanded={picking}>
            <span class="st-event-title">
              <strong><bdi>{tr(event.title, lang)}</bdi></strong>
              <small>{dateShort(event.starts_at, lang)} · {timeRange(event.starts_at, event.ends_at)} · {t.changeEvent}</small>
            </span>
            <span class="st-count"><b>{event.entered}</b><small>{t.entered}</small></span>
            <span class="st-count"><b>{event.sold}</b><small>{t.sold}</small></span>
          </button>
        )}
        {offline && <p class="st-offline" role="status">{t.countersOld}</p>}
      </header>

      <main class="st-main-area">
        {!events && <p class="st-center">{offline ? t.noConnection : t.loading}</p>}
        {!events && offline && <button type="button" class="st-btn st-main" onClick={refresh}>{t.retry}</button>}
        {showPicker && (
          <div class="st-picker">
            <h2>{t.chooseEvent}</h2>
            {!sorted.length && <p>{t.noEvents}</p>}
            {sorted.map((e) => (
              <button type="button" key={e.id} class={`st-card${e.id === eventId ? ' st-on' : ''}`} onClick={() => pick(e.id)}>
                <strong><bdi>{tr(e.title, lang)}</bdi></strong>
                <small>
                  {isToday(e) && <b class="st-tag">{t.today}</b>}
                  {e.status === 'cancelled' && <b class="st-tag st-tag-bad">{t.cancelledEvent}</b>}
                  {dateShort(e.starts_at, lang)} · {timeRange(e.starts_at, e.ends_at)}
                </small>
              </button>
            ))}
          </div>
        )}
        {event && !showPicker && tab === 'scan' && <Scanner gate={gate} t={t} lang={lang} eventId={event.id} />}
        {event && desk && deskSeen && (
          <div hidden={showPicker || tab !== 'desk'}>
            <Desk key={event.id} event={event} gate={gate} t={t} lang={lang} onChanged={() => void refresh()} />
          </div>
        )}
      </main>

      {event && desk && !showPicker && (
        <nav class="st-tabs">
          <button type="button" aria-current={tab === 'scan' ? 'page' : undefined} onClick={() => setTab('scan')}>{t.tabScan}</button>
          <button type="button" aria-current={tab === 'desk' ? 'page' : undefined} onClick={() => { setTab('desk'); setDeskSeen(true); }}>{t.tabDesk}</button>
        </nav>
      )}
      <Result gate={gate} t={t} lang={lang} />
    </div>
  );
}
