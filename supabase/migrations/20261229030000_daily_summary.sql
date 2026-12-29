-- One letter a day to the owner, with the results of the day, instead of a letter about every order.
-- It goes out at 23:00 Israel time, only when tickets were sold or money came in or went back.
-- Safe to run more than once.

alter table public.mail_outbox alter column order_id drop not null;
alter table public.mail_outbox add column if not exists data jsonb; -- the span of a summary: from, to
alter table public.mail_outbox drop constraint if exists mail_outbox_kind_check;
alter table public.mail_outbox add constraint mail_outbox_kind_check check (kind in ('tickets', 'paid', 'cancelled', 'owner', 'summary'));
alter table public.mail_outbox drop constraint if exists mail_outbox_about_check;
alter table public.mail_outbox add constraint mail_outbox_about_check check (order_id is not null or kind = 'summary');

create table if not exists private.day_summary (
  id int primary key default 1 check (id = 1),
  till timestamptz -- up to when the last daily summary counted
);
insert into private.day_summary (id) values (1) on conflict do nothing;

-- What happened between two moments. Counted when the letter is sent, so no names or phones are stored a second time.
create or replace function private.summary_json(p_from timestamptz, p_to timestamptz) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('title', e.title, 'starts_at', e.starts_at, 'tickets', x.tickets, 'amount', x.amount,
               'total', (select count(*) from public.tickets a where a.event_id = e.id and a.status = 'valid')) order by e.starts_at, e.id)
        from (select t.event_id, count(*) as tickets, sum(t.amount) as amount from public.tickets t
               where t.status = 'valid' and t.created_at > p_from and t.created_at <= p_to group by t.event_id) x
        join public.events e on e.id = x.event_id), '[]'::jsonb),
    'money', coalesce((
      select jsonb_agg(jsonb_build_object('method', x.method, 'amount', x.amount) order by x.amount desc)
        from (select m.method, sum(case m.kind when 'refund' then -m.amount else m.amount end) as amount from public.payments m
               where m.created_at > p_from and m.created_at <= p_to group by m.method) x), '[]'::jsonb),
    'cancelled', (select coalesce(sum((a.details ->> 'tickets')::int), 0) from public.activity a
                   where a.action = 'cancel' and a.at > p_from and a.at <= p_to),
    -- Bit and bank transfer: these buyers wait for us to contact them.
    'waiting', coalesce((
      select jsonb_agg(jsonb_build_object('name', o.name, 'phone', o.phone, 'pay_by', o.pay_by, 'due', private.due(o.id), 'title', e.title)
               order by o.created_at, o.id)
        from public.orders o join public.events e on e.id = o.event_id
       where o.status = 'active' and o.pay_by in ('bit', 'transfer') and e.status = 'published' and e.starts_at > p_to
         and private.due(o.id) > 0), '[]'::jsonb))
$$;

-- Asked every hour; does its work once a day.
create or replace function private.daily_summary(p_now timestamptz default now()) returns void
language plpgsql security definer set search_path = '' as $$
declare v_to timestamptz := date_trunc('hour', p_now); v_from timestamptz; v_email text; v jsonb;
begin
  if extract(hour from v_to at time zone 'Asia/Jerusalem') <> 23 then return; end if;
  select coalesce(s.till, v_to - interval '1 day') into v_from from private.day_summary s where s.id = 1 for update;
  if v_from >= v_to then return; end if;
  update private.day_summary set till = v_to where id = 1;
  select trim(s.notify_email) into v_email from public.settings s where s.id = 1;
  if v_email = '' then return; end if;
  v := private.summary_json(v_from, v_to);
  if v -> 'events' = '[]'::jsonb and v -> 'money' = '[]'::jsonb then return; end if;
  insert into public.mail_outbox (kind, recipient, data) values ('summary', v_email, jsonb_build_object('from', v_from, 'to', v_to));
end $$;

-- The same letter at once, for the button in the settings: also shows whether the mail works.
create or replace function public.summary_now() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_email text; v_from timestamptz;
begin
  perform private.require('admin');
  select trim(s.notify_email) into v_email from public.settings s where s.id = 1;
  if v_email = '' then return private.fail('no_email'); end if;
  select coalesce(s.till, now() - interval '1 day') into v_from from private.day_summary s where s.id = 1;
  insert into public.mail_outbox (kind, recipient, data) values ('summary', v_email, jsonb_build_object('from', v_from, 'to', now()));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.jobs_take(p_limit int) returns jsonb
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
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'kind', t.kind, 'recipient', t.recipient, 'order_token', o.token, 'tries', t.tries)
           || case when t.kind = 'summary'
                then jsonb_build_object('summary', private.summary_json((t.data ->> 'from')::timestamptz, (t.data ->> 'to')::timestamptz))
                else '{}'::jsonb end order by t.id), '[]'::jsonb)
    into v from taken t left join public.orders o on o.id = t.order_id;
  return v;
end $$;

-- Letters to buyers that were not sent go out again: only for events still ahead.
create or replace function public.retry_mails() returns int
language plpgsql security definer set search_path = '' as $$
declare v_count int;
begin
  perform private.require('admin');
  update public.mail_outbox m set status = 'new', tries = 0, error = null
    from public.orders o join public.events e on e.id = o.event_id
   where o.id = m.order_id and m.status in ('off', 'failed') and m.kind in ('tickets', 'paid')
     and o.status = 'active' and e.status = 'published' and e.starts_at > now();
  get diagnostics v_count = row_count;
  if v_count > 0 then perform private.ping(); end if;
  return v_count;
end $$;

-- Letters about single orders that still wait are not needed any more.
update public.mail_outbox set status = 'off' where kind = 'owner' and status = 'new';

revoke all on table private.day_summary from public, anon, authenticated;
revoke all on function private.summary_json(timestamptz, timestamptz), private.daily_summary(timestamptz), public.summary_now(),
  public.jobs_take(int), public.retry_mails() from public, anon, authenticated;
grant execute on function public.summary_now(), public.retry_mails() to authenticated;
grant execute on function public.jobs_take(int) to service_role;

select cron.schedule('2m-summary', '1 * * * *', 'select private.daily_summary()');

-- Making an order: the same as before, without the letter to the owner.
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
  end if;
  perform private.log('order', v_event.id, v_order, null,
    jsonb_build_object('tickets', v_total_count, 'total', round(v_total / 100.0, 2)));
  return jsonb_build_object('ok', true, 'id', v_order, 'token', v_token, 'code', v_code);
end $$;
revoke all on function private.make_order(jsonb, uuid) from public, anon, authenticated;
