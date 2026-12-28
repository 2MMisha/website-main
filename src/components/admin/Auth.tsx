import { useState } from 'preact/hooks';
import { db, staffAction } from '../../lib/api';
import { errText } from './lib';
import { Field, val } from './ui';

const signIn = async (email: string, password: string) => {
  const { error } = await db().auth.signInWithPassword({ email, password });
  if (!error) return;
  if (/invalid login|invalid_credentials/i.test(error.message)) throw new Error('Неверный email или пароль.');
  throw new Error(errText(error));
};

function useForm() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = (run: () => Promise<void>) => async (e: Event) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try { await run(); } catch (x) { setError(errText(x)); }
    setBusy(false);
  };
  return { busy, error, submit };
}

export function SignIn({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [forgot, setForgot] = useState(false);
  const [sent, setSent] = useState(false);
  const f = useForm();
  return (
    <form class="ad-auth" onSubmit={f.submit(async () => {
      if (!email.trim()) throw new Error('Введите email.');
      if (forgot) {
        const r = await staffAction({ action: 'forgot', email: email.trim() });
        if (!r.ok) throw new Error(`Не получилось отправить письмо (${r.error}).`);
        setSent(true);
      } else {
        await signIn(email.trim(), password);
        onDone();
      }
    })}>
      <h1>{forgot ? 'Забыли пароль' : '2M Media: вход'}</h1>
      <Field label="Email"><input type="email" name="email" autocomplete="username" required value={email} onInput={(e) => { setEmail(val(e)); setSent(false); }} /></Field>
      {!forgot && <Field label="Пароль"><input type="password" name="password" autocomplete="current-password" required value={password} onInput={(e) => setPassword(val(e))} /></Field>}
      {f.error && <p class="ad-error" role="alert">{f.error}</p>}
      {sent && <p class="ad-note" role="status">Если это адрес администратора, на него отправлено письмо со ссылкой для нового пароля.</p>}
      <button type="submit" class="ad-btn ad-btn-main" disabled={f.busy}>{f.busy && <span class="ad-spin" aria-hidden="true" />}{forgot ? 'Прислать ссылку' : 'Войти'}</button>
      <button type="button" class="ad-link" onClick={() => { setForgot(!forgot); setSent(false); }}>{forgot ? 'Вернуться ко входу' : 'Забыли пароль'}</button>
    </form>
  );
}

export function Setup({ token, onDone }: { token: string; onDone: () => void }) {
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const f = useForm();
  return (
    <form class="ad-auth" onSubmit={f.submit(async () => {
      if (a.length < 10) throw new Error('Пароль должен быть не короче 10 знаков.');
      if (a !== b) throw new Error('Пароли не совпадают.');
      const r = await staffAction<{ email: string }>({ action: 'setup', token, password: a });
      if (!r.ok) throw new Error({
        bad_link: 'Эта ссылка уже использована или устарела. Вернитесь ко входу и нажмите «Забыли пароль».',
        weak_password: 'Пароль не подходит: нужно от 10 знаков, не слишком длинный.',
        account_exists: 'Этот адрес уже занят другим входом. Пригласите на другой email.',
      }[r.error] ?? `Не получилось сохранить пароль (${r.error}).`);
      await signIn(r.email, a);
      onDone();
    })}>
      <h1>Придумайте пароль</h1>
      <Field label="Новый пароль" hint="Не короче 10 знаков."><input type="password" autocomplete="new-password" required minLength={10} value={a} onInput={(e) => setA(val(e))} /></Field>
      <Field label="Пароль ещё раз"><input type="password" autocomplete="new-password" required value={b} onInput={(e) => setB(val(e))} /></Field>
      {f.error && <p class="ad-error" role="alert">{f.error}</p>}
      <button type="submit" class="ad-btn ad-btn-main" disabled={f.busy}>{f.busy && <span class="ad-spin" aria-hidden="true" />}Сохранить и войти</button>
      <button type="button" class="ad-link" onClick={() => { history.replaceState(null, '', location.pathname); location.reload(); }}>Вернуться ко входу</button>
    </form>
  );
}
