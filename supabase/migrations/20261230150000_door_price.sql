-- The price at the door: a ticket sold at the desk can cost more or less than on the site.
-- It is on from the day of the event, or always (events.door_always). Sales do not touch it, a promo code does.
-- Safe to run more than once. Goes after 20261229230000_sales.sql; if that one is run again, run this one again too.

do $$ begin
  if to_regclass('public.sales') is null then
    raise exception 'Сначала вставьте файл с распродажами (10-rasprodazhi.sql), потом этот.';
  end if;
end $$;

alter table public.ticket_types add column if not exists door_price numeric(10, 2) check (door_price >= 0); -- null = as on the site
alter table public.events add column if not exists door_always boolean not null default false; -- false = from the day of the event
alter table public.events add column if not exists door_show boolean not null default true; -- visitors see it on the event's page
alter table public.tickets add column if not exists at_door boolean not null default false; -- sold at the door price

-- When the door price starts; null = always. The day begins at midnight in Israel; doors of a late party open the evening before.
create or replace function private.door_from(p_event public.events) returns timestamptz
language sql immutable set search_path = '' as $$
  select case when not p_event.door_always then
    least(date_trunc('day', p_event.starts_at at time zone 'Asia/Jerusalem') at time zone 'Asia/Jerusalem',
          p_event.starts_at - interval '6 hours') end
$$;

create or replace function private.door_open(p_event public.events) returns boolean
language sql stable set search_path = '' as $$
  select p_event.door_always or coalesce(private.door_from(p_event) <= now(), false)
$$;

-- =====================================================================
-- Selling
-- =====================================================================
-- As in the sales file; a ticket at the door price gets no sale.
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
     where l.line -> 'door' is null and (cardinality(s.type_ids) = 0 or (l.line ->> 'type')::uuid = any (s.type_ids))
     order by off desc, i, k
  loop
    exit when r.off <= 0;
    continue when v_out -> (r.i - 1) ->> 'sale' is not null or v_rest[r.k] <= 0;
    v_rest[r.k] := v_rest[r.k] - 1;
    v_out := jsonb_set(v_out, array[(r.i - 1)::text], jsonb_build_object('off', r.off, 'sale', v_ids[r.k]));
  end loop;
  return v_out;
end $$;

-- As in the sales file, now with the door price.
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
  v_door boolean := false;     -- sold at the desk while the door price is on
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

  v_door := p_staff is not null and private.door_open(v_event);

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
  for r in select y.id, y.name, coalesce(d.price, y.price) as price, d.price is not null as door
             from public.ticket_types y cross join lateral (select case when v_door then y.door_price end as price) d
            where y.event_id = v_event.id and v_qty ? y.id::text order by y.sort, y.id loop
    for i in 1..(v_qty ->> r.id::text)::int loop
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('type', r.id, 'name', r.name, 'price', (r.price * 100)::bigint)
        || case when r.door then '{"door": true}'::jsonb else '{}'::jsonb end);
    end loop;
    v_per_type := jsonb_set(v_per_type, array[r.id::text], v_qty -> r.id::text);
  end loop;

  -- Seats.
  for e in select * from jsonb_array_elements(v_seats) loop
    k := e #>> '{}';
    select s.id seat_id, s.place, s.row_label, s.seat_label, s.blocked, y.id type_id, y.name,
           coalesce(d.price, y.price) as price, d.price is not null as door
      into r
      from public.event_seats s join public.ticket_types y on y.id = s.type_id
      cross join lateral (select case when v_door then y.door_price end as price) d
     where s.event_id = v_event.id and s.key = k and y.kind = 'seat' and not y.removed;
    if not found or r.blocked or k = any (v_keys)
       or exists (select 1 from public.tickets t where t.seat_id = r.seat_id and t.status = 'valid') then
      return private.fail('seat_taken', to_jsonb(k));
    end if;
    v_keys := v_keys || k;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('type', r.type_id, 'name', r.name, 'price', (r.price * 100)::bigint,
      'seat_id', r.seat_id, 'place', r.place, 'row', r.row_label, 'seat', r.seat_label)
      || case when r.door then '{"door": true}'::jsonb else '{}'::jsonb end);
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
                                  n, price, amount, sale_id, at_door, code, short, paid_at)
      values (v_order, v_event.id, (r.line ->> 'type')::uuid, (r.line ->> 'seat_id')::uuid, r.line -> 'name',
              r.line ->> 'place', r.line ->> 'row', r.line ->> 'seat', r.n,
              round(v_price / 100.0, 2), round(v_amount / 100.0, 2), v_sale, r.line -> 'door' is not null, '2M1.' || private.random_code(26), v_short,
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

-- The event for the desk: what visitors see, with the door prices also when they are hidden from visitors.
create or replace function public.staff_event(p_slug text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v public.events; v_out jsonb;
begin
  perform private.require('admin', 'cashier');
  v_out := public.public_event(p_slug);
  if v_out is null then return null; end if;
  select * into v from public.events e where e.slug = p_slug;
  return v_out || jsonb_build_object(
    'door_from', private.door_from(v),
    'types', coalesce((select jsonb_agg(x.value || jsonb_build_object('door_price', y.door_price) order by x.ordinality)
      from jsonb_array_elements(v_out -> 'types') with ordinality x
      join public.ticket_types y on y.id = (x.value ->> 'id')::uuid), '[]'::jsonb));
end $$;

-- =====================================================================
-- Shapes, and saving an event
-- =====================================================================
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
          'door_price', case when v.door_show then y.door_price end,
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

create or replace function private.ticket_json(p_ticket public.tickets) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p_ticket.id, 'code', p_ticket.code, 'short', p_ticket.short, 'n', p_ticket.n,
    'type_name', p_ticket.type_name,
    'color', (select y.color from public.ticket_types y where y.id = p_ticket.type_id),
    'place', p_ticket.place, 'row', p_ticket.row_label, 'seat', p_ticket.seat_label,
    'seat_key', (select s.key from public.event_seats s where s.id = p_ticket.seat_id),
    'price', p_ticket.price, 'amount', p_ticket.amount, 'at_door', p_ticket.at_door, 'paid', p_ticket.paid_at is not null,
    'entered_at', p_ticket.entered_at, 'status', p_ticket.status)
$$;

create or replace function private.admin_json(p_event public.events, p_plan boolean) returns jsonb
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
    'door_always', p_event.door_always, 'door_show', p_event.door_show,
    'types', coalesce((select jsonb_agg(jsonb_build_object(
          'id', y.id, 'zone', y.zone, 'kind', y.kind, 'name', y.name, 'price', y.price, 'door_price', y.door_price, 'capacity', y.capacity,
          'color', y.color, 'sort', y.sort,
          'sold', (select count(*) from public.tickets t where t.type_id = y.id and t.status = 'valid'))
        order by y.sort, y.id)
      from public.ticket_types y where y.event_id = p_event.id and not y.removed), '[]'::jsonb),
    'sold_seats', coalesce((select jsonb_agg(s.key order by s.key) from public.event_seats s
      join public.tickets t on t.seat_id = s.id and t.status = 'valid' where s.event_id = p_event.id), '[]'::jsonb),
    'stats', private.stats(p_event.id))
$$;

create or replace function public.save_event(p jsonb) returns jsonb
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
        sales_open, sales_until, pay_note, door_always, door_show)
    values (v_new_id, v_slug, v_status, private.obj(p -> 'title'), private.obj(p -> 'summary'),
        private.obj(p -> 'description'), private.obj(p -> 'place'), private.obj(p -> 'address'),
        coalesce(p ->> 'map_url', ''), nullif(p ->> 'starts_at', '')::timestamptz, nullif(p ->> 'ends_at', '')::timestamptz,
        nullif(p ->> 'poster', ''), nullif(p ->> 'poster_small', ''),
        (select h.id from public.halls h where h.id = private.to_uuid(p ->> 'hall_id')),
        (select l.id from public.hall_layouts l where l.id = private.to_uuid(p ->> 'layout_id')),
        nullif(p -> 'plan', 'null'::jsonb), (p ->> 'capacity')::int, coalesce((p ->> 'max_per_order')::int, 10),
        coalesce((p ->> 'sales_open')::boolean, true), nullif(p ->> 'sales_until', '')::timestamptz,
        private.obj(p -> 'pay_note'),
        coalesce((p ->> 'door_always')::boolean, v_old.door_always, false), coalesce((p ->> 'door_show')::boolean, v_old.door_show, true))
    on conflict (id) do update set
        slug = excluded.slug, status = excluded.status, title = excluded.title, summary = excluded.summary,
        description = excluded.description, place = excluded.place, address = excluded.address,
        map_url = excluded.map_url, starts_at = excluded.starts_at, ends_at = excluded.ends_at,
        poster = excluded.poster, poster_small = excluded.poster_small, hall_id = excluded.hall_id,
        layout_id = excluded.layout_id, plan = excluded.plan, capacity = excluded.capacity,
        max_per_order = excluded.max_per_order, sales_open = excluded.sales_open,
        sales_until = excluded.sales_until, pay_note = excluded.pay_note,
        door_always = excluded.door_always, door_show = excluded.door_show;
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
          door_price = case when e ? 'door_price' then (e ->> 'door_price')::numeric else door_price end, -- an older page does not send it
          capacity = (e ->> 'capacity')::int, color = coalesce(nullif(e ->> 'color', ''), '#ffe500'),
          sort = coalesce((e ->> 'sort')::int, 0)
       where id = v_type_id;
    else
      insert into public.ticket_types (event_id, zone, kind, name, price, door_price, capacity, color, sort)
      values (v_new_id, nullif(e ->> 'zone', ''), coalesce(e ->> 'kind', 'entry'), private.obj(e -> 'name'),
          coalesce((e ->> 'price')::numeric, 0), (e ->> 'door_price')::numeric, (e ->> 'capacity')::int,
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

-- =====================================================================
-- Who may run what
-- =====================================================================
revoke all on function private.door_from(public.events), private.door_open(public.events), private.sale_lines(uuid, jsonb),
  private.make_order(jsonb, uuid), private.ticket_json(public.tickets), private.admin_json(public.events, boolean),
  public.public_event(text), public.staff_event(text), public.save_event(jsonb) from public, anon, authenticated;
grant execute on function public.public_event(text) to anon, authenticated, service_role;
grant execute on function public.staff_event(text), public.save_event(jsonb) to authenticated;
