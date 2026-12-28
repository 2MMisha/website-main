// What the routes share: keys, the service client, database calls and the data shapes
// (a copy of the parts of src/lib/types.ts used here; a deployed function only sees its own folder).
import { createClient } from '@supabase/supabase-js';

export type Lang = 'en' | 'ru' | 'he';
export type L10n = Partial<Record<Lang, string>>;
export interface Ticket {
  id: string; code: string; short: string; n: number; type_name: L10n;
  place: 'row' | 'table' | null; row: string | null; seat: string | null;
  price: number; amount: number; paid: boolean; status: 'valid' | 'cancelled';
}
export interface Order {
  id: string; code: string; token: string; lang: Lang; name: string; created_at: string;
  status: 'active' | 'cancelled'; total: number; due: number;
  event: {
    title: L10n; place: L10n; address: L10n; starts_at: string; ends_at: string | null; poster_small: string | null;
    status: string; map_url: string; pay_note: L10n;
  };
  tickets: Ticket[];
  phone?: string; email?: string; // only from order_for_mail
}

export const SITE = 'https://2mmedia.co';
export const env = (k: string) => Deno.env.get(k) || '';

const keyFrom = (old: string, json: string) => {
  if (env(old)) return env(old);
  try {
    const keys = JSON.parse(env(json));
    return String(keys.default ?? Object.values(keys)[0] ?? '');
  } catch {
    return '';
  }
};
const noSession = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
export const service = () => createClient(env('SUPABASE_URL'), keyFrom('SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SECRET_KEYS'), noSession);
/** A fresh anon client, so one person's sign-in never sticks to the service client. */
export const anon = () => createClient(env('SUPABASE_URL'), keyFrom('SUPABASE_ANON_KEY', 'SUPABASE_PUBLISHABLE_KEYS'), noSession);

/** Codes only, also in the log: database messages may quote what a person typed. */
export class Fail extends Error {
  constructor(public where: string, public code = '') {
    super(`${where} ${code}`);
  }
}
export async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await service().rpc(fn, args);
  // P0001 is our own `raise exception 'phone_taken'`: a bare word, safe to keep as the code.
  if (error) throw new Fail(fn, error.code === 'P0001' && /^[a-z_]{1,40}$/.test(error.message) ? error.message : error.code);
  return data as T;
}
export const log = (where: string, e: unknown) =>
  console.error(where, e instanceof Fail ? e.message : e instanceof Error ? e.name : 'error');

/** Run after the answer has gone out (in Supabase), or right away (local run). */
export async function later(work: Promise<unknown>): Promise<void> {
  const rt = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;
  if (rt) rt.waitUntil(work);
  else await work;
}

export const pick = (v: L10n | null | undefined, lang: Lang): string =>
  v?.[lang] || v?.[lang === 'he' ? 'en' : lang === 'en' ? 'he' : 'en'] || v?.ru || v?.he || v?.en || '';
export const money = (n: number) => `${Number.isInteger(Number(n)) ? Number(n) : Number(n).toFixed(2)} ₪`;
const LOCALE = { ru: 'ru-RU', en: 'en-GB', he: 'he-IL' };
export function when(iso: string, lang: Lang): { date: string; time: string } {
  const d = new Date(iso);
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(LOCALE[lang], { timeZone: 'Asia/Jerusalem', ...o }).format(d);
  const date = f({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return { date: date.charAt(0).toUpperCase() + date.slice(1), time: f({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) };
}
