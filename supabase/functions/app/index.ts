// Edge function `app` (verify_jwt = false: every route checks its own rights).
//   GET  /app/pdf?t=<order token>[&n=<ticket id>]   the token is the key
//   POST /app/jobs                                  anyone may ping; only queued work is done
//   POST /app/staff                                 StaffAction from src/lib/api.ts
import { env, later, log, type Order, rpc } from './shared.ts';
import { ticketsPdf } from './pdf.ts';
import { mailJobs } from './mail.ts';
import { pushJobs } from './push.ts';
import { staff } from './staff.ts';

function cors(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') ?? '';
  const allowed = origin === 'https://2mmedia.co' || /^http:\/\/localhost(:\d+)?$/.test(origin);
  return allowed
    ? {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    }
    : { Vary: 'Origin' };
}

const notFound = () => new Response('Ticket not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

async function pdf(url: URL): Promise<Response> {
  const token = url.searchParams.get('t') ?? '';
  const one = url.searchParams.get('n');
  if (!/^[0-9a-f]{40}$/.test(token)) return notFound();
  const order = await rpc<Order | null>('order_by_token', { p_token: token });
  const tickets = order && order.status === 'active' ? order.tickets.filter((t) => t.status === 'valid' && (!one || t.id === one)) : [];
  if (!order || !tickets.length) return notFound();
  const bytes = await ticketsPdf(order, tickets);
  const short = String(tickets.length === 1 ? tickets[0].short : order.code).replace(/[^\w-]/g, '');
  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="2M-Media-${short}.pdf"`, 'Cache-Control': 'no-store' },
  });
}

async function rebuild(): Promise<void> {
  const token = env('GITHUB_TOKEN_SITE');
  // Without a token the request stays queued until the owner adds one.
  if (!token || !(await rpc<boolean>('rebuild_take'))) return;
  let note = 'ok';
  try {
    const res = await fetch(`${env('GITHUB_BASE') || 'https://api.github.com'}/repos/2MMisha/website-main/actions/workflows/deploy.yml/dispatches`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'edge-function', 'X-GitHub-Api-Version': '2022-11-28' },
      body: JSON.stringify({ ref: 'main' }),
      signal: AbortSignal.timeout(10_000),
    });
    await res.body?.cancel();
    if (!res.ok) note = `github ${res.status}`;
  } catch {
    note = 'github unreachable';
  }
  await rpc('rebuild_done', { p_note: note });
}

async function jobs(): Promise<void> {
  const ready = { p_mail: !!env('RESEND_API_KEY'), p_rebuild: !!env('GITHUB_TOKEN_SITE') };
  // A database that does not know push yet takes only two arguments.
  await rpc('set_ready', { ...ready, p_push: !!env('ONESIGNAL_API_KEY') })
    .catch(() => rpc('set_ready', ready))
    .catch((e) => log('set_ready', e));
  // The rebuild first: it is quick and must not wait behind a long queue of letters.
  await rebuild().catch((e) => log('rebuild', e));
  await pushJobs().catch((e) => log('push', e));
  await mailJobs().catch((e) => log('mail', e));
}

async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const route = url.pathname.replace(/\/+$/, '').split('/').pop();
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { ...cors(req), 'Cache-Control': 'no-store' } });
  try {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    if (route === 'pdf' && req.method === 'GET') return await pdf(url);
    if (route === 'jobs' && req.method === 'POST') {
      await later(jobs());
      return json({ ok: true });
    }
    if (route === 'staff' && req.method === 'POST') {
      const a = await staff(req);
      return json(a.body, a.status ?? 200);
    }
    return json({ ok: false, error: 'not_found' }, 404);
  } catch (e) {
    log(['pdf', 'jobs', 'staff'].includes(route ?? '') ? route! : 'route', e);
    return json({ ok: false, error: 'server' }, 500);
  }
}

// LOCAL_PORT is only for running it on a computer; Supabase picks its own.
if (env('LOCAL_PORT')) Deno.serve({ port: Number(env('LOCAL_PORT')) }, handle);
else Deno.serve(handle);
