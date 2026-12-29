-- Sales: discounts given by themselves, limited by time, number of tickets and size of the order.
-- A sale and a promo code do not add up: the buyer gets the better one. The rules are those of src/lib/price.ts.
-- Safe to run more than once. Works with or without 20261229130000_push.sql.

create table if not exists public.sales (
  id uuid primary key default gen_random_uuid(),
  event_id uuid references public.events (id) on delete cascade, -- null = all events
  type_ids uuid[] not null default '{}', -- empty = all tickets
  name jsonb not null default '{}',
  percent numeric(5, 2) check (percent > 0 and percent <= 100),
  amount numeric(10, 2) check (amount > 0), -- off one ticket
  price numeric(10, 2) check (price >= 0), -- the new price of a ticket
  starts_at timestamptz,
  ends_at timestamptz,
  max_tickets int check (max_tickets > 0),
  min_qty int not null default 1 check (min_qty >= 1),
  per_order int check (per_order > 0),
  active boolean not null default true,
  note text not null default '',
  created_at timestamptz not null default now(),
  check (num_nonnulls(percent, amount, price) = 1),
  check (ends_at > starts_at)
);

alter table public.sales enable row level security;
revoke all on table public.sales from public, anon, authenticated;
grant select, insert, update, delete on public.sales to authenticated;
grant all on public.sales to service_role;
drop policy if exists admin_read on public.sales;
create policy admin_read on public.sales for select to authenticated using ((select private.is_admin()));
drop policy if exists admin_write on public.sales;
create policy admin_write on public.sales for all to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));

alter table public.tickets add column if not exists sale_id uuid references public.sales (id) on delete set null;
create index if not exists tickets_sale_idx on public.tickets (sale_id) where sale_id is not null;
alter table public.orders add column if not exists sale_name jsonb; -- as it was when the order was made

-- =====================================================================
-- Counting
-- =====================================================================
-- Tickets still to be had at the sale price; null = no limit. A cancelled ticket gives its place back.
create or replace function private.sale_left(p_sale public.sales) returns bigint
language sql stable security definer set search_path = '' as $$
  select case when p_sale.max_tickets is not null then greatest(0, p_sale.max_tickets -
    (select count(*) from public.tickets t where t.sale_id = p_sale.id and t.status = 'valid')) end
$$;

-- How much a sale takes off one ticket, in agorot.
create or replace function private.sale_saving(p_sale public.sales, p_price bigint) returns bigint
language sql immutable set search_path = '' as $$
  select case
    when p_sale.percent is not null then div(p_price * (p_sale.percent * 100) + 5000, 10000)::bigint
    when p_sale.amount is not null then least(p_price, (p_sale.amount * 100)::bigint)
    else greatest(0, p_price - (p_sale.price * 100)::bigint) end
$$;

-- Sales that can be used for this event right now.
create or replace function private.sales_running(p_event uuid) returns setof public.sales
language sql stable security definer set search_path = '' as $$
  select s.* from public.sales s
   where s.active and (s.event_id is null or s.event_id = p_event)
     and (s.starts_at is null or s.starts_at <= now()) and (s.ends_at is null or s.ends_at > now())
     and coalesce(private.sale_left(s), 1) > 0
$$;

-- The same, as visitors see them: an event that is over or called off has no sales.
create or replace function private.sales_shown(p_event public.events) returns setof public.sales
language sql stable security definer set search_path = '' as $$
  select s.* from private.sales_running(p_event.id) s where private.event_state(p_event) not in ('past', 'cancelled')
$$;

-- p_lines: the tickets of make_order ({type, price in agorot}). Returns {off, sale} for each, in the same order.
-- Every ticket gets at most one sale. The biggest saving is given out first, then the earlier ticket, then the earlier sale.
create or replace function private.sale_lines(p_event uuid, p_lines jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_ids uuid[];
  v_rest bigint[]; -- tickets each sale may still give to this order; null = no limit
  v_out jsonb;
  r record;
begin
  select jsonb_agg(jsonb_build_object('off', 0, 'sale', null)) into v_out from jsonb_array_elements(p_lines);
  select array_agg(s.id order by s.created_at, s.id),
         array_agg(least(private.sale_left(s), s.per_order) order by s.created_at, s.id)
    into v_ids, v_rest
    from private.sales_running(p_event) s where s.min_qty <= jsonb_array_length(p_lines);
  for r in
    select l.i::int as i, o.k::int as k, private.sale_saving(s, (l.line ->> 'price')::bigint) as off
      from jsonb_array_elements(p_lines) with ordinality l(line, i)
      cross join unnest(v_ids) with ordinality o(id, k)
      join public.sales s on s.id = o.id
     where cardinality(s.type_ids) = 0 or (l.line ->> 'type')::uuid = any (s.type_ids)
     order by off desc, i, k
  loop
    exit when r.off <= 0;
    continue when v_out -> (r.i - 1) ->> 'sale' is not null or v_rest[r.k] <= 0;
    v_rest[r.k] := v_rest[r.k] - 1;
    v_out := jsonb_set(v_out, array[(r.i - 1)::text], jsonb_build_object('off', r.off, 'sale', v_ids[r.k]));
  end loop;
  return v_out;
end $$;

-- =====================================================================
-- What visitors see
-- =====================================================================
-- price_from / price_to: one ticket bought on its own. full_from: the lowest price without a sale.
create or replace function private.card_json(p_event public.events) returns jsonb
language sql stable security definer set search_path = '' as $$
  with types as (
    select y.id, (y.price * 100)::bigint as price from public.ticket_types y
     where y.event_id = p_event.id and not y.removed
  ), offers as (
    select t.id as type_id, t.price, private.sale_saving(s, t.price) as off, s.id, s.name, s.ends_at, s.created_at
      from types t
      cross join private.sales_shown(p_event) s
     where s.min_qty = 1 and (cardinality(s.type_ids) = 0 or t.id = any (s.type_ids))
  ), now_costs as (
    select t.price, t.price - coalesce((select max(o.off) from offers o where o.type_id = t.id), 0) as cost from types t
  )
  select jsonb_build_object(
    'source', '2m', 'id', p_event.id, 'slug', p_event.slug, 'title', p_event.title, 'summary', p_event.summary,
    'place', p_event.place, 'address', p_event.address, 'starts_at', p_event.starts_at, 'ends_at', p_event.ends_at,
    'poster', p_event.poster, 'poster_small', p_event.poster_small,
    'price_from', coalesce(round(min(c.cost) / 100.0, 2), 0), 'price_to', coalesce(round(max(c.cost) / 100.0, 2), 0),
    'full_from', coalesce(round(min(c.price) / 100.0, 2), 0),
    'sale', (select jsonb_build_object('name', o.name, 'off', div(o.off * 100, o.price)::int, 'ends_at', o.ends_at)
               from offers o where o.off > 0 order by o.off::numeric / o.price desc, o.created_at, o.id limit 1),
    'state', private.event_state(p_event))
  from now_costs c
$$;

create or replace function public.public_event(p_slug text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v public.events;
begin
  select * into v from public.events x where x.slug = p_slug and x.status in ('published', 'cancelled');
  if not found then return null; end if;
  return private.card_json(v) || jsonb_build_object(
    'now', now(), -- the page ends a sale by this clock, not by the phone's
    'description', v.description, 'map_url', v.map_url, 'max_per_order', v.max_per_order,
    'pay_note', private.pay_note(v.pay_note), 'plan', v.plan, 'signup_url', null,
    'types', coalesce((select jsonb_agg(jsonb_build_object(
          'id', y.id, 'zone', y.zone, 'kind', y.kind, 'name', y.name, 'price', y.price, 'color', y.color,
          'left', (select case when l.n is null then null else least(l.n, 50) end
                     from (select private.type_left(y, v) as n) l))
        order by y.sort, y.id)
      from public.ticket_types y where y.event_id = v.id and not y.removed), '[]'::jsonb),
    'sales', coalesce((select jsonb_agg(jsonb_build_object(
          'id', s.id, 'name', s.name, 'percent', s.percent, 'amount', s.amount, 'price', s.price, 'types', f.types,
          'min_qty', s.min_qty, 'per_order', s.per_order,
          'left', (select case when l.n is null then null else least(l.n, 100) end
                     from (select private.sale_left(s) as n) l),
          'ends_at', s.ends_at)
        order by s.created_at, s.id)
      from private.sales_shown(v) s
      cross join lateral (select coalesce(jsonb_agg(y.id order by y.sort, y.id), '[]'::jsonb) as types
                            from public.ticket_types y
                           where y.event_id = v.id and not y.removed and y.id = any (s.type_ids)) f
     where cardinality(s.type_ids) = 0 or f.types <> '[]'::jsonb), '[]'::jsonb),
    'seats', coalesce((select jsonb_agg(jsonb_build_object('k', s.key, 't', s.type_id,
          'busy', s.blocked or exists (select 1 from public.tickets t where t.seat_id = s.id and t.status = 'valid'))
        order by s.key)
      from public.event_seats s join public.ticket_types y on y.id = s.type_id and not y.removed
     where s.event_id = v.id), '[]'::jsonb));
end $$;

create or replace function private.order_base(p_order public.orders) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p_order.id, 'code', p_order.code, 'token', p_order.token, 'lang', p_order.lang, 'name', p_order.name,
    'created_at', p_order.created_at, 'status', p_order.status, 'subtotal', p_order.subtotal,
    'discount', p_order.discount, 'total', p_order.total, 'promo_code', p_order.promo_code,
    'sale_name', p_order.sale_name, 'pay_by', p_order.pay_by,
    'due', private.due(p_order.id),
    'tickets', coalesce((select jsonb_agg(private.ticket_json(t) order by t.n, t.id)
                           from public.tickets t where t.order_id = p_order.id), '[]'::jsonb))
$$;

-- =====================================================================
-- Ordering: as before, now with sales
-- =====================================================================
create or replace function private.make_order(p jsonb, p_staff uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := trim(coalesce(p ->> 'name', ''));
  v_phone text := private.norm_phone(p ->> 'phone');
  v_email text := lower(trim(coalesce(p ->> 'email', '')));
  v_lang text := case when p ->> 'lang' in ('en', 'ru', 'he') then p ->> 'lang' else 'he' end;
  v_kind text := p ->> 'doc_kind';
  v_doc text;
  v_request uuid := private.to_uuid(p ->> 'request');
  v_event public.events;
  v_type public.ticket_types;
  v_promo public.promo_codes;
  v_promo_code text := upper(trim(coalesce(p ->> 'promo', '')));
  v_items jsonb := coalesce(nullif(p -> 'items', 'null'::jsonb), '[]'::jsonb);
  v_seats jsonb := coalesce(nullif(p -> 'seats', 'null'::jsonb), '[]'::jsonb);
  v_qty jsonb := '{}';         -- type id -> quantity
  v_per_type jsonb := '{}';    -- type id -> tickets asked (entry and seats)
  v_lines jsonb := '[]';
  v_keys text[] := '{}';
  v_total_count int := 0;
  v_sub bigint := 0;
  v_disc bigint := 0;
  v_total bigint;
  v_cum bigint := 0;
  v_price bigint;
  v_amount bigint;
  v_sales jsonb;               -- {off, sale} per line; null = no sale used
  v_sale_off bigint;
  v_sale_name jsonb;
  v_sale uuid;
  v_order uuid;
  v_code text;
  v_token text;
  v_short text;
  v_constraint text;
  r record;
  e jsonb;
  k text;
begin
  if p_staff is null then
    if not private.hit('order:ip:' || private.ip(), 40, interval '1 hour') then return private.fail('rate'); end if;
    if v_phone is not null and private.hits('order:phone:' || v_phone, interval '1 hour') >= 6 then return private.fail('rate'); end if;
  end if;

  if length(v_name) not between 2 and 120 then return private.fail('name'); end if;
  if v_phone is null then return private.fail('phone'); end if;
  if (v_email = '' and p_staff is null)
     or (v_email <> '' and (length(v_email) > 254 or v_email !~ '^[^@[:space:],;<>"]+@[^@[:space:],;<>"]+\.[^@[:space:],;<>"]+$')) then
    return private.fail('email');
  end if;
  if p_staff is null or trim(coalesce(p ->> 'doc', '')) <> '' then
    v_kind := coalesce(v_kind, case when p_staff is not null then
      case when private.valid_tz(p ->> 'doc') then 'tz' else 'passport' end end);
    v_doc := private.norm_doc(v_kind, p ->> 'doc');
    if v_doc is null then return private.fail('doc'); end if;
  else
    v_kind := null;
  end if;

  -- Orders for one event go one after another from here on.
  select * into v_event from public.events x where x.id = private.to_uuid(p ->> 'event') and x.status <> 'draft' for update;
  if not found then return private.fail('closed'); end if;
  if v_request is not null then
    select o.id, o.token, o.code into r from public.orders o
     where o.request_id = v_request and o.event_id = v_event.id and o.phone = v_phone;
    if found then return jsonb_build_object('ok', true, 'id', r.id, 'token', r.token, 'code', r.code, 'again', true); end if;
  end if;
  if p_staff is null then
    if private.event_state(v_event) not in ('open', 'soldout') then return private.fail('closed'); end if;
  elsif private.event_state(v_event) in ('cancelled', 'past') then
    return private.fail('closed');
  end if;

  if jsonb_typeof(v_items) <> 'array' or jsonb_typeof(v_seats) <> 'array' then return private.fail('empty'); end if;
  if jsonb_array_length(v_items) > 100 or jsonb_array_length(v_seats) > 100 then return private.fail('too_many'); end if;
  for e in select * from jsonb_array_elements(v_items) loop
    if jsonb_typeof(e -> 'qty') is distinct from 'number' or (e ->> 'qty') !~ '^[1-9][0-9]{0,3}$'
       or private.to_uuid(e ->> 'type') is null then
      return private.fail('empty');
    end if;
    k := private.to_uuid(e ->> 'type')::text;
    v_qty := jsonb_set(v_qty, array[k], to_jsonb(coalesce((v_qty ->> k)::int, 0) + (e ->> 'qty')::int));
    v_total_count := v_total_count + (e ->> 'qty')::int;
  end loop;
  v_total_count := v_total_count + jsonb_array_length(v_seats);
  if v_total_count < 1 then return private.fail('empty'); end if;
  if v_total_count > v_event.max_per_order then return private.fail('too_many'); end if;

  -- Entry tickets.
  for k in select jsonb_object_keys(v_qty) loop
    if not exists (select 1 from public.ticket_types y where y.id = k::uuid and y.event_id = v_event.id
                    and y.kind = 'entry' and not y.removed) then
      return private.fail('no_places', to_jsonb(k));
    end if;
  end loop;
  for r in select y.id, y.name, y.price from public.ticket_types y
            where y.event_id = v_event.id and v_qty ? y.id::text order by y.sort, y.id loop
    for i in 1..(v_qty ->> r.id::text)::int loop
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('type', r.id, 'name', r.name, 'price', (r.price * 100)::bigint));
    end loop;
    v_per_type := jsonb_set(v_per_type, array[r.id::text], v_qty -> r.id::text);
  end loop;

  -- Seats.
  for e in select * from jsonb_array_elements(v_seats) loop
    k := e #>> '{}';
    select s.id seat_id, s.place, s.row_label, s.seat_label, s.blocked, y.id type_id, y.name, y.price
      into r
      from public.event_seats s join public.ticket_types y on y.id = s.type_id
     where s.event_id = v_event.id and s.key = k and y.kind = 'seat' and not y.removed;
    if not found or r.blocked or k = any (v_keys)
       or exists (select 1 from public.tickets t where t.seat_id = r.seat_id and t.status = 'valid') then
      return private.fail('seat_taken', to_jsonb(k));
    end if;
    v_keys := v_keys || k;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('type', r.type_id, 'name', r.name, 'price', (r.price * 100)::bigint,
      'seat_id', r.seat_id, 'place', r.place, 'row', r.row_label, 'seat', r.seat_label));
    v_per_type := jsonb_set(v_per_type, array[r.type_id::text], to_jsonb(coalesce((v_per_type ->> r.type_id::text)::int, 0) + 1));
  end loop;

  -- Capacity of each type and of the whole event.
  for k in select jsonb_object_keys(v_per_type) loop
    select * into v_type from public.ticket_types y where y.id = k::uuid;
    if v_type.capacity is not null and (v_per_type ->> k)::int
         + (select count(*) from public.tickets t where t.type_id = v_type.id and t.status = 'valid') > v_type.capacity then
      return private.fail('no_places', to_jsonb(k));
    end if;
  end loop;
  if v_event.capacity is not null and v_total_count
       + (select count(*) from public.tickets t where t.event_id = v_event.id and t.status = 'valid') > v_event.capacity then
    return private.fail('no_places');
  end if;

  if p_staff is null and 3 <= (select count(*) from public.orders o
       where o.event_id = v_event.id and o.phone = v_phone and o.status = 'active' and private.due(o.id) > 0) then
    return private.fail('too_many_unpaid');
  end if;

  select coalesce(sum((x ->> 'price')::bigint), 0) into v_sub from jsonb_array_elements(v_lines) x;

  -- A sale for all events is shared: lock before counting what is left of it (by id, so two orders cannot deadlock).
  perform 1 from public.sales s
    where s.active and (s.event_id is null or s.event_id = v_event.id)
      and (s.starts_at is null or s.starts_at <= now()) and (s.ends_at is null or s.ends_at > now())
    order by s.id for update;
  v_sales := private.sale_lines(v_event.id, v_lines);
  select coalesce(sum((x ->> 'off')::bigint), 0) into v_sale_off from jsonb_array_elements(v_sales) x;

  if v_promo_code <> '' then
    select * into v_promo from public.promo_codes c where c.code = v_promo_code for update;
    k := private.promo_error(v_promo, v_event.id);
    if k is not null then return private.fail(k); end if;
    v_disc := case when v_promo.percent is not null then round(v_sub * v_promo.percent / 100)::bigint
                   else least((v_promo.amount * 100)::bigint, v_sub) end;
  end if;
  -- The better of the two. When the sale wins, the code is not used up.
  if v_sale_off > 0 and v_sale_off >= v_disc then
    v_disc := v_sale_off;
    v_promo := null;
    select s.name into v_sale_name
      from jsonb_array_elements(v_sales) x join public.sales s on s.id = (x ->> 'sale')::uuid
     group by s.id order by sum((x ->> 'off')::bigint) desc, s.created_at, s.id limit 1;
  else
    v_sales := null;
  end if;
  v_total := v_sub - v_disc;

  if jsonb_typeof(p -> 'expect') = 'number' then
    if round((p ->> 'expect')::numeric * 100) <> v_total then
      return private.fail('price_changed', to_jsonb(round(v_total / 100.0, 2)));
    end if;
  elsif p_staff is null then
    return private.fail('price_changed', to_jsonb(round(v_total / 100.0, 2)));
  end if;

  -- Everything is checked: write. A clash on a seat undoes this block only.
  begin
    loop
      v_code := '2M-' || private.random_code(6);
      exit when not exists (select 1 from public.orders o where o.code = v_code);
    end loop;
    v_token := encode(extensions.gen_random_bytes(20), 'hex');
    insert into public.orders (code, token, event_id, lang, name, phone, email, doc_kind, doc_hash, doc_last4,
                               promo_id, promo_code, sale_name, subtotal, discount, total, source, created_by, request_id)
    values (v_code, v_token, v_event.id, v_lang, v_name, v_phone, v_email, v_kind,
            case when v_doc is not null then private.doc_hash(v_kind, v_doc) end, right(v_doc, 4),
            v_promo.id, v_promo.code, v_sale_name,
            round(v_sub / 100.0, 2), round(v_disc / 100.0, 2), round(v_total / 100.0, 2),
            case when p_staff is null then 'site' else 'staff' end, p_staff, v_request)
    returning id into v_order;

    for r in select x.value as line, x.ordinality as n from jsonb_array_elements(v_lines) with ordinality x loop
      v_price := (r.line ->> 'price')::bigint;
      if v_sales is not null then
        v_amount := v_price - (v_sales -> (r.n::int - 1) ->> 'off')::bigint;
        v_sale := (v_sales -> (r.n::int - 1) ->> 'sale')::uuid;
      else
        -- Running shares, so the amounts add up to the total to the agora.
        v_amount := case when v_sub = 0 then 0
          else div((v_cum + v_price)::numeric * v_total, v_sub)::bigint - div(v_cum::numeric * v_total, v_sub)::bigint end;
      end if;
      v_cum := v_cum + v_price;
      loop
        v_short := private.random_code(8);
        v_short := left(v_short, 4) || '-' || right(v_short, 4);
        exit when not exists (select 1 from public.tickets t where t.event_id = v_event.id and t.short = v_short);
      end loop;
      insert into public.tickets (order_id, event_id, type_id, seat_id, type_name, place, row_label, seat_label,
                                  n, price, amount, sale_id, code, short, paid_at)
      values (v_order, v_event.id, (r.line ->> 'type')::uuid, (r.line ->> 'seat_id')::uuid, r.line -> 'name',
              r.line ->> 'place', r.line ->> 'row', r.line ->> 'seat', r.n,
              round(v_price / 100.0, 2), round(v_amount / 100.0, 2), v_sale, '2M1.' || private.random_code(26), v_short,
              case when v_amount = 0 then now() end);
    end loop;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'tickets_one_per_seat' then return private.fail('seat_taken'); end if;
    raise;
  end;

  if v_email <> '' then
    insert into public.mail_outbox (kind, order_id, recipient) values ('tickets', v_order, v_email);
  end if;
  if p_staff is null then
    insert into private.rate (key) values ('order:phone:' || v_phone);
  end if;
  perform private.log('order', v_event.id, v_order, null,
    jsonb_build_object('tickets', v_total_count, 'total', round(v_total / 100.0, 2)));
  return jsonb_build_object('ok', true, 'id', v_order, 'token', v_token, 'code', v_code);
end $$;

-- =====================================================================
-- Admin
-- =====================================================================
create or replace function public.admin_sales() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require('admin');
  return coalesce((
    select jsonb_agg(to_jsonb(s) || jsonb_build_object('used', x.used, 'saved', x.saved) order by s.created_at desc, s.id)
      from public.sales s
      cross join lateral (select count(*) as used, coalesce(sum(t.price - t.amount), 0) as saved
                            from public.tickets t where t.sale_id = s.id and t.status = 'valid') x), '[]'::jsonb);
end $$;

-- =====================================================================
-- Pre-built pages show the prices: ask for a rebuild
-- =====================================================================
create or replace function private.on_sales() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.site_changed();
  return null;
end $$;
drop trigger if exists sales_site on public.sales;
create trigger sales_site after insert or update or delete on public.sales
  for each statement execute function private.on_sales();

-- A sale that started or ended since the last change asked for: ask once. Never asked yet counts as long ago.
create or replace function private.sale_tick() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.sales s
               join private.site_rebuild r on r.id = 1
              cross join lateral (values (s.starts_at), (s.ends_at)) b(at)
              where s.active and b.at <= now() and b.at > coalesce(r.changed_at, '-infinity'::timestamptz)) then
    perform private.site_changed();
  end if;
end $$;
select cron.schedule('2m-sales', '* * * * *', 'select private.sale_tick()');

-- =====================================================================
-- Who may run what
-- =====================================================================
revoke all on function private.sale_left(public.sales), private.sale_saving(public.sales, bigint), private.sales_running(uuid),
  private.sales_shown(public.events), private.sale_lines(uuid, jsonb), private.card_json(public.events),
  private.order_base(public.orders), private.make_order(jsonb, uuid), private.on_sales(), private.sale_tick(),
  public.public_event(text), public.admin_sales() from public, anon, authenticated;
grant execute on function public.public_event(text) to anon, authenticated, service_role;
grant execute on function public.admin_sales() to authenticated;
