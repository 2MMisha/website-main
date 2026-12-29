-- 2M Media events: the functions behind every call in src/lib/api.ts and the edge
-- function. Visitors and staff never write a table directly; the rules are here.
-- Every function is revoked from everyone first and granted by name at the end.

-- A ticket type that only cancelled tickets still point at cannot be deleted
-- (foreign key), so it is hidden instead and never offered again.
alter table public.ticket_types add column removed boolean not null default false;

-- Sent by the order form. The same form sent twice (lost connection) is one order.
alter table public.orders add column request_id uuid unique;

-- =====================================================================
-- Helpers
-- =====================================================================
create function private.secret(p_name text) returns text
language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = p_name limit 1
$$;

-- Digits only, international form without '+'. Israeli local numbers get 972.
create function private.norm_phone(p text) returns text
language plpgsql immutable set search_path = '' as $$
declare d text := regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g');
begin
  if d like '00%' then d := substr(d, 3); end if;
  if d like '9720%' then d := '972' || substr(d, 5);
  elsif d ~ '^0[23489][0-9]{7}$' or d ~ '^0[57][0-9]{8}$' then d := '972' || substr(d, 2);
  end if;
  -- No international number starts with 0: such a thing is a mistyped local one.
  if d !~ '^[1-9][0-9]{7,14}$' then return null; end if;
  return d;
end $$;

-- Israeli ID check digit.
create function private.valid_tz(p text) returns boolean
language plpgsql immutable set search_path = '' as $$
declare d text := regexp_replace(coalesce(p, ''), '[[:space:]-]', '', 'g'); s int := 0; v int;
begin
  if d !~ '^[0-9]{5,9}$' then return false; end if;
  d := lpad(d, 9, '0');
  if d = '000000000' then return false; end if;
  for i in 1..9 loop
    v := substr(d, i, 1)::int * (case when i % 2 = 1 then 1 else 2 end);
    s := s + case when v > 9 then v - 9 else v end;
  end loop;
  return s % 10 = 0;
end $$;

create function private.norm_doc(p_kind text, p text) returns text
language plpgsql immutable set search_path = '' as $$
declare d text := upper(regexp_replace(coalesce(p, ''), '[[:space:]./-]', '', 'g'));
begin
  if p_kind = 'tz' then
    if private.valid_tz(d) then return lpad(d, 9, '0'); end if;
  elsif p_kind = 'passport' then
    if d ~ '^[A-Z0-9]{5,20}$' then return d; end if;
  end if;
  return null;
end $$;

create function private.doc_hash(p_kind text, p_doc text) returns text
language sql stable security definer set search_path = '' as $$
  select encode(extensions.hmac(p_kind || ':' || p_doc, private.secret('doc_pepper'), 'sha256'), 'hex')
$$;

create function private.ip() returns text
language plpgsql stable set search_path = '' as $$
declare h json;
begin
  h := nullif(current_setting('request.headers', true), '')::json;
  return coalesce(nullif(trim(h ->> 'cf-connecting-ip'), ''), nullif(trim(split_part(h ->> 'x-forwarded-for', ',', 1)), ''), 'unknown');
exception when others then
  return 'unknown';
end $$;

-- How often a key was used lately. Locks the key until the transaction ends.
create function private.hits(p_key text, p_window interval) returns int
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_key, 0));
  return (select count(*) from private.rate r where r.key = p_key and r.at > now() - p_window);
end $$;

-- true = allowed (and counted).
create function private.hit(p_key text, p_max int, p_window interval) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if private.hits(p_key, p_window) >= p_max then return false; end if;
  insert into private.rate (key) values (p_key);
  if random() < 0.01 then delete from private.rate r where r.at < now() - interval '1 day'; end if;
  return true;
end $$;

create function private.random_code(p_len int) returns text
language plpgsql volatile set search_path = '' as $$
declare
  abc constant text := '23456789ABCDEFGHJKMNPQRSTVWXYZ'; -- 30 characters
  out text := '';
  b bytea;
  v int;
begin
  while length(out) < p_len loop
    b := extensions.gen_random_bytes(p_len * 2);
    for i in 0..length(b) - 1 loop
      v := get_byte(b, i);
      -- 240 = 8 * 30: higher bytes are thrown away, so every letter is equally likely.
      if v < 240 and length(out) < p_len then out := out || substr(abc, v % 30 + 1, 1); end if;
    end loop;
  end loop;
  return out;
end $$;

create function private.log(p_action text, p_event uuid, p_order uuid, p_ticket uuid, p_details jsonb default '{}') returns void
language sql security definer set search_path = '' as $$
  insert into public.activity (actor, actor_name, action, event_id, order_id, ticket_id, details)
  values ((select auth.uid()), coalesce((select s.name from public.staff s where s.user_id = (select auth.uid())), ''),
          p_action, p_event, p_order, p_ticket, coalesce(p_details, '{}'))
$$;

create function private.require(variadic p_roles text[]) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not coalesce(private.my_role() = any (p_roles), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
end $$;

create function private.fail(p_error text, p_detail jsonb default null) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('ok', false, 'error', p_error)
    || case when p_detail is null then '{}'::jsonb else jsonb_build_object('detail', p_detail) end
$$;

create function private.obj(p jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(p) = 'object' then p else '{}'::jsonb end
$$;

create function private.has_text(p jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select exists (select 1 from jsonb_each_text(private.obj(p)) x where trim(coalesce(x.value, '')) <> '')
$$;

create function private.to_uuid(p text) returns uuid
language sql immutable set search_path = '' as $$
  select case when p ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then p::uuid end
$$;

-- =====================================================================
-- Availability
-- =====================================================================
-- Real number of places still free in a ticket type; null = no limit.
create function private.type_left(p_type public.ticket_types, p_event public.events) returns int
language plpgsql stable security definer set search_path = '' as $$
declare v_type int; v_event int; v_seats int; v int;
begin
  if p_type.capacity is not null then
    v_type := p_type.capacity - (select count(*) from public.tickets t where t.type_id = p_type.id and t.status = 'valid');
  end if;
  if p_event.capacity is not null then
    v_event := p_event.capacity - (select count(*) from public.tickets t where t.event_id = p_event.id and t.status = 'valid');
  end if;
  if p_type.kind = 'seat' then
    select count(*) into v_seats from public.event_seats s
     where s.type_id = p_type.id and not s.blocked
       and not exists (select 1 from public.tickets t where t.seat_id = s.id and t.status = 'valid');
  end if;
  v := least(v_type, v_event, v_seats); -- nulls are ignored
  return case when v is null then null else greatest(v, 0) end;
end $$;

create function private.event_state(p_event public.events) returns text
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_event.status = 'cancelled' then return 'cancelled'; end if;
  if coalesce(p_event.ends_at, p_event.starts_at + interval '6 hours') <= now() then return 'past'; end if;
  if not p_event.sales_open
     or p_event.sales_until <= now()
     or (p_event.sales_until is null and p_event.starts_at <= now())
     or not exists (select 1 from public.ticket_types y where y.event_id = p_event.id and not y.removed) then
    return 'closed';
  end if;
  if not exists (select 1 from public.ticket_types y where y.event_id = p_event.id and not y.removed
                  and coalesce(private.type_left(y, p_event), 1) > 0) then
    return 'soldout';
  end if;
  return 'open';
end $$;

-- =====================================================================
-- JSON shapes (src/lib/types.ts)
-- =====================================================================
create function private.card_json(p_event public.events) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'source', '2m', 'id', p_event.id, 'slug', p_event.slug, 'title', p_event.title, 'summary', p_event.summary,
    'place', p_event.place, 'address', p_event.address, 'starts_at', p_event.starts_at, 'ends_at', p_event.ends_at,
    'poster', p_event.poster, 'poster_small', p_event.poster_small,
    'price_from', coalesce(min(y.price), 0), 'price_to', coalesce(max(y.price), 0),
    'state', private.event_state(p_event))
  from public.ticket_types y where y.event_id = p_event.id and not y.removed
$$;

create function private.pay_note(p jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when private.has_text(p) then p else (select s.pay_note from public.settings s where s.id = 1) end
$$;

create function private.ticket_json(p_ticket public.tickets) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p_ticket.id, 'code', p_ticket.code, 'short', p_ticket.short, 'n', p_ticket.n,
    'type_name', p_ticket.type_name,
    'color', (select y.color from public.ticket_types y where y.id = p_ticket.type_id),
    'place', p_ticket.place, 'row', p_ticket.row_label, 'seat', p_ticket.seat_label,
    'seat_key', (select s.key from public.event_seats s where s.id = p_ticket.seat_id),
    'price', p_ticket.price, 'amount', p_ticket.amount, 'paid', p_ticket.paid_at is not null,
    'entered_at', p_ticket.entered_at, 'status', p_ticket.status)
$$;

create function private.due(p_order uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(t.amount), 0) from public.tickets t
   where t.order_id = p_order and t.status = 'valid' and t.paid_at is null
$$;

-- What OrderView and StaffOrder share.
create function private.order_base(p_order public.orders) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p_order.id, 'code', p_order.code, 'token', p_order.token, 'lang', p_order.lang, 'name', p_order.name,
    'created_at', p_order.created_at, 'status', p_order.status, 'subtotal', p_order.subtotal,
    'discount', p_order.discount, 'total', p_order.total, 'promo_code', p_order.promo_code,
    'due', private.due(p_order.id),
    'tickets', coalesce((select jsonb_agg(private.ticket_json(t) order by t.n, t.id)
                           from public.tickets t where t.order_id = p_order.id), '[]'::jsonb))
$$;

create function private.can_cancel(p_order public.orders) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_order.status = 'active'
     and not exists (select 1 from public.tickets t where t.order_id = p_order.id and t.status = 'valid'
                      and ((t.paid_at is not null and t.amount > 0) or t.entered_at is not null))
     and coalesce((select e.starts_at > now() from public.events e where e.id = p_order.event_id), false)
$$;

create function private.order_json(p_order public.orders) returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.order_base(p_order) || jsonb_build_object(
    'can_cancel', private.can_cancel(p_order),
    'event', (select jsonb_build_object(
        'id', e.id, 'slug', e.slug, 'title', e.title, 'place', e.place, 'address', e.address,
        'starts_at', e.starts_at, 'ends_at', e.ends_at, 'poster', e.poster, 'poster_small', e.poster_small,
        'status', e.status, 'map_url', e.map_url, 'pay_note', private.pay_note(e.pay_note))
      from public.events e where e.id = p_order.event_id))
$$;

create function private.staff_order_json(p_order public.orders) returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.order_base(p_order) || jsonb_build_object(
    'event_id', p_order.event_id, 'phone', p_order.phone, 'email', p_order.email, 'doc_last4', p_order.doc_last4,
    'source', p_order.source,
    'created_by_name', (select s.name from public.staff s where s.user_id = p_order.created_by),
    'cancel_reason', p_order.cancel_reason)
$$;

create function private.stats(p_event uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'sold', count(*),
    'paid', count(*) filter (where t.paid_at is not null),
    'entered', count(*) filter (where t.entered_at is not null),
    'revenue', (select coalesce(sum(case when p.kind = 'payment' then p.amount else -p.amount end), 0)
                  from public.payments p where p.event_id = p_event),
    'due', coalesce(sum(t.amount) filter (where t.paid_at is null), 0))
  from public.tickets t where t.event_id = p_event and t.status = 'valid'
$$;

create function private.admin_json(p_event public.events, p_plan boolean) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p_event.id, 'slug', p_event.slug, 'status', p_event.status, 'title', p_event.title,
    'summary', p_event.summary, 'description', p_event.description, 'place', p_event.place,
    'address', p_event.address, 'map_url', p_event.map_url, 'starts_at', p_event.starts_at,
    'ends_at', p_event.ends_at, 'poster', p_event.poster, 'poster_small', p_event.poster_small,
    'hall_id', p_event.hall_id, 'layout_id', p_event.layout_id,
    'plan', case when p_plan then p_event.plan end,
    'capacity', p_event.capacity, 'max_per_order', p_event.max_per_order, 'sales_open', p_event.sales_open,
    'sales_until', p_event.sales_until, 'pay_note', p_event.pay_note,
    'types', coalesce((select jsonb_agg(jsonb_build_object(
          'id', y.id, 'zone', y.zone, 'kind', y.kind, 'name', y.name, 'price', y.price, 'capacity', y.capacity,
          'color', y.color, 'sort', y.sort,
          'sold', (select count(*) from public.tickets t where t.type_id = y.id and t.status = 'valid'))
        order by y.sort, y.id)
      from public.ticket_types y where y.event_id = p_event.id and not y.removed), '[]'::jsonb),
    'sold_seats', coalesce((select jsonb_agg(s.key order by s.key) from public.event_seats s
      join public.tickets t on t.seat_id = s.id and t.status = 'valid' where s.event_id = p_event.id), '[]'::jsonb),
    'stats', private.stats(p_event.id))
$$;

-- =====================================================================
-- Ordering
-- =====================================================================
-- Why a locked promo row cannot be used; null = it can.
create function private.promo_error(p_promo public.promo_codes, p_event uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when p_promo.id is null or not p_promo.active or (p_promo.event_id is not null and p_promo.event_id <> p_event) then 'promo_invalid'
    when p_promo.valid_until <= now() then 'promo_expired'
    when p_promo.max_uses is not null and p_promo.max_uses <=
         (select count(*) from public.orders o where o.promo_id = p_promo.id and o.status = 'active') then 'promo_used'
  end
$$;

-- Takes the money for the valid unpaid tickets of an order (all when p_tickets is null).
create function private.pay(p_order uuid, p_tickets uuid[], p_method text) returns numeric
language plpgsql security definer set search_path = '' as $$
declare v_ids uuid[]; v_sum numeric; v_event uuid;
begin
  select o.event_id into v_event from public.orders o where o.id = p_order for update;
  select array_agg(x.id), coalesce(sum(x.amount), 0) into v_ids, v_sum
    from (select t.id, t.amount from public.tickets t
           where t.order_id = p_order and t.status = 'valid' and t.paid_at is null
             and (p_tickets is null or t.id = any (p_tickets))
           order by t.id for update) x;
  if v_ids is null then return 0; end if;
  update public.tickets set paid_at = now() where id = any (v_ids);
  insert into public.payments (order_id, event_id, kind, amount, method, ticket_ids, taken_by, taken_by_name)
  values (p_order, v_event, 'payment', v_sum, p_method, v_ids, (select auth.uid()),
          coalesce((select s.name from public.staff s where s.user_id = (select auth.uid())), ''));
  perform private.log('payment', v_event, p_order, null, jsonb_build_object('amount', v_sum, 'method', p_method, 'tickets', cardinality(v_ids)));
  return v_sum;
end $$;

-- The one way an order is made, for visitors (p_staff null) and staff.
-- Returns {ok:false,error} without raising, so the rate counters stay.
create function private.make_order(p jsonb, p_staff uuid) returns jsonb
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
  v_order uuid;
  v_code text;
  v_token text;
  v_short text;
  v_notify text;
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
  if v_promo_code <> '' then
    select * into v_promo from public.promo_codes c where c.code = v_promo_code for update;
    k := private.promo_error(v_promo, v_event.id);
    if k is not null then return private.fail(k); end if;
    v_disc := case when v_promo.percent is not null then round(v_sub * v_promo.percent / 100)::bigint
                   else least((v_promo.amount * 100)::bigint, v_sub) end;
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
                               promo_id, promo_code, subtotal, discount, total, source, created_by, request_id)
    values (v_code, v_token, v_event.id, v_lang, v_name, v_phone, v_email, v_kind,
            case when v_doc is not null then private.doc_hash(v_kind, v_doc) end, right(v_doc, 4),
            v_promo.id, v_promo.code, round(v_sub / 100.0, 2), round(v_disc / 100.0, 2), round(v_total / 100.0, 2),
            case when p_staff is null then 'site' else 'staff' end, p_staff, v_request)
    returning id into v_order;

    for r in select x.value as line, x.ordinality as n from jsonb_array_elements(v_lines) with ordinality x loop
      v_price := (r.line ->> 'price')::bigint;
      -- Running shares, so the amounts add up to the total to the agora.
      v_amount := case when v_sub = 0 then 0
        else div((v_cum + v_price)::numeric * v_total, v_sub)::bigint - div(v_cum::numeric * v_total, v_sub)::bigint end;
      v_cum := v_cum + v_price;
      loop
        v_short := private.random_code(8);
        v_short := left(v_short, 4) || '-' || right(v_short, 4);
        exit when not exists (select 1 from public.tickets t where t.event_id = v_event.id and t.short = v_short);
      end loop;
      insert into public.tickets (order_id, event_id, type_id, seat_id, type_name, place, row_label, seat_label,
                                  n, price, amount, code, short, paid_at)
      values (v_order, v_event.id, (r.line ->> 'type')::uuid, (r.line ->> 'seat_id')::uuid, r.line -> 'name',
              r.line ->> 'place', r.line ->> 'row', r.line ->> 'seat', r.n,
              round(v_price / 100.0, 2), round(v_amount / 100.0, 2), '2M1.' || private.random_code(26), v_short,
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
    select trim(s.notify_email) into v_notify from public.settings s where s.id = 1;
    if v_notify <> '' then
      insert into public.mail_outbox (kind, order_id, recipient) values ('owner', v_order, v_notify);
    end if;
  end if;
  perform private.log('order', v_event.id, v_order, null,
    jsonb_build_object('tickets', v_total_count, 'total', round(v_total / 100.0, 2)));
  return jsonb_build_object('ok', true, 'id', v_order, 'token', v_token, 'code', v_code);
end $$;

-- Cancels tickets of a locked order; the order goes when none is left.
create function private.cancel(p_order public.orders, p_ids uuid[], p_by text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.tickets set status = 'cancelled' where order_id = p_order.id and id = any (p_ids);
  if not exists (select 1 from public.tickets t where t.order_id = p_order.id and t.status = 'valid') then
    update public.orders set status = 'cancelled', cancelled_at = now(), cancelled_by = p_by, cancel_reason = p_reason
     where id = p_order.id;
    if p_order.email <> '' then
      insert into public.mail_outbox (kind, order_id, recipient) values ('cancelled', p_order.id, p_order.email);
    end if;
  end if;
  perform private.log('cancel', p_order.event_id, p_order.id, null, jsonb_build_object('tickets', cardinality(p_ids)));
end $$;

-- =====================================================================
-- Visitors
-- =====================================================================
create function public.public_events() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(private.card_json(x) order by x.starts_at, x.id), '[]'::jsonb)
    from public.events x
   where x.id in (select e.id from public.events e where e.status in ('published', 'cancelled')
                   order by e.starts_at desc limit 300)
$$;

create function public.public_event(p_slug text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v public.events;
begin
  select * into v from public.events x where x.slug = p_slug and x.status in ('published', 'cancelled');
  if not found then return null; end if;
  return private.card_json(v) || jsonb_build_object(
    'description', v.description, 'map_url', v.map_url, 'max_per_order', v.max_per_order,
    'pay_note', private.pay_note(v.pay_note), 'plan', v.plan, 'signup_url', null,
    'types', coalesce((select jsonb_agg(jsonb_build_object(
          'id', y.id, 'zone', y.zone, 'kind', y.kind, 'name', y.name, 'price', y.price, 'color', y.color,
          'left', (select case when l.n is null then null else least(l.n, 50) end
                     from (select private.type_left(y, v) as n) l))
        order by y.sort, y.id)
      from public.ticket_types y where y.event_id = v.id and not y.removed), '[]'::jsonb),
    'seats', coalesce((select jsonb_agg(jsonb_build_object('k', s.key, 't', s.type_id,
          'busy', s.blocked or exists (select 1 from public.tickets t where t.seat_id = s.id and t.status = 'valid'))
        order by s.key)
      from public.event_seats s join public.ticket_types y on y.id = s.type_id and not y.removed
     where s.event_id = v.id), '[]'::jsonb));
end $$;

create function public.check_promo(p_event uuid, p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.promo_codes; v_error text;
begin
  if not private.hit('promo:ip:' || private.ip(), 30, interval '15 minutes') then return private.fail('rate'); end if;
  if not exists (select 1 from public.events e where e.id = p_event and e.status <> 'draft') then
    return private.fail('promo_invalid');
  end if;
  select * into v from public.promo_codes c where c.code = upper(trim(p_code));
  v_error := private.promo_error(v, p_event);
  if v_error is not null then return private.fail(v_error); end if;
  return jsonb_build_object('ok', true, 'code', v.code, 'percent', v.percent, 'amount', v.amount);
end $$;

create function public.create_order(p jsonb) returns jsonb
language sql security definer set search_path = '' as $$
  select private.make_order(p, null) - 'id' - 'again'
$$;

create function public.order_by_token(p_token text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.order_json(o) from public.orders o where o.token = p_token
$$;

create function public.find_my_tickets(p_phone text, p_doc text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_phone text := private.norm_phone(p_phone); v_hashes text[] := '{}'; v_orders jsonb;
begin
  if not private.hit('find:ip:' || private.ip(), 10, interval '15 minutes') then return private.fail('rate'); end if;
  if v_phone is not null and not private.hit('find:phone:' || v_phone, 6, interval '15 minutes') then
    return private.fail('rate');
  end if;
  if private.norm_doc('tz', p_doc) is not null then
    v_hashes := v_hashes || private.doc_hash('tz', private.norm_doc('tz', p_doc));
  end if;
  if private.norm_doc('passport', p_doc) is not null then
    v_hashes := v_hashes || private.doc_hash('passport', private.norm_doc('passport', p_doc));
  end if;
  select jsonb_agg(jsonb_build_object(
      'token', o.token, 'code', o.code, 'title', e.title, 'starts_at', e.starts_at,
      'tickets', (select count(*) from public.tickets t where t.order_id = o.id and t.status = 'valid'),
      'due', private.due(o.id), 'status', o.status)
    order by o.created_at desc, o.id)
    into v_orders
    from public.orders o join public.events e on e.id = o.event_id
   where o.phone = v_phone and o.doc_hash = any (v_hashes)
     and e.status <> 'draft' and e.starts_at > now() - interval '400 days';
  if v_orders is null then return private.fail('not_found'); end if;
  return jsonb_build_object('ok', true, 'orders', v_orders);
end $$;

create function public.cancel_my_order(p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.orders; v_ids uuid[];
begin
  select * into v from public.orders o where o.token = p_token for update;
  if not found then return private.fail('not_found'); end if;
  if v.status = 'cancelled' then return jsonb_build_object('ok', true); end if;
  perform 1 from public.tickets t where t.order_id = v.id order by t.id for update;
  if exists (select 1 from public.tickets t where t.order_id = v.id and t.status = 'valid' and t.entered_at is not null) then
    return private.fail('entered');
  end if;
  if exists (select 1 from public.tickets t where t.order_id = v.id and t.status = 'valid' and t.paid_at is not null and t.amount > 0) then
    return private.fail('paid');
  end if;
  if not private.can_cancel(v) then return private.fail('late'); end if;
  select array_agg(t.id) into v_ids from public.tickets t where t.order_id = v.id and t.status = 'valid';
  perform private.cancel(v, v_ids, 'buyer', null);
  return jsonb_build_object('ok', true);
end $$;

-- =====================================================================
-- Staff
-- =====================================================================
create function public.staff_me() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('user_id', s.user_id, 'name', s.name, 'role', s.role, 'phone', s.phone, 'email', s.email)
    from public.staff s where s.user_id = (select auth.uid()) and s.active
$$;

create function public.staff_events() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require('admin', 'cashier', 'controller');
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', e.id, 'slug', e.slug, 'title', e.title, 'starts_at', e.starts_at, 'ends_at', e.ends_at, 'status', e.status,
      'sold', c.sold, 'paid', c.paid, 'entered', c.entered) order by e.starts_at, e.id)
    from public.events e
    cross join lateral (select count(*) sold, count(t.paid_at) paid, count(t.entered_at) entered
                          from public.tickets t where t.event_id = e.id and t.status = 'valid') c
   where e.status in ('published', 'cancelled')
     and coalesce(e.ends_at, e.starts_at + interval '6 hours') > now() - interval '24 hours'), '[]'::jsonb);
end $$;

-- One entry per ticket. Used by the scanner and by "pay and let in".
-- p_scan names one attempt: sent again after a lost answer it gets the same 'ok' (again = true).
create function private.scan(p_ticket uuid, p_event uuid, p_scan uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare t public.tickets; o public.orders; v_state text; v_again boolean := false;
begin
  select * into t from public.tickets x where x.id = p_ticket for update;
  if not found then return jsonb_build_object('state', 'not_found'); end if;
  select * into o from public.orders x where x.id = t.order_id;
  v_state := case
    when t.event_id is distinct from p_event then 'wrong_event'
    when t.status = 'cancelled' then 'cancelled'
    when t.entered_at is not null and p_scan is not null and t.entered_scan = p_scan then 'again'
    when t.entered_at is not null then 'used'
    when t.paid_at is null then 'unpaid'
    else 'ok' end;
  if v_state = 'again' then
    v_state := 'ok';
    v_again := true;
  elsif v_state = 'ok' then
    update public.tickets set entered_at = now(), entered_by = (select auth.uid()), entered_scan = p_scan where id = t.id returning * into t;
    perform private.log('enter', t.event_id, t.order_id, t.id);
  end if;
  return jsonb_build_object('state', v_state, 'again', v_again, 'ticket', private.ticket_json(t),
      'order', (select jsonb_build_object('id', o.id, 'code', o.code, 'name', o.name, 'phone', o.phone,
          'tickets', count(*), 'entered', count(x.entered_at), 'due', private.due(o.id))
        from public.tickets x where x.order_id = o.id and x.status = 'valid'))
    || case when v_state = 'wrong_event'
         then jsonb_build_object('event_title', (select e.title from public.events e where e.id = t.event_id))
         else '{}'::jsonb end;
end $$;

create function public.scan_ticket(p_code text, p_event uuid, p_scan uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_code text := upper(regexp_replace(coalesce(p_code, ''), '[[:space:]]', '', 'g')); v_id uuid; v_short text;
begin
  perform private.require('admin', 'cashier', 'controller');
  if v_code like '2M1.%' then
    select t.id into v_id from public.tickets t where t.code = v_code;
  else
    v_short := regexp_replace(v_code, '[^A-Z0-9]', '', 'g');
    if length(v_short) = 8 then
      select t.id into v_id from public.tickets t
       where t.event_id = p_event and t.short = left(v_short, 4) || '-' || right(v_short, 4);
    end if;
  end if;
  if v_id is null then return jsonb_build_object('state', 'not_found'); end if;
  return private.scan(v_id, p_event, p_scan);
end $$;

create function public.take_payment(p_order uuid, p_tickets uuid[], p_method text, p_enter uuid default null, p_scan uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.orders; v_sum numeric; v_scan jsonb;
begin
  perform private.require('admin', 'cashier', 'controller');
  if p_method is null or p_method not in ('cash', 'bit', 'transfer', 'card') then raise exception 'bad_method'; end if;
  select * into v from public.orders o where o.id = p_order for update;
  if not found then return private.fail('not_found'); end if;
  if v.status = 'cancelled' then return private.fail('cancelled'); end if;
  v_sum := private.pay(v.id, p_tickets, p_method);
  if v_sum = 0 then return private.fail('already_paid'); end if;
  if p_enter is not null and exists (select 1 from public.tickets t where t.id = p_enter and t.order_id = v.id) then
    v_scan := private.scan(p_enter, v.event_id, p_scan);
  end if;
  -- At the door nobody needs a mail.
  if p_enter is null and v.email <> '' then
    insert into public.mail_outbox (kind, order_id, recipient) values ('paid', v.id, v.email);
  end if;
  return jsonb_build_object('ok', true, 'amount', v_sum, 'scan', v_scan);
end $$;

create function public.staff_find_orders(p_event uuid, p_q text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_q text := trim(coalesce(p_q, ''));
  v_like text;
  v_code text;
  v_digits text := '';
begin
  perform private.require('admin', 'cashier');
  v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_code := upper(regexp_replace(v_q, '[^A-Za-z0-9]', '', 'g'));
  if v_q ~ '^[0-9+() .-]+$' then
    v_digits := regexp_replace(v_q, '[^0-9]', '', 'g');
    if v_digits like '00%' then v_digits := substr(v_digits, 3); end if;
    if v_digits like '9720%' then v_digits := '972' || substr(v_digits, 5);
    elsif v_digits like '0%' then v_digits := substr(v_digits, 2); end if;
  end if;
  return coalesce((select jsonb_agg(private.staff_order_json(o) order by o.created_at desc, o.id)
    from public.orders o
   where o.id in (select x.id from public.orders x
           where x.event_id = p_event and (
             v_q = ''
             or x.name ilike v_like
             or (length(v_digits) >= 4 and x.phone like '%' || v_digits || '%')
             or replace(x.code, '-', '') in (v_code, '2M' || v_code)
             or exists (select 1 from public.tickets t where t.order_id = x.id and replace(t.short, '-', '') = v_code))
           order by x.created_at desc, x.id
           limit case when v_q = '' then 30 else 50 end)), '[]'::jsonb);
end $$;

create function public.staff_create_order(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb; v_method text := nullif(p ->> 'pay', '');
begin
  perform private.require('admin', 'cashier');
  if v_method is not null and v_method not in ('cash', 'bit', 'transfer', 'card') then raise exception 'bad_method'; end if;
  v := private.make_order(p, (select auth.uid()));
  if (v ->> 'ok')::boolean and v_method is not null and v -> 'again' is null then
    perform private.pay((v ->> 'id')::uuid, null, v_method);
  end if;
  return v;
end $$;

-- =====================================================================
-- Admin
-- =====================================================================
create function public.admin_events() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require('admin');
  return coalesce((select jsonb_agg(private.admin_json(e, false) order by e.starts_at desc nulls first, e.created_at desc, e.id)
                     from public.events e), '[]'::jsonb);
end $$;

create function public.admin_event(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v public.events;
begin
  perform private.require('admin');
  select * into v from public.events e where e.id = p_event;
  if not found then raise exception 'not_found'; end if;
  return private.admin_json(v, true);
end $$;

-- Everything of an event a visitor can see; a change of it asks for a site rebuild.
create function private.site_view(p_event uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select (to_jsonb(e) - 'updated_at' - 'created_at' - 'hall_id' - 'layout_id') || jsonb_build_object('types',
      (select jsonb_agg((to_jsonb(y) - 'event_id') order by y.sort, y.id)
         from public.ticket_types y where y.event_id = e.id and not y.removed))
    from public.events e where e.id = p_event
$$;

create function private.site_changed() returns void
language sql security definer set search_path = '' as $$
  update private.site_rebuild set changed_at = now() where id = 1
$$;

create function public.save_event(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := private.to_uuid(p ->> 'id');
  v_old public.events;
  v_new_id uuid;
  v_before jsonb;
  v_status text := coalesce(p ->> 'status', 'draft');
  v_slug text := lower(trim(coalesce(p ->> 'slug', '')));
  v_types jsonb := coalesce(nullif(p -> 'types', 'null'::jsonb), '[]'::jsonb);
  v_seats jsonb := coalesce(nullif(p -> 'seats', 'null'::jsonb), '[]'::jsonb);
  v_keep uuid[] := '{}';
  v_keys text[] := '{}';
  v_type_id uuid;
  v_constraint text;
  r record;
  e jsonb;
begin
  perform private.require('admin');
  if coalesce(p ->> 'id', '') <> '' then
    select * into v_old from public.events x where x.id = v_id for update;
    if not found then raise exception 'not_found'; end if;
    v_before := private.site_view(v_id);
    if v_slug = '' then v_slug := v_old.slug; end if;
  end if;
  if v_slug = '' then v_slug := 'event-' || lower(private.random_code(6)); end if;
  if v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(v_slug) not between 3 and 80 or v_slug like 'etude-%' then
    raise exception 'bad_slug';
  end if;
  if exists (select 1 from public.events x where x.slug = v_slug and x.id is distinct from v_id) then
    raise exception 'slug_taken';
  end if;
  if v_status <> 'draft' and nullif(p ->> 'starts_at', '') is null then raise exception 'no_date'; end if;
  if v_status = 'published' then
    if not private.has_text(p -> 'title') then raise exception 'no_title'; end if;
    if jsonb_array_length(v_types) = 0 then raise exception 'no_types'; end if;
  end if;

  v_new_id := coalesce(v_id, gen_random_uuid());
  begin
    insert into public.events (id, slug, status, title, summary, description, place, address, map_url,
        starts_at, ends_at, poster, poster_small, hall_id, layout_id, plan, capacity, max_per_order,
        sales_open, sales_until, pay_note)
    values (v_new_id, v_slug, v_status, private.obj(p -> 'title'), private.obj(p -> 'summary'),
        private.obj(p -> 'description'), private.obj(p -> 'place'), private.obj(p -> 'address'),
        coalesce(p ->> 'map_url', ''), nullif(p ->> 'starts_at', '')::timestamptz, nullif(p ->> 'ends_at', '')::timestamptz,
        nullif(p ->> 'poster', ''), nullif(p ->> 'poster_small', ''),
        (select h.id from public.halls h where h.id = private.to_uuid(p ->> 'hall_id')),
        (select l.id from public.hall_layouts l where l.id = private.to_uuid(p ->> 'layout_id')),
        nullif(p -> 'plan', 'null'::jsonb), (p ->> 'capacity')::int, coalesce((p ->> 'max_per_order')::int, 10),
        coalesce((p ->> 'sales_open')::boolean, true), nullif(p ->> 'sales_until', '')::timestamptz,
        private.obj(p -> 'pay_note'))
    on conflict (id) do update set
        slug = excluded.slug, status = excluded.status, title = excluded.title, summary = excluded.summary,
        description = excluded.description, place = excluded.place, address = excluded.address,
        map_url = excluded.map_url, starts_at = excluded.starts_at, ends_at = excluded.ends_at,
        poster = excluded.poster, poster_small = excluded.poster_small, hall_id = excluded.hall_id,
        layout_id = excluded.layout_id, plan = excluded.plan, capacity = excluded.capacity,
        max_per_order = excluded.max_per_order, sales_open = excluded.sales_open,
        sales_until = excluded.sales_until, pay_note = excluded.pay_note;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'events_slug_key' then raise exception 'slug_taken'; end if;
    raise;
  end;

  -- Ticket types: change by id, add the new ones.
  for e in select * from jsonb_array_elements(v_types) loop
    v_type_id := private.to_uuid(e ->> 'id');
    if v_type_id is not null then
      select y.kind, y.name into r from public.ticket_types y where y.id = v_type_id and y.event_id = v_new_id and not y.removed;
      if not found then raise exception 'not_found'; end if;
      -- A sold type cannot turn from entry into seats or back.
      if r.kind <> coalesce(e ->> 'kind', 'entry')
         and exists (select 1 from public.tickets t where t.type_id = v_type_id and t.status = 'valid') then
        raise exception 'type_sold:%', coalesce(r.name ->> 'ru', r.name ->> 'en', r.name ->> 'he', '');
      end if;
      update public.ticket_types set zone = nullif(e ->> 'zone', ''), kind = coalesce(e ->> 'kind', 'entry'),
          name = private.obj(e -> 'name'), price = coalesce((e ->> 'price')::numeric, 0),
          capacity = (e ->> 'capacity')::int, color = coalesce(nullif(e ->> 'color', ''), '#ffe500'),
          sort = coalesce((e ->> 'sort')::int, 0)
       where id = v_type_id;
    else
      insert into public.ticket_types (event_id, zone, kind, name, price, capacity, color, sort)
      values (v_new_id, nullif(e ->> 'zone', ''), coalesce(e ->> 'kind', 'entry'), private.obj(e -> 'name'),
          coalesce((e ->> 'price')::numeric, 0), (e ->> 'capacity')::int,
          coalesce(nullif(e ->> 'color', ''), '#ffe500'), coalesce((e ->> 'sort')::int, 0))
      returning id into v_type_id;
    end if;
    v_keep := v_keep || v_type_id;
  end loop;

  select y.name into r from public.ticket_types y
   where y.event_id = v_new_id and not y.removed and y.id <> all (v_keep)
     and exists (select 1 from public.tickets t where t.type_id = y.id and t.status = 'valid')
   order by y.sort, y.id limit 1;
  if found then raise exception 'type_sold:%', coalesce(r.name ->> 'ru', r.name ->> 'en', r.name ->> 'he', ''); end if;

  -- Seats: upsert by key; each takes the seat type of its zone.
  for e in select * from jsonb_array_elements(v_seats) loop
    select y.id into v_type_id from public.ticket_types y
     where y.id = any (v_keep) and y.kind = 'seat' and y.zone = e ->> 'zone' order by y.sort, y.id limit 1;
    continue when not found; -- a zone without a price is not on sale
    -- A sold seat keeps its row, number and type: the buyer's ticket names them.
    select s.row_label, s.seat_label into r from public.event_seats s
     where s.event_id = v_new_id and s.key = e ->> 'key'
       and (s.row_label <> coalesce(e ->> 'row', '') or s.seat_label <> coalesce(e ->> 'seat', '') or s.type_id <> v_type_id)
       and exists (select 1 from public.tickets t where t.seat_id = s.id and t.status = 'valid');
    if found then raise exception 'seat_sold:%-%', r.row_label, r.seat_label; end if;
    insert into public.event_seats (event_id, type_id, key, place, row_label, seat_label, blocked)
    values (v_new_id, v_type_id, e ->> 'key', coalesce(e ->> 'place', 'row'), coalesce(e ->> 'row', ''),
        coalesce(e ->> 'seat', ''), coalesce((e ->> 'off')::boolean, false))
    on conflict (event_id, key) do update set type_id = excluded.type_id, place = excluded.place,
        row_label = excluded.row_label, seat_label = excluded.seat_label, blocked = excluded.blocked;
    v_keys := v_keys || (e ->> 'key');
  end loop;

  select s.row_label, s.seat_label into r from public.event_seats s
   where s.event_id = v_new_id and s.key <> all (v_keys)
     and exists (select 1 from public.tickets t where t.seat_id = s.id and t.status = 'valid')
   order by s.row_label, s.seat_label limit 1;
  if found then raise exception 'seat_sold:%-%', r.row_label, r.seat_label; end if;
  delete from public.event_seats s where s.event_id = v_new_id and s.key <> all (v_keys);

  update public.ticket_types y set removed = true
   where y.event_id = v_new_id and y.id <> all (v_keep)
     and exists (select 1 from public.tickets t where t.type_id = y.id);
  delete from public.ticket_types y where y.event_id = v_new_id and y.id <> all (v_keep) and not y.removed;

  if (v_status <> 'draft' or v_old.status <> 'draft') and v_before is distinct from private.site_view(v_new_id) then
    perform private.site_changed();
  end if;
  perform private.log('save_event', v_new_id, null, null, jsonb_build_object('status', v_status));
  return jsonb_build_object('id', v_new_id, 'slug', v_slug);
end $$;

create function public.delete_event(p_event uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.events;
begin
  perform private.require('admin');
  select * into v from public.events e where e.id = p_event for update;
  if not found then raise exception 'not_found'; end if;
  if exists (select 1 from public.orders o where o.event_id = p_event) then raise exception 'has_orders'; end if;
  delete from public.events where id = p_event;
  if v.status <> 'draft' then perform private.site_changed(); end if;
  perform private.log('delete_event', p_event, null, null);
end $$;

create function public.event_report(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require('admin');
  if not exists (select 1 from public.events e where e.id = p_event) then raise exception 'not_found'; end if;
  return jsonb_build_object(
    'stats', private.stats(p_event),
    'by_type', coalesce((select jsonb_agg(jsonb_build_object('name', y.name, 'price', y.price, 'sold', c.sold,
          'paid', c.paid, 'entered', c.entered, 'capacity', y.capacity) order by y.sort, y.id)
        from public.ticket_types y
        cross join lateral (select count(*) sold, count(t.paid_at) paid, count(t.entered_at) entered
                              from public.tickets t where t.type_id = y.id and t.status = 'valid') c
       where y.event_id = p_event and (not y.removed or c.sold > 0)), '[]'::jsonb),
    -- payments, refunds and total are money, not counts.
    'by_staff', coalesce((select jsonb_agg(to_jsonb(g) order by g.name, g.method) from (
        select p.taken_by_name as name, p.method,
               coalesce(sum(p.amount) filter (where p.kind = 'payment'), 0) as payments,
               coalesce(sum(p.amount) filter (where p.kind = 'refund'), 0) as refunds,
               sum(case when p.kind = 'payment' then p.amount else -p.amount end) as total
          from public.payments p where p.event_id = p_event group by p.taken_by_name, p.method) g), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'order_id', p.order_id, 'order_code', o.code,
          'order_name', o.name, 'kind', p.kind, 'amount', p.amount, 'method', p.method,
          'taken_by_name', p.taken_by_name, 'note', p.note, 'created_at', p.created_at) order by p.created_at desc, p.id)
        from public.payments p join public.orders o on o.id = p.order_id where p.event_id = p_event), '[]'::jsonb),
    'orders', coalesce((select jsonb_agg(private.staff_order_json(o) order by o.created_at desc, o.id)
        from public.orders o where o.event_id = p_event), '[]'::jsonb));
end $$;

create function public.cancel_tickets(p_order uuid, p_tickets uuid[], p_refund text, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.orders; v_ids uuid[]; v_refund numeric; v_entered boolean; v_by text;
begin
  perform private.require('admin');
  select * into v from public.orders o where o.id = p_order for update;
  if not found then return private.fail('not_found'); end if;
  select array_agg(x.id), coalesce(sum(x.amount) filter (where x.paid_at is not null), 0), bool_or(x.entered_at is not null)
    into v_ids, v_refund, v_entered
    from (select * from public.tickets t where t.order_id = v.id and t.status = 'valid'
            and (p_tickets is null or t.id = any (p_tickets)) order by t.id for update) x;
  if v_ids is null then return private.fail('not_found'); end if;
  if v_entered then return private.fail('entered'); end if;
  if v_refund > 0 and (p_refund is null or p_refund not in ('cash', 'bit', 'transfer', 'card')) then
    return private.fail('refund_method');
  end if;
  select s.name into v_by from public.staff s where s.user_id = (select auth.uid());
  if v_refund > 0 then
    insert into public.payments (order_id, event_id, kind, amount, method, ticket_ids, taken_by, taken_by_name, note)
    values (v.id, v.event_id, 'refund', v_refund, p_refund, v_ids, (select auth.uid()), v_by, coalesce(p_reason, ''));
    perform private.log('refund', v.event_id, v.id, null, jsonb_build_object('amount', v_refund, 'method', p_refund));
  end if;
  perform private.cancel(v, v_ids, v_by, nullif(trim(p_reason), ''));
  return jsonb_build_object('ok', true, 'refunded', v_refund);
end $$;

create function public.reset_entry(p_ticket uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare t public.tickets;
begin
  perform private.require('admin');
  update public.tickets set entered_at = null, entered_by = null, entered_scan = null where id = p_ticket returning * into t;
  if not found then raise exception 'not_found'; end if;
  perform private.log('reset_entry', t.event_id, t.order_id, t.id);
end $$;

create function public.resend_tickets(p_order uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.orders;
begin
  perform private.require('admin');
  select * into v from public.orders o where o.id = p_order;
  if not found then raise exception 'not_found'; end if;
  if v.email = '' then return private.fail('no_email'); end if;
  if not (select s.mail_ready from public.settings s where s.id = 1) then return private.fail('mail_off'); end if;
  insert into public.mail_outbox (kind, order_id, recipient) values ('tickets', v.id, v.email);
  perform private.log('resend', v.event_id, v.id, null);
  return jsonb_build_object('ok', true);
end $$;

create function public.make_promos(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_count int := (p ->> 'count')::int;
  v_prefix text := trim(both '-' from regexp_replace(upper(coalesce(p ->> 'prefix', '')), '[^A-Z0-9-]', '', 'g'));
  v_percent numeric := (p ->> 'percent')::numeric;
  v_amount numeric := (p ->> 'amount')::numeric;
  v_code text;
  v_codes text[] := '{}';
begin
  perform private.require('admin');
  if v_count is null or v_count not between 1 and 500 then raise exception 'bad_count'; end if;
  if num_nonnulls(v_percent, v_amount) <> 1 then raise exception 'bad_value'; end if;
  v_prefix := left(v_prefix, 20);
  while cardinality(v_codes) < v_count loop
    v_code := case when v_prefix = '' then private.random_code(8) else v_prefix || '-' || private.random_code(6) end;
    insert into public.promo_codes (code, event_id, percent, amount, max_uses, valid_until, note)
    values (v_code, private.to_uuid(p ->> 'event_id'), v_percent, v_amount, 1,
            nullif(p ->> 'valid_until', '')::timestamptz, coalesce(p ->> 'note', ''))
    on conflict (code) do nothing;
    if found then v_codes := v_codes || v_code; end if;
  end loop;
  perform private.log('make_promos', private.to_uuid(p ->> 'event_id'), null, null, jsonb_build_object('count', v_count));
  return to_jsonb(v_codes);
end $$;

-- =====================================================================
-- Edge function (service role only)
-- =====================================================================
create function public.jobs_take(p_limit int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  update public.mail_outbox set status = 'failed', error = coalesce(error, 'stuck')
   where status = 'sending' and tries >= 5 and taken_at < now() - interval '5 minutes';
  with picked as (
    select m.id from public.mail_outbox m
     where m.status = 'new' or (m.status = 'sending' and m.taken_at < now() - interval '5 minutes')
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

create function public.jobs_done(p_id bigint, p_ok boolean, p_error text default null) returns void
language sql security definer set search_path = '' as $$
  update public.mail_outbox set
    status = case when p_ok then 'sent' when tries >= 5 then 'failed' else 'new' end,
    sent_at = case when p_ok then now() end,
    error = case when p_ok then null else left(p_error, 500) end
  where id = p_id
$$;

create function public.jobs_off(p_id bigint) returns void
language sql security definer set search_path = '' as $$
  update public.mail_outbox set status = 'off' where id = p_id
$$;

create function public.order_for_mail(p_token text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.order_json(o) || jsonb_build_object('phone', o.phone, 'email', o.email)
    from public.orders o where o.token = p_token
$$;

create function public.rebuild_take() returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update private.site_rebuild set asked_at = now()
   where id = 1 and changed_at > coalesce(asked_at, '-infinity'::timestamptz)
     and (asked_at is null or asked_at < now() - interval '60 seconds');
  return found;
end $$;

create function public.rebuild_done(p_note text) returns void
language sql security definer set search_path = '' as $$
  update private.site_rebuild set note = left(p_note, 500) where id = 1
$$;

create function public.set_ready(p_mail boolean, p_rebuild boolean) returns void
language sql security definer set search_path = '' as $$
  update public.settings set mail_ready = coalesce(p_mail, mail_ready), rebuild_ready = coalesce(p_rebuild, rebuild_ready)
   where id = 1
$$;

create function public.staff_pin_password(p_user uuid, p_pin text) returns text
language sql stable security definer set search_path = '' as $$
  select encode(extensions.hmac(p_user::text || ':' || p_pin, private.secret('pin_pepper'), 'sha256'), 'hex')
$$;

-- Counts the try before anyone checks the PIN, so parallel guesses can't slip through.
-- p_ip: the caller's address as the edge function saw it (else the request's own).
create function public.staff_login_begin(p_phone text, p_pin text, p_ip text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_phone text := private.norm_phone(p_phone); v_user uuid; v_email text; p private.staff_pin;
begin
  if not private.hit('pin:ip:' || coalesce(nullif(p_ip, ''), private.ip()), 30, interval '1 hour') then
    return jsonb_build_object('state', 'locked', 'until', now() + interval '1 hour');
  end if;
  select s.user_id, coalesce(u.email, s.email) into v_user, v_email
    from public.staff s join auth.users u on u.id = s.user_id
   where s.phone = v_phone and s.active and s.role in ('cashier', 'controller');
  if v_user is null then return jsonb_build_object('state', 'wrong'); end if;

  insert into private.staff_pin (user_id) values (v_user) on conflict (user_id) do nothing;
  select * into p from private.staff_pin x where x.user_id = v_user for update;
  if p.locked_until > now() then return jsonb_build_object('state', 'locked', 'until', p.locked_until); end if;
  if p.locked_until is not null then p.fails := 0; end if; -- the lock has run out
  p.fails := p.fails + 1;
  update private.staff_pin set fails = p.fails,
      locked_until = case when p.fails >= 5 then now() + interval '15 minutes' end
   where user_id = v_user;
  if p_pin is null or p_pin !~ '^[0-9]{6}$' then return jsonb_build_object('state', 'wrong'); end if;
  return jsonb_build_object('state', 'ok', 'user_id', v_user, 'email', v_email,
                            'password', public.staff_pin_password(v_user, p_pin));
end $$;

create function public.staff_login_ok(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update private.staff_pin set fails = 0, locked_until = null where user_id = p_user;
  update public.staff set last_login_at = now() where user_id = p_user;
end $$;

create function public.staff_upsert(p_user uuid, p_name text, p_role text, p_phone text, p_email text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_phone text := private.norm_phone(p_phone); v_constraint text;
begin
  if v_phone is null and (coalesce(trim(p_phone), '') <> '' or p_role <> 'admin') then raise exception 'phone'; end if;
  insert into public.staff (user_id, name, role, phone, email)
  values (p_user, trim(p_name), p_role, v_phone, nullif(lower(trim(p_email)), ''))
  on conflict (user_id) do update set name = excluded.name, role = excluded.role, phone = excluded.phone,
    email = excluded.email, active = true;
exception when unique_violation then
  get stacked diagnostics v_constraint = constraint_name;
  if v_constraint = 'staff_phone_key' then raise exception 'phone_taken'; end if;
  raise;
end $$;

create function public.staff_role(p_user uuid) returns text
language sql stable security definer set search_path = '' as $$
  select s.role from public.staff s where s.user_id = p_user and s.active
$$;

-- null = leave as it is.
create function public.staff_update(p_user uuid, p_name text default null, p_role text default null, p_active boolean default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.staff;
begin
  -- All changes queue here, so two admins cannot switch each other off at once.
  perform 1 from public.staff s where s.role = 'admin' order by s.user_id for update;
  select * into v from public.staff s where s.user_id = p_user for update;
  if not found then raise exception 'not_found'; end if;
  if v.role = 'admin' and v.active and (coalesce(p_role, v.role) <> 'admin' or not coalesce(p_active, v.active))
     and not exists (select 1 from public.staff s where s.role = 'admin' and s.active and s.user_id <> p_user) then
    raise exception 'last_admin';
  end if;
  if coalesce(p_role, v.role) <> 'admin' and v.phone is null then raise exception 'phone'; end if;
  update public.staff set name = coalesce(nullif(trim(p_name), ''), name), role = coalesce(p_role, role),
    active = coalesce(p_active, active) where user_id = p_user;
end $$;

create function public.setup_link_make(p_email text, p_name text, p_token_hash text) returns void
language sql security definer set search_path = '' as $$
  insert into private.setup_links (token_hash, email, name) values (p_token_hash, lower(trim(p_email)), trim(p_name))
$$;

create function public.setup_link_use(p_token_hash text) returns jsonb
language sql security definer set search_path = '' as $$
  update private.setup_links set used_at = now()
   where token_hash = p_token_hash and used_at is null and expires_at > now()
  returning jsonb_build_object('email', email, 'name', name)
$$;

-- =====================================================================
-- Triggers and timed jobs
-- =====================================================================
-- Wakes the edge function. It must never make the caller's work fail.
create function private.ping() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform net.http_post('https://nzcrrizkbvyettkvzxfv.supabase.co/functions/v1/app/jobs', '{}'::jsonb);
exception when others then
  null; -- the minute tick tries again
end $$;

create function private.on_ping() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.ping();
  return null;
end $$;

create trigger mail_outbox_ping after insert on public.mail_outbox
  for each statement execute function private.on_ping();
create trigger site_rebuild_ping after update of changed_at on private.site_rebuild
  for each row when (new.changed_at is distinct from old.changed_at) execute function private.on_ping();

create function private.touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;
create trigger events_touch before update on public.events for each row execute function private.touch();
create trigger hall_layouts_touch before update on public.hall_layouts for each row execute function private.touch();

create function private.tick() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.mail_outbox m
              where m.status = 'new' or (m.status = 'sending' and m.taken_at < now() - interval '5 minutes'))
     or exists (select 1 from private.site_rebuild r where r.changed_at > coalesce(r.asked_at, '-infinity'::timestamptz)) then
    perform private.ping();
  end if;
end $$;

create function private.cleanup() returns void
language sql security definer set search_path = '' as $$
  delete from private.rate where at < now() - interval '2 days';
  delete from private.setup_links where used_at < now() - interval '30 days';
$$;

select cron.schedule('2m-tick', '* * * * *', 'select private.tick()');
select cron.schedule('2m-cleanup', '15 3 * * *', 'select private.cleanup()');
-- Past and upcoming pages stay fresh, and the free project stays awake.
select cron.schedule('2m-nightly', '30 2 * * *', 'select private.site_changed()');

-- =====================================================================
-- Who may run what
-- =====================================================================
do $$
declare
  f record;
  visitors constant text[] := array['public_events', 'public_event', 'check_promo', 'create_order', 'order_by_token',
    'find_my_tickets', 'cancel_my_order'];
  staff constant text[] := array['staff_me', 'staff_events', 'scan_ticket', 'take_payment', 'staff_find_orders',
    'staff_create_order', 'admin_events', 'admin_event', 'save_event', 'delete_event', 'event_report',
    'cancel_tickets', 'reset_entry', 'resend_tickets', 'make_promos'];
  service constant text[] := array['jobs_take', 'jobs_done', 'jobs_off', 'order_for_mail', 'rebuild_take',
    'rebuild_done', 'set_ready', 'staff_login_begin', 'staff_login_ok', 'staff_pin_password', 'staff_upsert',
    'staff_role', 'staff_update', 'setup_link_make', 'setup_link_use'];
begin
  for f in select p.oid::regprocedure as sig, p.proname as name, n.nspname as schema
             from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
            where (n.nspname = 'public' and p.proname = any (visitors || staff || service))
               or n.nspname = 'private' loop
    if f.schema = 'private' and f.name in ('my_role', 'is_admin') then
      execute format('revoke all on function %s from public, anon', f.sig); -- the RLS policies need them
      continue;
    end if;
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.schema = 'private' then continue; end if;
    if f.name = any (visitors) then
      execute format('grant execute on function %s to anon, authenticated, service_role', f.sig);
    elsif f.name = any (staff) then
      execute format('grant execute on function %s to authenticated', f.sig);
    else
      execute format('grant execute on function %s to service_role', f.sig);
    end if;
  end loop;
end $$;
