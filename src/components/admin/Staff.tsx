import { useState } from 'preact/hooks';
import { staffAction, type StaffAction } from '../../lib/api';
import { SITE } from '../../lib/config';
import { dateTime, normPhone, validPhone, waLink } from '../../lib/format';
import type { Role, StaffMe } from '../../lib/types';
import { ROLES, allRows, copy, phoneText, table } from './lib';
import { Act, Field, Loading, Modal, checked, confirmBox, toast, useLoad, val } from './ui';

interface Person { user_id: string; name: string; role: Role; phone: string | null; email: string | null; active: boolean; last_login_at: string | null }

const WHY: Record<string, string> = {
  name: 'Введите имя.', phone: 'Проверьте номер телефона.', phone_taken: 'Этот телефон уже есть у другого сотрудника.',
  email: 'Проверьте email.', weak_pin: 'PIN — это 6 цифр, не слишком простых: выберите другой.',
  role: 'Выберите роль.', not_found: 'Этого сотрудника уже нет. Обновите страницу.', not_allowed: 'Для администратора это действие недоступно.',
  self: 'Свой собственный вход выключить нельзя.', last_admin: 'Это последний действующий администратор: его выключить нельзя.',
  forbidden: 'Это может только администратор.',
};
async function act<R = object>(body: StaffAction) {
  const r = await staffAction<R>(body);
  if (!r.ok) throw new Error(WHY[r.error] ?? `Сервер отказал: ${r.error}`);
  return r;
}

type Shown = { name: string; phone: string; pin: string } | null;

function PinShown({ p, onClose }: { p: NonNullable<Shown>; onClose: () => void }) {
  const phone = normPhone(p.phone);
  const local = phoneText(phone);
  const text = `${p.name}, это ваш вход для работы на мероприятиях 2M Media.\n${SITE}/staff/\nТелефон: ${local}\nPIN: ${p.pin}`;
  return (
    <Modal title="PIN для входа" onClose={onClose}>
      <p>{p.name}, телефон {local}</p>
      <p class="ad-pin">{p.pin}</p>
      <p class="ad-hint">PIN показывается только сейчас. Отправьте его или запишите: потом можно будет только выдать новый.</p>
      <div class="ad-actions">
        <a class="ad-btn ad-btn-main" href={waLink(p.phone, text)} target="_blank" rel="noopener noreferrer">Отправить в WhatsApp</a>
        <Act run={() => copy(text)} done="Скопировано">Скопировать</Act>
      </div>
    </Modal>
  );
}

export function StaffList({ me }: { me: StaffMe }) {
  const list = useLoad(() => allRows<Person>(() => table('staff').select('user_id,name,role,phone,email,active,last_login_at').order('created_at').order('user_id')), []);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<'cashier' | 'controller'>('controller');
  const [auto, setAuto] = useState(true);
  const [pin, setPin] = useState('');
  const [shown, setShown] = useState<Shown>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [admin, setAdmin] = useState({ name: '', email: '' });
  const [link, setLink] = useState('');

  const create = async () => {
    const e: Record<string, string> = {};
    if (!name.trim()) e.name = 'Введите имя.';
    if (!validPhone(phone)) e.phone = 'Проверьте номер: например 054-123-4567.';
    if (!auto && !/^\d{6}$/.test(pin)) e.pin = 'PIN — это ровно 6 цифр.';
    setErrors(e);
    if (Object.keys(e).length) return false;
    const r = await act<{ pin: string }>({ action: 'create', name: name.trim(), phone, role, ...(auto ? {} : { pin }) });
    setShown({ name: name.trim(), phone, pin: r.pin });
    setName(''); setPhone(''); setPin('');
    void list.reload();
  };
  const update = async (body: StaffAction) => { await act(body); await list.reload(); };

  return (
    <>
      <div class="ad-head"><h1>Сотрудники</h1></div>
      <section class="ad-card">
        <h2>Новый кассир или контролёр</h2>
        <p class="ad-hint">Они входят по телефону и PIN на странице {SITE}/staff/.</p>
        <form class="ad-grid" onSubmit={(e) => e.preventDefault()}>
          <Field label="Имя" error={errors.name}><input value={name} onInput={(e) => setName(val(e))} autocomplete="off" /></Field>
          <Field label="Телефон" error={errors.phone}><input type="tel" value={phone} onInput={(e) => setPhone(val(e))} autocomplete="off" /></Field>
          <Field label="Роль" hint={role === 'cashier' ? 'Продаёт и принимает оплату.' : 'Проверяет билеты на входе и может принять оплату.'}>
            <select value={role} onChange={(e) => setRole(val(e) as 'cashier' | 'controller')}>
              <option value="controller">Контролёр</option>
              <option value="cashier">Кассир</option>
            </select>
          </Field>
          <div>
            <label class="ad-check"><input type="checkbox" checked={auto} onChange={(e) => setAuto(checked(e))} /> PIN придумать автоматически</label>
            {!auto && <Field label="PIN, 6 цифр" error={errors.pin}><input inputMode="numeric" maxLength={6} value={pin} onInput={(e) => setPin(val(e).replace(/\D/g, ''))} autocomplete="off" /></Field>}
          </div>
        </form>
        <div class="ad-actions"><Act kind="main" run={create}>Создать сотрудника</Act></div>
      </section>

      {!list.data ? <Loading state={list} /> : (
        <ul class="ad-rows">
          {list.data.map((p) => (
            <li key={p.user_id} class={p.active ? '' : 'ad-off'}>
              <div class="ad-rows-main">
                <strong>{p.name}{p.user_id === me.user_id ? ' (вы)' : ''}</strong>
                <span class="ad-muted">{[ROLES[p.role], p.phone ? phoneText(p.phone) : p.email, p.last_login_at ? `вход ${dateTime(p.last_login_at, 'ru')}` : 'ещё не входил', p.active ? '' : 'выключен'].filter(Boolean).join(', ')}</span>
              </div>
              {p.user_id !== me.user_id && (
                <div class="ad-actions">
                  {p.role !== 'admin' && (
                    <>
                      <select aria-label={`Роль: ${p.name}`} value={p.role} onChange={async (e) => {
                        const el = e.currentTarget as HTMLSelectElement;
                        const next = el.value as Role;
                        try {
                          if (await confirmBox({ title: 'Сменить роль?', text: `${p.name}: ${ROLES[p.role]} → ${ROLES[next]}`, ok: 'Сменить' })) {
                            await update({ action: 'update', user_id: p.user_id, role: next });
                            toast('Роль изменена');
                          } else el.value = p.role;
                        } catch (x) { el.value = p.role; toast(x instanceof Error ? x.message : String(x), true); }
                      }}>
                        <option value="cashier">Кассир</option>
                        <option value="controller">Контролёр</option>
                      </select>
                      <Act run={async () => {
                        if (!(await confirmBox({ title: 'Выдать новый PIN?', text: `Старый PIN у «${p.name}» перестанет работать.`, ok: 'Выдать новый' }))) return false;
                        const r = await act<{ pin: string }>({ action: 'set_pin', user_id: p.user_id });
                        setShown({ name: p.name, phone: p.phone ?? '', pin: r.pin });
                      }}>Новый PIN</Act>
                    </>
                  )}
                  <Act done={p.active ? 'Вход выключен' : 'Вход включён'} run={async () => {
                    if (p.active && !(await confirmBox({ title: 'Выключить вход?', text: `«${p.name}» больше не сможет войти, пока вы не включите обратно.`, ok: 'Выключить', danger: true }))) return false;
                    await update({ action: 'update', user_id: p.user_id, active: !p.active });
                  }}>{p.active ? 'Выключить' : 'Включить'}</Act>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <section class="ad-card">
        <h2>Пригласить администратора</h2>
        <p class="ad-hint">Администратор видит и меняет всё: мероприятия, деньги, сотрудников.</p>
        <form class="ad-grid" onSubmit={(e) => e.preventDefault()}>
          <Field label="Имя" error={errors.aname}><input value={admin.name} onInput={(e) => setAdmin({ ...admin, name: val(e) })} autocomplete="off" /></Field>
          <Field label="Email" error={errors.aemail}><input type="email" value={admin.email} onInput={(e) => setAdmin({ ...admin, email: val(e) })} autocomplete="off" /></Field>
        </form>
        <div class="ad-actions">
          <Act run={async () => {
            const e: Record<string, string> = {};
            if (!admin.name.trim()) e.aname = 'Введите имя.';
            if (!/^\S+@\S+\.\S+$/.test(admin.email.trim())) e.aemail = 'Проверьте email.';
            setErrors(e);
            if (Object.keys(e).length) return false;
            const r = await act<{ link: string }>({ action: 'invite_admin', name: admin.name.trim(), email: admin.email.trim() });
            setLink(r.link);
            void list.reload();
          }}>Создать приглашение</Act>
        </div>
        {link && (
          <div class="ad-note">
            <p>Передайте эту ссылку человеку: по ней он придумает пароль. Ссылка одноразовая, действует 7 дней.</p>
            <p class="ad-code">{link}</p>
            <Act run={() => copy(link)} done="Ссылка скопирована">Скопировать ссылку</Act>
          </div>
        )}
      </section>
      {shown && <PinShown p={shown} onClose={() => setShown(null)} />}
    </>
  );
}
