// POST /app/staff: sign-in of door staff and everything about staff accounts.
import { anon, env, Fail, later, log, rpc, service, SITE } from './shared.ts';
import { sendSetupLink } from './mail.ts';

type Body = Record<string, unknown>;
export type Answer = { status?: number; body: Record<string, unknown> };
const ok = (more: Record<string, unknown> = {}): Answer => ({ body: { ok: true, ...more } });
const no = (error: string, status = 400, detail?: unknown): Answer => ({ status, body: { ok: false, error, ...(detail ? { detail } : {}) } });

const STAFF_DOMAIN = '@staff.2mmedia.co'; // made-up addresses: door staff sign in by phone, nothing is mailed there
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isEmail = (s: string) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(s);
const hex = (b: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
const random = (bytes: number) => hex(crypto.getRandomValues(new Uint8Array(bytes)));
const sha256 = async (s: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const isId = (s: string) => /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(s);

/** The same rule as private.norm_phone in the database: 054-123-4567 -> 972541234567. */
function phoneDigits(v: unknown): string {
  let d = str(v, 30).replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('9720')) d = `972${d.slice(4)}`;
  else if (/^0([23489]\d{7}|[57]\d{8})$/.test(d)) d = `972${d.slice(1)}`;
  return /^[1-9]\d{7,14}$/.test(d) ? d : '';
}

/** All the same digit, or a straight run up or down. */
const weak = (p: string) => /^(\d)\1{5}$/.test(p) || '01234567890'.includes(p) || '09876543210'.includes(p);
function newPin(): string {
  const n = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(n);
    if (n[0] >= 4_294_000_000) continue; // no modulo bias
    const pin = String(n[0] % 1_000_000).padStart(6, '0');
    if (!weak(pin)) return pin;
  }
}
/** The PIN to use, or null when the one given is not 6 digits or too easy. */
const pinFrom = (v: unknown) => (v === undefined || v === null || v === '' ? newPin() : typeof v === 'string' && /^\d{6}$/.test(v) && !weak(v) ? v : null);

async function login(b: Body, ip: string): Promise<Answer> {
  const phone = str(b.phone, 30), pin = str(b.pin, 10);
  if (!phone || !/^\d{6}$/.test(pin)) return no('wrong', 401);
  const r = await rpc<{ state: 'ok' | 'wrong' | 'locked'; user_id?: string; email?: string; password?: string; until?: string }>('staff_login_begin', { p_phone: phone, p_pin: pin, p_ip: ip });
  if (r?.state === 'locked') return no('locked', 429, r.until);
  if (r?.state !== 'ok') return no('wrong', 401);
  const { data, error } = await anon().auth.signInWithPassword({ email: r.email!, password: r.password! });
  if (error || !data.session) {
    if (error && (error.status ?? 500) >= 500) throw new Fail('signin', String(error.status));
    return no('wrong', 401);
  }
  await rpc('staff_login_ok', { p_user: r.user_id });
  return ok({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
}

/** The id of the signed-in admin who is asking, or null. */
async function admin(req: Request): Promise<string | null> {
  const token = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
  if (!token) return null;
  const { data, error } = await service().auth.getUser(token);
  if (error || !data.user) return null;
  return (await rpc<string | null>('staff_role', { p_user: data.user.id })) === 'admin' ? data.user.id : null;
}

async function staffRow(id: string) {
  const { data, error } = await service().from('staff').select('user_id, role, active').eq('user_id', id).maybeSingle();
  if (error) throw new Fail('staff', error.code);
  return data as { user_id: string; role: string; active: boolean } | null;
}

/** Revokes every session of a person by signing in as them and signing out everywhere. */
async function signOutEverywhere(email: string, password: string) {
  const client = anon();
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (!error) await client.auth.signOut({ scope: 'global' });
}

async function create(b: Body): Promise<Answer> {
  const name = str(b.name, 120), phone = phoneDigits(b.phone), role = b.role;
  if (!name) return no('name');
  if (!phone) return no('phone');
  if (role !== 'cashier' && role !== 'controller') return no('role');
  const pin = pinFrom(b.pin);
  if (!pin) return no('weak_pin');
  const { data: taken, error: e0 } = await service().from('staff').select('user_id').eq('phone', phone).limit(1);
  if (e0) throw new Fail('staff', e0.code);
  if (taken?.length) return no('phone_taken', 409);
  const auth = service().auth.admin;
  const email = `s${phone}${STAFF_DOMAIN}`;
  const { data, error } = await auth.createUser({ email, password: `${random(24)}aA1!`, email_confirm: true });
  if (error || !data.user) {
    if (error?.code === 'email_exists' || /already/i.test(error?.message ?? '')) return no('phone_taken', 409);
    throw new Fail('createUser', error?.code ?? '');
  }
  const id = data.user.id;
  try {
    const password = await rpc<string>('staff_pin_password', { p_user: id, p_pin: pin });
    const set = await auth.updateUserById(id, { password });
    if (set.error) throw new Fail('updateUser', set.error.code);
    await rpc('staff_upsert', { p_user: id, p_name: name, p_role: role, p_phone: phone, p_email: email });
  } catch (e) {
    const gone = await auth.deleteUser(id);
    if (gone.error) log('deleteUser', new Fail('deleteUser', gone.error.code));
    if (e instanceof Fail && (e.code === 'phone_taken' || e.code === '23505')) return no('phone_taken', 409);
    throw e;
  }
  return ok({ user_id: id, pin });
}

async function setPin(b: Body): Promise<Answer> {
  const id = str(b.user_id, 40);
  const row = isId(id) ? await staffRow(id) : null;
  if (!row) return no('not_found', 404);
  if (row.role === 'admin') return no('not_allowed', 403); // an admin's password is not a PIN
  const pin = pinFrom(b.pin);
  if (!pin) return no('weak_pin');
  const password = await rpc<string>('staff_pin_password', { p_user: id, p_pin: pin });
  const set = await service().auth.admin.updateUserById(id, { password });
  if (set.error || !set.data.user) throw new Fail('updateUser', set.error?.code ?? '');
  if (row.active) await signOutEverywhere(set.data.user.email!, password);
  return ok({ pin });
}

async function update(b: Body, me: string): Promise<Answer> {
  const id = str(b.user_id, 40);
  const row = isId(id) ? await staffRow(id) : null;
  if (!row) return no('not_found', 404);
  const name = b.name === undefined ? null : str(b.name, 120);
  const role = b.role === undefined ? null : b.role;
  const active = typeof b.active === 'boolean' ? b.active : null;
  if (name === '') return no('name');
  if (role !== null && role !== 'admin' && role !== 'cashier' && role !== 'controller') return no('role');
  // Admins are made by invite only (a 6-digit PIN must never open the admin) and have no phone to turn into staff.
  if (role !== null && role !== row.role && (role === 'admin' || row.role === 'admin')) return no('not_allowed', 403);
  if (id === me && active === false) return no('self', 403);
  try {
    await rpc('staff_update', { p_user: id, p_name: name, p_role: role, p_active: active });
  } catch (e) {
    if (e instanceof Fail && (e.code === 'last_admin' || e.code === 'phone')) return no(e.code, 409);
    throw e;
  }
  if (active !== null) {
    const r = await service().auth.admin.updateUserById(id, { ban_duration: active ? 'none' : '876000h' });
    if (r.error) throw new Fail('ban', r.error.code);
  }
  return ok();
}

async function setupLink(email: string, name: string): Promise<string> {
  const token = random(32);
  await rpc('setup_link_make', { p_email: email, p_name: name, p_token_hash: await sha256(token) });
  return `${SITE}/admin/#setup=${token}`;
}

async function invite(b: Body): Promise<Answer> {
  const name = str(b.name, 120), email = str(b.email, 200).toLowerCase();
  if (!name) return no('name');
  if (!isEmail(email) || email.endsWith(STAFF_DOMAIN)) return no('email');
  return ok({ link: await setupLink(email, name) });
}

async function findUser(email: string) {
  for (let page = 1; page <= 100; page++) {
    const { data, error } = await service().auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Fail('listUsers', error.code);
    const user = data.users.find((u) => u.email?.toLowerCase() === email);
    if (user || data.users.length === 0) return user ?? null;
  }
  return null;
}

async function setup(b: Body): Promise<Answer> {
  const token = str(b.token, 100);
  const password = typeof b.password === 'string' ? b.password : '';
  // Checked before the link is used up.
  if (password.length < 10 || new TextEncoder().encode(password).length > 72) return no('weak_password');
  if (!/^[0-9a-f]{64}$/.test(token)) return no('bad_link');
  const link = await rpc<{ email: string; name: string } | null>('setup_link_use', { p_token_hash: await sha256(token) });
  if (!link?.email) return no('bad_link');
  const email = link.email.toLowerCase();
  if (email.endsWith(STAFF_DOMAIN)) return no('account_exists', 409);
  const auth = service().auth.admin;
  let id: string;
  const made = await auth.createUser({ email, password, email_confirm: true });
  if (made.data?.user) id = made.data.user.id;
  else {
    const user = await findUser(email);
    if (!user) throw new Fail('createUser', made.error?.code ?? '');
    const row = await staffRow(user.id);
    if (row && (row.role !== 'admin' || !row.active)) return no('account_exists', 409);
    const set = await auth.updateUserById(user.id, { password, email_confirm: true, ban_duration: 'none' });
    if (set.error) throw new Fail('updateUser', set.error.code);
    id = user.id;
  }
  await rpc('staff_upsert', { p_user: id, p_name: link.name, p_role: 'admin', p_phone: null, p_email: email });
  return ok({ email });
}

/** At most 3 links an hour per admin, remembered on the account itself. */
async function mailNewLink(email: string): Promise<void> {
  const { data, error } = await service().from('staff').select('user_id, name, email').eq('role', 'admin').eq('active', true);
  if (error) throw new Fail('staff', error.code);
  const row = (data as { user_id: string; name: string; email: string | null }[]).find((r) => r.email?.toLowerCase() === email);
  if (!row) return;
  const auth = service().auth.admin;
  const got = await auth.getUserById(row.user_id);
  if (got.error || !got.data.user) throw new Fail('getUser', got.error?.code ?? '');
  const times: number[] = (got.data.user.app_metadata?.forgot ?? []).filter((t: number) => Date.now() - t < 3_600_000);
  if (times.length >= 3) return;
  const set = await auth.updateUserById(row.user_id, { app_metadata: { forgot: [...times, Date.now()] } });
  if (set.error) throw new Fail('updateUser', set.error.code);
  await sendSetupLink(email, await setupLink(email, row.name));
}

async function forgot(b: Body): Promise<Answer> {
  const email = str(b.email, 200).toLowerCase();
  // The same pause and the same answer whoever asks; the work goes on behind it.
  const pause = new Promise((r) => setTimeout(r, 900));
  if (env('RESEND_API_KEY') && isEmail(email)) await later(mailNewLink(email).catch((e) => log('forgot', e)));
  await pause;
  return ok();
}

export async function staff(req: Request): Promise<Answer> {
  const text = await req.text();
  let b: Body;
  try {
    b = text.length <= 4000 ? JSON.parse(text) : null;
  } catch {
    return no('bad_request');
  }
  if (!b || typeof b !== 'object') return no('bad_request');
  // Read the way the database reads it, so its limit counts the visitor and not this function.
  const ip = req.headers.get('cf-connecting-ip')?.trim() || req.headers.get('x-forwarded-for')?.split(',')[0].trim() || '';
  if (b.action === 'login') return login(b, ip);
  if (b.action === 'setup') return setup(b);
  if (b.action === 'forgot') return forgot(b);
  if (!['create', 'invite_admin', 'set_pin', 'update'].includes(String(b.action))) return no('bad_request');
  const me = await admin(req);
  if (!me) return no('forbidden', 403);
  if (b.action === 'create') return create(b);
  if (b.action === 'invite_admin') return invite(b);
  if (b.action === 'set_pin') return setPin(b);
  return update(b, me);
}
