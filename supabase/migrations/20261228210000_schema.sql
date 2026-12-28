-- 2M Media events: halls, events, orders, tickets, payments, promo codes, staff.
-- Visitors (anon) read no table: they only run the public_* / order functions.
-- Staff rights live here (RLS and functions), never only in the page.

create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_net;
create extension if not exists pg_cron;

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema private revoke execute on functions from public;

-- ---------- Staff ----------
create table public.staff (
  user_id uuid primary key references auth.users (id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 120),
  role text not null check (role in ('admin', 'cashier', 'controller')),
  phone text unique check (phone ~ '^[0-9]{8,15}$'),
  email text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  last_login_at timestamptz,
  check (role = 'admin' or phone is not null)
);

create table private.staff_pin (
  user_id uuid primary key references public.staff (user_id) on delete cascade,
  fails int not null default 0,
  locked_until timestamptz
);

-- One-time links that set an admin's password (only the hash is stored).
create table private.setup_links (
  token_hash text primary key,
  email text not null,
  name text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  used_at timestamptz
);

-- ---------- Halls ----------
create table public.halls (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 120),
  place jsonb not null default '{}',
  address jsonb not null default '{}',
  map_url text not null default '',
  archived boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.hall_layouts (
  id uuid primary key default gen_random_uuid(),
  hall_id uuid not null references public.halls (id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 120),
  plan jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.hall_layouts (hall_id);

-- ---------- Events ----------
create table public.events (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) between 3 and 80 and slug not like 'etude-%'),
  status text not null default 'draft' check (status in ('draft', 'published', 'cancelled')),
  title jsonb not null default '{}',
  summary jsonb not null default '{}',
  description jsonb not null default '{}',
  place jsonb not null default '{}',
  address jsonb not null default '{}',
  map_url text not null default '',
  starts_at timestamptz,
  ends_at timestamptz,
  poster text,
  poster_small text,
  hall_id uuid references public.halls (id) on delete set null,
  layout_id uuid references public.hall_layouts (id) on delete set null,
  plan jsonb,
  capacity int check (capacity > 0),
  max_per_order int not null default 10 check (max_per_order between 1 and 50),
  sales_open boolean not null default true,
  sales_until timestamptz,
  pay_note jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status = 'draft' or starts_at is not null),
  check (ends_at is null or ends_at >= starts_at)
);

create table public.ticket_types (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (id) on delete cascade,
  zone text,
  kind text not null default 'entry' check (kind in ('entry', 'seat')),
  name jsonb not null default '{}',
  price numeric(10, 2) not null default 0 check (price >= 0),
  capacity int check (capacity > 0),
  color text not null default '#ffe500',
  sort int not null default 0
);
create index on public.ticket_types (event_id);

create table public.event_seats (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (id) on delete cascade,
  type_id uuid not null references public.ticket_types (id) on delete cascade,
  key text not null,
  place text not null default 'row' check (place in ('row', 'table')),
  row_label text not null,
  seat_label text not null,
  blocked boolean not null default false,
  unique (event_id, key)
);
create index on public.event_seats (type_id);

-- ---------- Promo codes ----------
create table public.promo_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z0-9][A-Z0-9-]{2,29}$'),
  event_id uuid references public.events (id) on delete cascade,
  percent numeric(5, 2) check (percent > 0 and percent <= 100),
  amount numeric(10, 2) check (amount > 0),
  max_uses int check (max_uses > 0),
  valid_until timestamptz,
  active boolean not null default true,
  note text not null default '',
  created_at timestamptz not null default now(),
  check (num_nonnulls(percent, amount) = 1)
);

-- ---------- Orders and tickets ----------
create table public.orders (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  token text not null unique,
  event_id uuid not null references public.events (id) on delete restrict,
  lang text not null default 'he' check (lang in ('en', 'ru', 'he')),
  name text not null,
  phone text not null,
  email text not null default '',
  doc_kind text check (doc_kind in ('tz', 'passport')),
  doc_hash text,
  doc_last4 text,
  promo_id uuid references public.promo_codes (id) on delete set null,
  promo_code text,
  subtotal numeric(10, 2) not null,
  discount numeric(10, 2) not null default 0,
  total numeric(10, 2) not null,
  status text not null default 'active' check (status in ('active', 'cancelled')),
  source text not null default 'site' check (source in ('site', 'staff')),
  created_by uuid references public.staff (user_id) on delete set null,
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancelled_by text,
  cancel_reason text
);
create index on public.orders (event_id, created_at desc);
create index on public.orders (phone);
create index on public.orders (promo_id) where promo_id is not null;

create table public.tickets (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  event_id uuid not null references public.events (id) on delete restrict,
  type_id uuid not null references public.ticket_types (id) on delete restrict,
  seat_id uuid references public.event_seats (id) on delete set null,
  type_name jsonb not null default '{}',
  place text,
  row_label text,
  seat_label text,
  n int not null default 1,
  price numeric(10, 2) not null,
  amount numeric(10, 2) not null,
  code text not null unique,
  short text not null,
  status text not null default 'valid' check (status in ('valid', 'cancelled')),
  paid_at timestamptz,
  entered_at timestamptz,
  entered_by uuid references public.staff (user_id) on delete set null,
  entered_scan uuid, -- the scan that let the guest in; only a resend of that very scan sees green again
  created_at timestamptz not null default now(),
  unique (event_id, short)
);
create index on public.tickets (order_id);
create index on public.tickets (event_id) where status = 'valid';
create index on public.tickets (type_id);
-- The last word against selling one seat twice, whatever the functions do.
create unique index tickets_one_per_seat on public.tickets (seat_id) where status = 'valid' and seat_id is not null;

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete restrict,
  event_id uuid not null references public.events (id) on delete restrict,
  kind text not null default 'payment' check (kind in ('payment', 'refund')),
  amount numeric(10, 2) not null check (amount > 0),
  method text not null check (method in ('cash', 'bit', 'transfer', 'card')),
  ticket_ids uuid[] not null default '{}',
  taken_by uuid references public.staff (user_id) on delete set null,
  taken_by_name text not null default '',
  note text not null default '',
  created_at timestamptz not null default now()
);
create index on public.payments (event_id);
create index on public.payments (order_id);

create table public.activity (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor uuid,
  actor_name text not null default '',
  action text not null,
  event_id uuid,
  order_id uuid,
  ticket_id uuid,
  details jsonb not null default '{}'
);
create index on public.activity (event_id, at desc);
create index on public.activity (order_id);

-- ---------- Settings, mail, site rebuild ----------
create table public.settings (
  id int primary key default 1 check (id = 1),
  notify_email text not null default '',
  pay_note jsonb not null default '{}',
  mail_ready boolean not null default false,
  rebuild_ready boolean not null default false
);
insert into public.settings (id, pay_note) values (1, jsonb_build_object(
  'ru', 'Оплатить можно наличными, через Bit или переводом. Напишите нам в WhatsApp: 054-779-8676. Можно и на входе.',
  'en', 'Pay in cash, by Bit or bank transfer. Message us on WhatsApp: 054-779-8676. You can also pay at the door.',
  'he', 'אפשר לשלם במזומן, בביט או בהעברה בנקאית. כתבו לנו בוואטסאפ: 054-779-8676. אפשר גם בכניסה.'));

create table public.mail_outbox (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('tickets', 'paid', 'cancelled', 'owner')),
  order_id uuid not null references public.orders (id) on delete cascade,
  recipient text not null,
  status text not null default 'new' check (status in ('new', 'sending', 'sent', 'failed', 'off')),
  tries int not null default 0,
  error text,
  created_at timestamptz not null default now(),
  taken_at timestamptz,
  sent_at timestamptz
);
create index on public.mail_outbox (status) where status in ('new', 'sending');
create index on public.mail_outbox (order_id);

create table private.site_rebuild (
  id int primary key default 1 check (id = 1),
  changed_at timestamptz,
  asked_at timestamptz,
  note text
);
insert into private.site_rebuild (id) values (1);

create table private.rate (
  key text not null,
  at timestamptz not null default now()
);
create index on private.rate (key, at);

-- ---------- Secrets, kept encrypted in Vault ----------
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'doc_pepper', 'Keyed hash of ID numbers');
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'pin_pepper', 'Turns a staff PIN into a password');

-- ---------- Row level security: staff only, by role ----------
create function private.my_role() returns text
language sql stable security definer set search_path = '' as $$
  select s.role from public.staff s where s.user_id = (select auth.uid()) and s.active
$$;
create function private.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(private.my_role() = 'admin', false)
$$;
grant execute on function private.my_role(), private.is_admin() to authenticated;

do $$
declare t text;
begin
  foreach t in array array['staff', 'halls', 'hall_layouts', 'events', 'ticket_types', 'event_seats', 'promo_codes',
    'orders', 'tickets', 'payments', 'activity', 'settings', 'mail_outbox'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('create policy admin_read on public.%I for select to authenticated using ((select private.is_admin()))', t);
  end loop;
  -- Written straight from the admin page. Everything else goes through functions.
  foreach t in array array['halls', 'hall_layouts', 'promo_codes', 'settings'] loop
    execute format('create policy admin_write on public.%I for all to authenticated using ((select private.is_admin())) with check ((select private.is_admin()))', t);
  end loop;
end $$;
grant insert, update, delete on public.halls, public.hall_layouts, public.promo_codes to authenticated;
grant update (notify_email, pay_note) on public.settings to authenticated;
create policy own_row on public.staff for select to authenticated using (user_id = (select auth.uid()));

alter table private.staff_pin enable row level security;
alter table private.setup_links enable row level security;
alter table private.site_rebuild enable row level security;
alter table private.rate enable row level security;

-- ---------- Posters ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('posters', 'posters', true, 8388608, array['image/jpeg', 'image/png', 'image/webp']);
create policy posters_read on storage.objects for select to authenticated using (bucket_id = 'posters' and (select private.is_admin()));
create policy posters_add on storage.objects for insert to authenticated with check (bucket_id = 'posters' and (select private.is_admin()));
create policy posters_change on storage.objects for update to authenticated using (bucket_id = 'posters' and (select private.is_admin()));
create policy posters_remove on storage.objects for delete to authenticated using (bucket_id = 'posters' and (select private.is_admin()));
