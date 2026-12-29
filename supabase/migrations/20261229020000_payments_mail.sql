-- Ways to pay: cash and cheque (at the entrance only), Bit and bank transfer (we contact the buyer). No cards.
-- Safe to run more than once.

-- 'card' stays allowed in the table for rows that may already have it; the functions below no longer take it.
alter table public.payments drop constraint if exists payments_method_check;
alter table public.payments add constraint payments_method_check check (method in ('cash', 'cheque', 'bit', 'transfer', 'card'));

-- How the buyer said they would pay, so that we know whom to contact.
alter table public.orders add column if not exists pay_by text;
alter table public.orders drop constraint if exists orders_pay_by_check;
alter table public.orders add constraint orders_pay_by_check check (pay_by in ('cash', 'cheque', 'bit', 'transfer'));

create or replace function private.order_base(p_order public.orders) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p_order.id, 'code', p_order.code, 'token', p_order.token, 'lang', p_order.lang, 'name', p_order.name,
    'created_at', p_order.created_at, 'status', p_order.status, 'subtotal', p_order.subtotal,
    'discount', p_order.discount, 'total', p_order.total, 'promo_code', p_order.promo_code,
    'pay_by', p_order.pay_by,
    'due', private.due(p_order.id),
    'tickets', coalesce((select jsonb_agg(private.ticket_json(t) order by t.n, t.id)
                           from public.tickets t where t.order_id = p_order.id), '[]'::jsonb))
$$;

create or replace function public.create_order(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb := private.make_order(p, null);
begin
  if (v ->> 'ok')::boolean and v -> 'again' is null and p ->> 'pay_by' in ('cash', 'cheque', 'bit', 'transfer') then
    update public.orders set pay_by = p ->> 'pay_by' where id = (v ->> 'id')::uuid and total > 0;
  end if;
  return v - 'id' - 'again';
end $$;

create or replace function public.take_payment(p_order uuid, p_tickets uuid[], p_method text, p_enter uuid default null, p_scan uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.orders; v_sum numeric; v_scan jsonb;
begin
  perform private.require('admin', 'cashier', 'controller');
  if p_method is null or p_method not in ('cash', 'cheque', 'bit', 'transfer') then raise exception 'bad_method'; end if;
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

create or replace function public.staff_create_order(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb; v_method text := nullif(p ->> 'pay', '');
begin
  perform private.require('admin', 'cashier');
  if v_method is not null and v_method not in ('cash', 'cheque', 'bit', 'transfer') then raise exception 'bad_method'; end if;
  v := private.make_order(p, (select auth.uid()));
  if (v ->> 'ok')::boolean and v_method is not null and v -> 'again' is null then
    perform private.pay((v ->> 'id')::uuid, null, v_method);
  end if;
  return v;
end $$;

create or replace function public.cancel_tickets(p_order uuid, p_tickets uuid[], p_refund text, p_reason text) returns jsonb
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
  if v_refund > 0 and (p_refund is null or p_refund not in ('cash', 'cheque', 'bit', 'transfer')) then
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

-- The common text about paying, unless it was changed by hand in the settings.
update public.settings set pay_note = jsonb_build_object(
  'ru', 'Наличные и чек принимаем только на входе, перед началом. Для оплаты через Bit или банковским переводом мы свяжемся с вами. Вопросы: WhatsApp 054-779-8676.',
  'en', 'We take cash and cheques only at the entrance, before the start. To pay by Bit or bank transfer, we will contact you. Questions: WhatsApp 054-779-8676.',
  'he', 'מזומן וצ׳קים מתקבלים רק בכניסה, לפני תחילת האירוע. לתשלום בביט או בהעברה בנקאית ניצור איתכם קשר. שאלות: וואטסאפ 054-779-8676.')
where id = 1 and pay_note = jsonb_build_object(
  'ru', 'Оплатить можно наличными, через Bit или переводом. Напишите нам в WhatsApp: 054-779-8676. Можно и на входе.',
  'en', 'Pay in cash, by Bit or bank transfer. Message us on WhatsApp: 054-779-8676. You can also pay at the door.',
  'he', 'אפשר לשלם במזומן, בביט או בהעברה בנקאית. כתבו לנו בוואטסאפ: 054-779-8676. אפשר גם בכניסה.');

-- Letters that were not sent (no key yet, or the mail service refused them) go out again: only for events still ahead.
create or replace function public.retry_mails() returns int
language plpgsql security definer set search_path = '' as $$
declare v_count int;
begin
  perform private.require('admin');
  update public.mail_outbox m set status = 'new', tries = 0, error = null
    from public.orders o join public.events e on e.id = o.event_id
   where o.id = m.order_id and m.status in ('off', 'failed') and m.kind <> 'cancelled'
     and o.status = 'active' and e.status = 'published' and e.starts_at > now();
  get diagnostics v_count = row_count;
  if v_count > 0 then perform private.ping(); end if;
  return v_count;
end $$;
revoke all on function public.retry_mails() from public, anon, authenticated;
grant execute on function public.retry_mails() to authenticated;
