// The admin panel: sign-in, navigation by hash, one screen at a time.
import { useEffect, useState } from 'preact/hooks';
import { db, staffMe } from '../../lib/api';
import type { StaffMe } from '../../lib/types';
import { SignIn, Setup } from './Auth';
import { errText } from './lib';
import { Confirmer, Toasts, armGuard, clearDirty, isDirty, leaveQuestion } from './ui';
import { EventList } from './Events';
import { EventEditor } from './EventEditor';
import { EventPage } from './EventPage';
import { Halls } from './Halls';
import { Promos } from './Promos';
import { StaffList } from './Staff';
import { Journal, Settings } from './Settings';

// Before anything else: the admin's sign-in is kept apart from the door staff's.
if (typeof window !== 'undefined') db('admin');

const NAV = [['events', 'Мероприятия'], ['halls', 'Залы'], ['promos', 'Скидки'], ['staff', 'Сотрудники'], ['settings', 'Настройки'], ['log', 'Журнал']] as const;

const readHash = () => location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);

/** The route, holding back any move away while there are unsaved changes. */
function useRoute() {
  const [route, set] = useState(readHash);
  useEffect(() => {
    let at: number = history.state?.ad ?? 0;
    history.replaceState({ ad: at }, '');
    let undoing: string | null = null;
    const change = () => {
      const known: number | undefined = history.state?.ad;
      const next = known ?? at + 1;
      if (known === undefined) history.replaceState({ ad: next }, '');
      if (undoing !== null) {
        const target = undoing;
        undoing = null;
        at = next;
        void leaveQuestion().then((yes) => { if (yes) { clearDirty(); location.hash = target; } });
        return;
      }
      if (isDirty() && next !== at) {
        undoing = location.hash;
        history.go(at - next);
        return;
      }
      at = next;
      armGuard();
      set(readHash());
      scrollTo(0, 0);
    };
    addEventListener('hashchange', change);
    return () => removeEventListener('hashchange', change);
  }, []);
  return route;
}

function Panel({ me, onExit }: { me: StaffMe; onExit: () => void }) {
  const route = useRoute();
  const [section = 'events', a, b, c] = route;
  const current = NAV.some(([k]) => k === section) ? section : 'events';
  // The layout editor takes the whole screen width.
  const wide = current === 'halls' && !!b;
  return (
    <>
      <header class="ad-top">
        <a class="ad-brand" href="#/events">2M <span>управление</span></a>
        <nav class="ad-nav" aria-label="Разделы">
          {NAV.map(([k, label]) => <a key={k} href={`#/${k}`} aria-current={current === k ? 'page' : undefined}>{label}</a>)}
          <a href="/staff/?admin">Касса</a>
          <a href="/staff/?admin&scan">Сканер</a>
        </nav>
        <button type="button" class="ad-btn ad-btn-quiet ad-exit" title={me.email ?? ''} onClick={async () => {
          if (isDirty() && !(await leaveQuestion())) return;
          clearDirty();
          onExit();
        }}>Выйти</button>
      </header>
      <main class={wide ? 'ad-main ad-main-wide' : 'ad-main'}>
        {current === 'events' && (!a ? <EventList />
          : a === 'new' ? <EventEditor key="new" id={null} />
          : b === 'edit' ? <EventEditor key={a} id={a} />
          : <EventPage key={a} id={a} tab={b ?? 'orders'} orderId={c} />)}
        {current === 'halls' && <Halls hallId={a} layoutId={b} />}
        {current === 'promos' && <Promos key={b ?? ''} sale={a === 'sale' ? b : undefined} />}
        {current === 'staff' && <StaffList me={me} />}
        {current === 'settings' && <Settings />}
        {current === 'log' && <Journal />}
      </main>
    </>
  );
}

type Auth = { state: 'wait' } | { state: 'out' } | { state: 'setup'; token: string } | { state: 'in'; me: StaffMe } | { state: 'other'; me: StaffMe | null } | { state: 'error'; text: string };

export default function App() {
  const [auth, set] = useState<Auth>({ state: 'wait' });
  const check = async () => {
    set({ state: 'wait' });
    try {
      const { data } = await db().auth.getSession();
      if (!data.session) return set({ state: 'out' });
      const me = await staffMe();
      set(me?.role === 'admin' ? { state: 'in', me } : { state: 'other', me });
    } catch (e) {
      set({ state: 'error', text: errText(e) });
    }
  };
  const exit = async () => {
    await db().auth.signOut({ scope: 'local' });
    set({ state: 'out' });
  };
  useEffect(() => {
    const token = () => /^#setup=(.+)$/.exec(location.hash)?.[1];
    const start = () => { const t = token(); if (t) set({ state: 'setup', token: decodeURIComponent(t) }); else void check(); };
    start();
    const onHash = () => { if (token()) start(); };
    addEventListener('hashchange', onHash);
    const { data } = db().auth.onAuthStateChange((event) => { if (event === 'SIGNED_OUT') set((a) => (a.state === 'setup' ? a : { state: 'out' })); });
    return () => { removeEventListener('hashchange', onHash); data.subscription.unsubscribe(); };
  }, []);

  return (
    <div class="ad">
      {auth.state === 'wait' && <p class="ad-loading ad-center"><span class="ad-spin" aria-hidden="true" /> Загрузка…</p>}
      {auth.state === 'out' && <SignIn onDone={check} />}
      {auth.state === 'setup' && <Setup token={auth.token} onDone={() => { history.replaceState(null, '', '#/events'); void check(); }} />}
      {auth.state === 'in' && <Panel me={auth.me} onExit={exit} />}
      {auth.state === 'other' && (
        <div class="ad-auth">
          <h1>Это панель администратора</h1>
          <p>{auth.me ? `${auth.me.name}, ваш вход — для работы на дверях и в кассе.` : 'У этого входа нет доступа или он отключён.'}</p>
          {auth.me && <p><a class="ad-btn ad-btn-main" href="/staff/">Открыть страницу сотрудников</a></p>}
          <p><button type="button" class="ad-btn" onClick={exit}>Войти под другим адресом</button></p>
        </div>
      )}
      {auth.state === 'error' && (
        <div class="ad-auth">
          <p class="ad-note ad-note-bad" role="alert">{auth.text}</p>
          <p><button type="button" class="ad-btn ad-btn-main" onClick={check}>Повторить</button> <button type="button" class="ad-btn" onClick={exit}>Выйти</button></p>
        </div>
      )}
      <Confirmer />
      <Toasts />
    </div>
  );
}
