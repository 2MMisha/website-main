import { Fragment } from 'preact';
import { useState } from 'preact/hooks';
import { db, staffAction } from '../../lib/api';
import { normPhone, timeRange } from '../../lib/format';
import type { Texts } from './texts';
import { isOffline, within } from './util';

export function SignIn({ t, onDone }: { t: Texts; onDone: () => void }) {
  const [admin, setAdmin] = useState(false);
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: Event) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (admin) {
        const { error: err } = await within(db('staff').auth.signInWithPassword({ email: email.trim(), password }), 12000);
        if (err) return setError(isOffline(err) || err.status === 0 ? t.noConnection : t.wrongPassword);
      } else {
        const r = await within(staffAction<{ access_token: string; refresh_token: string }>({ action: 'login', phone: normPhone(phone), pin }), 12000);
        if (!r.ok) {
          setPin('');
          if (r.error === 'locked') return setError(t.locked(typeof r.detail === 'string' ? timeRange(r.detail) : ''));
          return setError(r.error === 'wrong' ? t.wrongPin : t.serverError);
        }
        const { error: err } = await within(db('staff').auth.setSession({ access_token: r.access_token, refresh_token: r.refresh_token }), 12000);
        if (err) return setError(isOffline(err) ? t.noConnection : t.serverError);
      }
      onDone();
    } catch (err) {
      setError(isOffline(err) ? t.noConnection : t.serverError);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form class="st-signin" onSubmit={submit}>
      <h1>{t.staffTitle}</h1>
      {/* Keys: the PIN field's limits must not stick to a reused password field. */}
      {admin ? (
        <Fragment key="admin">
          <label class="st-label" for="st-email">{t.email}</label>
          <input id="st-email" class="st-input" type="email" dir="ltr" autocomplete="username" required value={email} onInput={(e) => setEmail(e.currentTarget.value)} />
          <label class="st-label" for="st-pass">{t.password}</label>
          <input id="st-pass" class="st-input" type="password" dir="ltr" autocomplete="current-password" required value={password} onInput={(e) => setPassword(e.currentTarget.value)} />
        </Fragment>
      ) : (
        <Fragment key="staff">
          <label class="st-label" for="st-phone">{t.phone}</label>
          <input id="st-phone" class="st-input" type="tel" inputMode="tel" dir="ltr" autocomplete="username" required placeholder="05X-XXX-XXXX" value={phone} onInput={(e) => setPhone(e.currentTarget.value)} />
          <label class="st-label" for="st-pin">{t.pin}</label>
          <input
            id="st-pin" class="st-input st-code" type="password" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} dir="ltr" autocomplete="current-password" required value={pin}
            onInput={(e) => {
              const el = e.currentTarget;
              el.value = el.value.replace(/\D/g, '');
              setPin(el.value);
            }}
          />
        </Fragment>
      )}
      {error && <p class="st-error" role="alert">{error}</p>}
      <button type="submit" class="st-btn st-main" disabled={busy || (!admin && pin.length !== 6)}>{busy ? t.signingIn : t.signIn}</button>
      <button type="button" class="st-link" onClick={() => { setAdmin(!admin); setError(''); }}>{admin ? t.staffLink : t.adminLink}</button>
    </form>
  );
}
