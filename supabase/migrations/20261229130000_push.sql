-- No more letters to the owner about sales: once a day the admins get a push notification (OneSignal) with the
-- results of the day, on every day with upcoming events, also when nothing was sold. Letters to buyers stay.
-- Safe to run more than once.

alter table public.settings drop column if exists notify_email;
alter table public.settings add column if not exists push_app_id text not null default '';
alter table public.settings add column if not exists push_ready boolean not null default false; -- set by the edge function
alter table public.settings drop constraint if exists settings_push_app_id_check;
alter table public.settings add constraint settings_push_app_id_check
  check (push_app_id = '' or push_app_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
grant update (pay_note, push_app_id) on public.settings to authenticated;

create table if not exists public.push_outbox (
  id bigint generated always as identity primary key,
  key uuid not null default gen_random_uuid(), -- idempotency key: a resend is not shown twice
  data jsonb not null, -- the span of a summary: from, to
  status text not null default 'new' check (status in ('new', 'sending', 'sent', 'failed', 'off')),
  tries int not null default 0,
  error text,
  created_at timestamptz not null default now(),
  taken_at timestamptz,
  sent_at timestamptz
);
create index if not exists push_outbox_status_idx on public.push_outbox (status) where status in ('new', 'sending');

alter table public.push_outbox enable row level security;
revoke all on table public.push_outbox from public, anon, authenticated;
revoke all on sequence public.push_outbox_id_seq from public, anon, authenticated;
grant select on public.push_outbox to authenticated;
grant all on public.push_outbox to service_role;
drop policy if exists admin_read on public.push_outbox;
create policy admin_read on public.push_outbox for select to authenticated using ((select private.is_admin()));

drop trigger if exists push_outbox_ping on public.push_outbox;
create trigger push_outbox_ping after insert on public.push_outbox
  for each statement execute function private.on_ping();

create or replace function private.tick() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.mail_outbox m
              where m.status = 'new' or (m.status = 'sending' and m.taken_at < now() - interval '5 minutes'))
     or exists (select 1 from public.push_outbox p
              where p.status = 'new' or (p.status = 'sending' and p.taken_at < now() - interval '5 minutes'))
     or exists (select 1 from private.site_rebuild r where r.changed_at > coalesce(r.asked_at, '-infinity'::timestamptz)) then
    perform private.ping();
  end if;
end $$;

-- What happened between two moments. Counted when it is sent. No names or phones.
create or replace function private.summary_json(p_from timestamptz, p_to timestamptz) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    -- Every event still ahead at the start of the span, so one of that very evening is in, sold or not.
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('title', e.title, 'starts_at', e.starts_at,
               'tickets', x.tickets, 'amount', x.amount, 'total', x.total) order by e.starts_at, e.id)
        from public.events e
        cross join lateral (
          select count(*) filter (where t.created_at > p_from and t.created_at <= p_to) as tickets,
                 coalesce(sum(t.amount) filter (where t.created_at > p_from and t.created_at <= p_to), 0) as amount,
                 count(*) as total
            from public.tickets t where t.event_id = e.id and t.status = 'valid') x
       where e.status = 'published' and e.starts_at > p_from), '[]'::jsonb),
    'money', coalesce((
      select jsonb_agg(jsonb_build_object('method', x.method, 'amount', x.amount) order by x.amount desc, x.method)
        from (select m.method, sum(case m.kind when 'refund' then -m.amount else m.amount end) as amount from public.payments m
               where m.created_at > p_from and m.created_at <= p_to group by m.method) x
       where x.amount <> 0), '[]'::jsonb),
    'cancelled', (select coalesce(sum((a.details ->> 'tickets')::int), 0) from public.activity a
                   where a.action = 'cancel' and a.at > p_from and a.at <= p_to),
    -- Bit and bank transfer: how many orders wait for us to contact the buyer.
    'waiting', (select count(*) from public.orders o join public.events e on e.id = o.event_id
                 where o.status = 'active' and o.pay_by in ('bit', 'transfer') and e.status = 'published'
                   and e.starts_at > p_to and private.due(o.id) > 0))
$$;

-- Asked every hour; does its work once a day.
create or replace function private.daily_summary(p_now timestamptz default now()) returns void
language plpgsql security definer set search_path = '' as $$
declare v_to timestamptz := date_trunc('hour', p_now); v_from timestamptz;
begin
  if extract(hour from v_to at time zone 'Asia/Jerusalem') <> 23 then return; end if;
  select coalesce(s.till, v_to - interval '1 day') into v_from from private.day_summary s where s.id = 1 for update;
  if v_from >= v_to then return; end if;
  update private.day_summary set till = v_to where id = 1;
  if not exists (select 1 from public.settings s where s.id = 1 and s.push_app_id <> '') then return; end if;
  if not exists (select 1 from public.events e where e.status = 'published' and e.starts_at > v_from) then return; end if;
  insert into public.push_outbox (data) values (jsonb_build_object('from', v_from, 'to', v_to));
end $$;

-- The same notification at once, for the button in the settings.
create or replace function public.push_now() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_from timestamptz;
begin
  perform private.require('admin');
  if not exists (select 1 from public.settings s where s.id = 1 and s.push_app_id <> '') then
    return private.fail('no_app');
  end if;
  select coalesce(s.till, now() - interval '1 day') into v_from from private.day_summary s where s.id = 1;
  insert into public.push_outbox (data) values (jsonb_build_object('from', v_from, 'to', now()));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.push_take(p_limit int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  update public.push_outbox set status = 'failed', error = coalesce(error, 'stuck')
   where status = 'sending' and tries >= 5 and taken_at < now() - interval '5 minutes';
  with picked as (
    select p.id from public.push_outbox p
     where p.status = 'new' or (p.status = 'sending' and p.taken_at < now() - interval '5 minutes')
     order by p.id limit greatest(coalesce(p_limit, 10), 0) for update skip locked
  ), taken as (
    update public.push_outbox p set status = 'sending', tries = p.tries + 1, taken_at = now()
      from picked where p.id = picked.id returning p.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'key', t.key, 'tries', t.tries,
           'app_id', (select s.push_app_id from public.settings s where s.id = 1),
           'to', coalesce((select jsonb_agg(a.user_id order by a.user_id) from public.staff a
                            where a.role = 'admin' and a.active), '[]'::jsonb),
           'summary', private.summary_json((t.data ->> 'from')::timestamptz, (t.data ->> 'to')::timestamptz)
         ) order by t.id), '[]'::jsonb)
    into v from taken t;
  return v;
end $$;

create or replace function public.push_done(p_id bigint, p_ok boolean, p_error text default null) returns void
language sql security definer set search_path = '' as $$
  update public.push_outbox set
    status = case when p_ok then 'sent' when tries >= 5 then 'failed' else 'new' end,
    sent_at = case when p_ok then now() end,
    error = case when p_ok then null else left(p_error, 500) end
  where id = p_id
$$;

create or replace function public.push_off(p_id bigint) returns void
language sql security definer set search_path = '' as $$
  update public.push_outbox set status = 'off' where id = p_id
$$;

-- Null keeps the old value. The old two-argument version goes, so that calls with two names still find one function.
drop function if exists public.set_ready(boolean, boolean);
create or replace function public.set_ready(p_mail boolean, p_rebuild boolean, p_push boolean default null) returns void
language sql security definer set search_path = '' as $$
  update public.settings set mail_ready = coalesce(p_mail, mail_ready), rebuild_ready = coalesce(p_rebuild, rebuild_ready),
         push_ready = coalesce(p_push, push_ready)
   where id = 1
$$;

-- Letters about orders only.
create or replace function public.jobs_take(p_limit int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  update public.mail_outbox set status = 'failed', error = coalesce(error, 'stuck')
   where status = 'sending' and tries >= 5 and taken_at < now() - interval '5 minutes';
  with picked as (
    select m.id from public.mail_outbox m
     where m.order_id is not null
       and (m.status = 'new' or (m.status = 'sending' and m.taken_at < now() - interval '5 minutes'))
     order by m.id limit greatest(coalesce(p_limit, 10), 0) for update skip locked
  ), taken as (
    update public.mail_outbox m set status = 'sending', tries = m.tries + 1, taken_at = now()
      from picked where m.id = picked.id returning m.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'kind', t.kind, 'recipient', t.recipient,
           'order_token', o.token, 'tries', t.tries) order by t.id), '[]'::jsonb)
    into v from taken t join public.orders o on o.id = t.order_id;
  return v;
end $$;

drop function if exists public.summary_now();

-- Letters to the owner that still wait are not sent any more. The rows stay.
update public.mail_outbox set status = 'off' where kind in ('summary', 'owner') and status in ('new', 'sending');

revoke all on function private.tick(), private.summary_json(timestamptz, timestamptz), private.daily_summary(timestamptz),
  public.push_now(), public.push_take(int), public.push_done(bigint, boolean, text), public.push_off(bigint),
  public.set_ready(boolean, boolean, boolean), public.jobs_take(int) from public, anon, authenticated;
grant execute on function public.push_now() to authenticated;
grant execute on function public.push_take(int), public.push_done(bigint, boolean, text), public.push_off(bigint),
  public.set_ready(boolean, boolean, boolean), public.jobs_take(int) to service_role;
