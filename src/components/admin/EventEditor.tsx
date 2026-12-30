import { useEffect, useRef, useState } from 'preact/hooks';
import { adminEvent, deleteEvent, saveEvent } from '../../lib/api';
import { SITE, type Lang } from '../../lib/config';
import { money, tr } from '../../lib/format';
import { checkPlan } from '../../lib/plan';
import type { L10n, Plan } from '../../lib/types';
import PlanView from '../plan/PlanView';
import { PlanModal, problemText } from './PlanModal';
import { allRows, errText, slugify, table, uid, uploadPoster } from './lib';
import { L10nFields } from './L10nFields';
import { emptyDraft, newType, planZones, saveError, slugOf, toDraft, toSave, validate, type Draft, type Errors, type PlainType } from './model';
import { Preview } from './Preview';
import { Act, Field, Loading, Modal, checked, clearDirty, confirmBox, go, toast, useGuard, useLoad, val } from './ui';

export interface Hall { id: string; name: string; place: L10n; address: L10n; map_url: string; archived: boolean }
export interface Layout { id: string; hall_id: string; name: string; plan: Plan }

export const loadHalls = () => Promise.all([
  allRows<Hall>(() => table('halls').select('id,name,place,address,map_url,archived').order('name').order('id')),
  allRows<Layout>(() => table('hall_layouts').select('id,hall_id,name,plan').order('name').order('id')),
]).then(([halls, layouts]) => ({ halls, layouts }));

export function EventEditor({ id }: { id: string | null }) {
  const data = useLoad(async () => {
    const [event, halls, settings, door] = await Promise.all([
      id ? adminEvent(id) : null,
      loadHalls(),
      table('settings').select('pay_note').eq('id', 1).maybeSingle(),
      // The site is published before the database file with the door price is pasted.
      table('events').select('door_always').limit(1),
    ]);
    return { draft: event ? toDraft(event) : emptyDraft(), orders: event ? event.stats.sold : 0, sold: event?.types ?? [], ...halls, common: (settings.data?.pay_note ?? {}) as L10n, hasDoor: !door.error };
  }, [id]);
  if (!data.data) return <Loading state={data} />;
  return <Editor {...data.data} />;
}

function Editor({ draft: initial, orders, sold, halls, layouts, common, hasDoor }: { draft: Draft; orders: number; sold: { id: string; sold: number }[]; halls: Hall[]; layouts: Layout[]; common: L10n; hasDoor: boolean }) {
  const [d, setD] = useState(initial);
  const [saved, setSaved] = useState(() => JSON.stringify(initial));
  const [errors, setErrors] = useState<Errors>({});
  const [lang, setLang] = useState<Lang>('ru');
  const [payLang, setPayLang] = useState<Lang>('ru');
  const [preview, setPreview] = useState(false);
  const [editPlan, setEditPlan] = useState(false);
  const [duplicate, setDuplicate] = useState(false);
  const [uploading, setUploading] = useState(false);
  const folder = useRef(initial.id ?? uid());
  const form = useRef<HTMLDivElement>(null);
  const dirty = JSON.stringify(d) !== saved;
  // A plan being edited in its window counts too: going back must not drop it silently.
  useGuard(dirty || editPlan);
  // A mark goes as soon as its field is put right.
  const [tried, setTried] = useState<Draft['status']>('draft');
  useEffect(() => {
    setErrors((old) => {
      if (!Object.keys(old).length) return old;
      const still = validate(d, tried);
      return Object.fromEntries(Object.entries(old).filter(([k]) => k in still));
    });
  }, [d]);

  const set = (patch: Partial<Draft>) => setD((old) => ({ ...old, ...patch }));
  const soldOf = (typeId: string | null) => sold.find((t) => t.id === typeId)?.sold ?? 0;

  const showErrors = (e: Errors) => {
    setErrors(e);
    if (e.title) setLang('ru');
    setTimeout(() => form.current?.querySelector('.ad-bad')?.scrollIntoView({ block: 'center' }), 30);
  };

  /** Saves with the given status. Returns false when nothing was saved. */
  const save = async (status = d.status): Promise<boolean> => {
    const found = validate(d, status);
    setTried(status);
    if (Object.keys(found).length) {
      showErrors(found);
      toast('Не сохранено: проверьте отмеченные поля.', true);
      return false;
    }
    let result: { id: string; slug: string };
    try {
      result = await saveEvent(toSave(d, status));
    } catch (x) {
      const { field, text } = saveError(errText(x), d);
      showErrors({ [field]: text });
      toast(text, true);
      return false;
    }
    setErrors({});
    if (!d.id) {
      clearDirty();
      // The new event's own address: it loads again from the database.
      go(`#/events/${result.id}/edit`);
      return true;
    }
    try {
      const fresh = toDraft(await adminEvent(result.id));
      setD(fresh);
      setSaved(JSON.stringify(fresh));
    } catch {
      const next = { ...d, status };
      setD(next);
      setSaved(JSON.stringify(next));
    }
    return true;
  };

  // ---------- Hall ----------
  const takeLayout = (layoutId: string, keepPlace = true) => {
    const l = layouts.find((x) => x.id === layoutId);
    if (!l) return set({ layout_id: null, plan: null });
    const hall = halls.find((h) => h.id === l.hall_id)!;
    const fill = (mine: L10n, theirs: L10n): L10n => {
      const out = { ...mine };
      for (const k of ['ru', 'en', 'he'] as const) if (!keepPlace || !out[k]?.trim()) { if (theirs?.[k]) out[k] = theirs[k]; }
      return out;
    };
    setD((old) => ({ ...old, hall_id: l.hall_id, layout_id: l.id, plan: structuredClone(l.plan), place: fill(old.place, hall.place), address: fill(old.address, hall.address), map_url: old.map_url.trim() || hall.map_url }));
  };
  const pickHall = (hallId: string) => {
    const hall = halls.find((h) => h.id === hallId);
    const mine = layouts.filter((l) => l.hall_id === hallId);
    set({ hall_id: hall?.id ?? null, layout_id: null, plan: null });
    if (mine.length === 1) takeLayout(mine[0].id);
    else if (hall) setD((old) => ({
      ...old,
      place: Object.values(old.place).some((v) => v?.trim()) ? old.place : hall.place,
      address: Object.values(old.address).some((v) => v?.trim()) ? old.address : hall.address,
      map_url: old.map_url.trim() || hall.map_url,
    }));
  };
  const setMode = (mode: Draft['mode']) => {
    const untouched = (t: PlainType) => !t.id && !t.price && !t.door && !t.capacity;
    set({ mode, types: mode === 'hall' ? d.types.filter((t) => !untouched(t)) : d.types.length ? d.types : [newType({ ru: 'Входной билет', en: 'Entry ticket', he: 'כרטיס כניסה' })] });
  };

  const poster = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    setUploading(true);
    try {
      set(await uploadPoster(file, folder.current));
      toast('Афиша загружена. Не забудьте сохранить мероприятие.');
    } catch (x) {
      toast(`Афиша не загрузилась: ${errText(x)}`, true);
    }
    setUploading(false);
  };

  const doorHint = 'Пусто — как на сайте.';
  const typeRow = (t: PlainType, i: number) => {
    const change = (patch: Partial<PlainType>) => set({ types: d.types.map((x) => (x.ui === t.ui ? { ...x, ...patch } : x)) });
    const n = soldOf(t.id);
    return (
      <fieldset class={`ad-type${errors[`type:${t.ui}`] ? ' ad-bad' : ''}`} key={t.ui}>
        <legend>Билет {i + 1}{n ? `, продано ${n}` : ''}</legend>
        <div class="ad-grid ad-grid-3">
          {(['ru', 'en', 'he'] as const).map((l) => (
            <Field key={l} label={`Название, ${l.toUpperCase()}`}>
              <input dir={l === 'he' ? 'rtl' : 'ltr'} lang={l} value={t.name[l] ?? ''} onInput={(e) => change({ name: { ...t.name, [l]: val(e) } })} />
            </Field>
          ))}
        </div>
        <div class={`ad-grid ${hasDoor ? 'ad-grid-4' : 'ad-grid-3'}`}>
          <Field label="Цена, ₪"><input inputMode="decimal" value={t.price} onInput={(e) => change({ price: val(e) })} /></Field>
          {hasDoor && <Field label="Цена на месте, ₪" hint={doorHint}><input inputMode="decimal" value={t.door} onInput={(e) => change({ door: val(e) })} /></Field>}
          <Field label="Лимит, штук" hint="Пусто — без лимита."><input inputMode="numeric" value={t.capacity} onInput={(e) => change({ capacity: val(e) })} /></Field>
          <div class="ad-actions ad-end">
            <button type="button" class="ad-btn ad-btn-quiet" disabled={n > 0} title={n ? 'Есть проданные билеты' : ''} onClick={() => set({ types: d.types.filter((x) => x.ui !== t.ui) })}>Убрать</button>
          </div>
        </div>
        {errors[`type:${t.ui}`] && <p class="ad-error" role="alert">{errors[`type:${t.ui}`]}</p>}
      </fieldset>
    );
  };

  const zones = d.mode === 'hall' && d.plan ? planZones(d.plan) : [];
  const doorSet = d.types.some((t) => t.door.trim()) || zones.some((z) => z.used && d.zoneDoor[z.zone.key]?.trim());
  const problems = d.mode === 'hall' && d.plan ? checkPlan(d.plan) : [];
  const hallLayouts = layouts.filter((l) => l.hall_id === d.hall_id);
  const slug = slugOf(d);
  const needSaved = () => { if (dirty) { toast('Сначала сохраните изменения.', true); return true; } return false; };

  return (
    <div ref={form}>
      <div class="ad-head">
        <div>
          <p class="ad-crumbs"><a href="#/events">Мероприятия</a>{d.id && <> / <a href={`#/events/${d.id}`}>Заказы и касса</a></>}</p>
          <h1>{tr(d.title, 'ru') || (d.id ? 'Без названия' : 'Новое мероприятие')}</h1>
        </div>
        <span class={`ad-tag ad-tag-${d.status}`}>{{ draft: 'Черновик', published: 'Опубликовано', cancelled: 'Отменено' }[d.status]}</span>
      </div>

      <section class="ad-card">
        <h2>Тексты</h2>
        {errors.title && <p class="ad-error ad-bad" role="alert">{errors.title}</p>}
        <L10nFields lang={lang} onLang={setLang} onChange={(k, v) => set({ [k]: v })} fields={[
          { key: 'title', label: 'Название', value: d.title },
          { key: 'summary', label: 'Короткое описание для карточки', value: d.summary, rows: 2 },
          { key: 'description', label: 'Полное описание', value: d.description, rows: 7 },
          { key: 'place', label: 'Место', value: d.place },
          { key: 'address', label: 'Адрес', value: d.address },
        ]} />
      </section>

      <section class="ad-card">
        <h2>Когда и где</h2>
        <div class="ad-grid ad-grid-3">
          <Field label="Дата" error={errors.date}><input type="date" value={d.date} onInput={(e) => set({ date: val(e) })} /></Field>
          <Field label="Начало"><input type="time" value={d.start} onInput={(e) => set({ start: val(e) })} /></Field>
          <Field label="Окончание" hint={d.end && d.start && d.end <= d.start ? 'Окончание на следующий день.' : 'Можно не указывать.'}><input type="time" value={d.end} onInput={(e) => set({ end: val(e) })} /></Field>
        </div>
        <p class="ad-hint">Время израильское (Asia/Jerusalem), где бы вы ни находились.</p>
        <Field label="Ссылка на карту" error={errors.map_url}><input type="url" placeholder="https://maps.app.goo.gl/…" value={d.map_url} onInput={(e) => set({ map_url: val(e) })} /></Field>
        <Field label="Адрес страницы" error={errors.slug} hint={
          <>{SITE}/ru/events/{slug}{d.status === 'draft' && !d.slugManual ? '. Составляется из названия сам.' : '. Не меняется сам: ссылки, которые уже разослали, должны открываться.'}</>
        }>
          <input value={slug} autocapitalize="off" spellcheck={false} onInput={(e) => set({ slugManual: true, slug: val(e).toLowerCase() })}
            onBlur={() => d.slugManual && set({ slug: slugify(d.slug) })} />
        </Field>
        {d.slugManual && d.status === 'draft' && <button type="button" class="ad-link" onClick={() => set({ slugManual: false })}>Снова составлять из названия</button>}
      </section>

      <section class="ad-card">
        <h2>Афиша</h2>
        <div class="ad-poster">
          {d.poster_small ? <img src={d.poster_small} alt="Афиша" /> : <span class="ad-noposter">Нет афиши</span>}
          <div class="ad-actions">
            <label class="ad-btn ad-file" aria-busy={uploading}>
              {uploading && <span class="ad-spin" aria-hidden="true" />}{d.poster ? 'Заменить' : 'Загрузить картинку'}
              <input type="file" accept="image/*" onChange={poster} disabled={uploading} />
            </label>
            {d.poster && <button type="button" class="ad-btn ad-btn-quiet" onClick={() => set({ poster: null, poster_small: null })}>Убрать</button>}
          </div>
        </div>
      </section>

      <section class="ad-card">
        <h2>Билеты и места</h2>
        {errors.types && <p class="ad-error ad-bad" role="alert">{errors.types}</p>}
        <div class="ad-choice" role="radiogroup" aria-label="Как пускаем">
          <label><input type="radio" name="mode" checked={d.mode === 'plain'} onChange={() => setMode('plain')} /> Обычный вход, без схемы</label>
          <label><input type="radio" name="mode" checked={d.mode === 'hall'} onChange={() => setMode('hall')} /> Зал со схемой мест</label>
        </div>

        {d.mode === 'hall' && (
          <div class={errors.hall ? 'ad-bad' : ''}>
            {errors.hall && <p class="ad-error" role="alert">{errors.hall}</p>}
            {!halls.length && <p class="ad-note">Залов ещё нет. <a href="#/halls">Создайте зал</a> и вернитесь сюда.</p>}
            <div class="ad-grid">
              <Field label="Зал">
                <select value={d.hall_id ?? ''} onChange={(e) => pickHall(val(e))}>
                  <option value="">Выберите зал</option>
                  {halls.filter((h) => !h.archived || h.id === d.hall_id).map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
                </select>
              </Field>
              <Field label="Схема зала">
                <select value={d.layout_id ?? ''} disabled={!d.hall_id} onChange={async (e) => {
                  const el = e.currentTarget as HTMLSelectElement;
                  const next = el.value;
                  if (d.plan && next && !(await confirmBox({ title: 'Взять другую схему?', text: 'Схема этого мероприятия будет заменена выбранной.', ok: 'Заменить' }))) { el.value = d.layout_id ?? ''; return; }
                  if (next) takeLayout(next);
                }}>
                  <option value="">{d.plan && !d.layout_id ? 'Своя копия' : 'Выберите схему'}</option>
                  {hallLayouts.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              </Field>
            </div>
            {d.plan && (
              <>
                <p class="ad-hint">У мероприятия своя копия схемы: изменения здесь не трогают зал, а изменения зала — это мероприятие.</p>
                <div class="ad-planbox"><PlanView plan={d.plan} lang="ru" /></div>
                <div class="ad-actions">
                  <button type="button" class="ad-btn" onClick={() => setEditPlan(true)}>Изменить схему мероприятия</button>
                  <button type="button" class="ad-btn" disabled={!layouts.some((l) => l.id === d.layout_id)} onClick={async () => {
                    if (await confirmBox({ title: 'Взять схему заново?', text: 'Все изменения схемы, сделанные для этого мероприятия, пропадут: вместо них будет схема зала в том виде, какой она сейчас.', ok: 'Взять заново', danger: true })) takeLayout(d.layout_id!);
                  }}>Взять схему заново</button>
                </div>
                {problems.length > 0 && <ul class="ad-note ad-note-bad">{problems.map((p, i) => <li key={i}>{problemText(p, d.plan!)}</li>)}</ul>}
                <h3>Цены по зонам</h3>
                {zones.filter((z) => z.used).map(({ zone, places }) => (
                  <div class={`ad-zone${hasDoor ? ' ad-zone-door' : ''}${errors[`zone:${zone.key}`] ? ' ad-bad' : ''}`} key={zone.key}>
                    <span class="ad-swatch" style={{ background: zone.color }} aria-hidden="true" />
                    <span class="ad-zone-name"><strong>{tr(zone.name, 'ru') || 'Зона без названия'}</strong>
                      <span class="ad-muted">{zone.kind === 'seats' ? 'сидячие места' : 'входные, без мест'}: {places}{soldOf(d.zoneId[zone.key]) ? `, продано ${soldOf(d.zoneId[zone.key])}` : ''}</span></span>
                    <Field label="Цена, ₪" error={errors[`zone:${zone.key}`]}><input inputMode="decimal" value={d.zonePrice[zone.key] ?? ''} onInput={(e) => set({ zonePrice: { ...d.zonePrice, [zone.key]: val(e) } })} /></Field>
                    {hasDoor && <Field label="Цена на месте, ₪"><input inputMode="decimal" placeholder="как на сайте" value={d.zoneDoor[zone.key] ?? ''} onInput={(e) => set({ zoneDoor: { ...d.zoneDoor, [zone.key]: val(e) } })} /></Field>}
                  </div>
                ))}
              </>
            )}
          </div>
        )}

        {d.mode === 'hall' && <h3>Билеты без места, дополнительно к схеме</h3>}
        {d.types.map(typeRow)}
        <div class="ad-actions"><button type="button" class="ad-btn" onClick={() => set({ types: [...d.types, newType()] })}>Добавить тип билета</button></div>
        {doorSet && (
          <fieldset class="ad-type">
            <legend>Цена на месте</legend>
            <p class="ad-hint">Для тех, кто пришёл без билета и покупает в кассе. Кто заказал на сайте, платит цену своего заказа. Распродажи на цену на месте не действуют, промокоды действуют.</p>
            <div class="ad-choice" role="radiogroup" aria-label="Когда действует">
              <label><input type="radio" name="door" checked={!d.door_always} onChange={() => set({ door_always: false })} /> Только в день мероприятия</label>
              <label><input type="radio" name="door" checked={d.door_always} onChange={() => set({ door_always: true })} /> Всегда, при любой продаже в кассе</label>
            </div>
            <label class="ad-check"><input type="checkbox" checked={d.door_show} onChange={(e) => set({ door_show: checked(e) })} /> Показывать на странице мероприятия</label>
          </fieldset>
        )}
        <Field cls="ad-short" label="Всего мест на мероприятии" error={errors.capacity} hint="Общий лимит на все билеты. Пусто — без общего лимита."><input inputMode="numeric" value={d.capacity} onInput={(e) => set({ capacity: val(e) })} /></Field>
      </section>

      <section class="ad-card">
        <h2>Продажи и оплата</h2>
        <label class="ad-check"><input type="checkbox" checked={d.sales_open} onChange={(e) => set({ sales_open: checked(e) })} /> Продажи открыты</label>
        <div class="ad-grid ad-grid-3">
          <Field label="Продавать до даты" error={errors.until} hint="Пусто — без срока."><input type="date" value={d.until_date} onInput={(e) => set({ until_date: val(e) })} /></Field>
          <Field label="До времени"><input type="time" value={d.until_time} onInput={(e) => set({ until_time: val(e) })} /></Field>
          <Field label="Билетов в одном заказе, не больше" error={errors.max}><input inputMode="numeric" value={d.max_per_order} onInput={(e) => set({ max_per_order: val(e) })} /></Field>
        </div>
        <L10nFields lang={payLang} onLang={setPayLang} onChange={(_, v) => set({ pay_note: v })} fields={[{
          key: 'pay_note', label: 'Как оплатить', value: d.pay_note, rows: 3,
          hint: Object.values(d.pay_note).some((v) => v?.trim()) ? undefined : `Пусто на всех языках — покажем общий текст из настроек: «${tr(common, payLang)}»`,
        }]} />
      </section>

      {d.id && (
        <section class="ad-card">
          <h2>Другие действия</h2>
          <div class="ad-actions">
            <button type="button" class="ad-btn" onClick={() => { if (!needSaved()) setDuplicate(true); }}>Сделать копию на другую дату</button>
            {d.status === 'published' && <Act done="Мероприятие снято с сайта" run={async () => {
              if (!(await confirmBox({ title: 'Вернуть в черновики?', text: 'Страница исчезнет с сайта до новой публикации. Заказы и билеты останутся.', ok: 'В черновики' }))) return false;
              return (await save('draft')) && undefined;
            }}>Вернуть в черновики</Act>}
            {d.status === 'published' && <Act kind="danger" done="Мероприятие отменено" run={async () => {
              if (!(await confirmBox({ title: 'Отменить мероприятие?', text: `На сайте будет написано, что оно отменено, и продажи закроются.${orders ? `\nПродано билетов: ${orders}. Деньги за них возвращаются вручную: отмените билеты в заказах.` : ''}`, ok: 'Отменить мероприятие', danger: true }))) return false;
              return (await save('cancelled')) && undefined;
            }}>Отменить мероприятие</Act>}
            <Act kind="danger" done="Мероприятие удалено" run={async () => {
              if (!(await confirmBox({ title: 'Удалить мероприятие?', text: 'Оно пропадёт совсем. Вернуть будет нельзя.', ok: 'Удалить', danger: true }))) return false;
              try { await deleteEvent(d.id!); }
              catch (x) { throw new Error(/has_orders/.test(errText(x)) ? 'На это мероприятие уже были заказы, поэтому удалить его нельзя. Отмените его.' : errText(x)); }
              clearDirty();
              go('#/events');
            }}>Удалить</Act>
          </div>
        </section>
      )}

      {errors.form && <p class="ad-note ad-note-bad ad-bad" role="alert">{errors.form}</p>}
      <div class="ad-bar">
        <span class="ad-muted">{dirty ? 'Есть несохранённые изменения' : d.id ? 'Всё сохранено' : ''}</span>
        <button type="button" class="ad-btn" onClick={() => setPreview(true)}>Предпросмотр</button>
        {d.status === 'draft'
          ? <>
              <Act done="Черновик сохранён" run={async () => (await save('draft')) && undefined}>Сохранить черновик</Act>
              <Act kind="main" done="Опубликовано" run={async () => {
                const found = validate(d, 'published');
                if (Object.keys(found).length) return (await save('published')) && undefined;
                if (!(await confirmBox({ title: 'Опубликовать?', text: 'Мероприятие появится на сайте, и на него можно будет заказывать билеты.', ok: 'Опубликовать' }))) return false;
                return (await save('published')) && undefined;
              }}>Опубликовать</Act>
            </>
          : <>
              {d.status === 'cancelled' && <Act done="Мероприятие снова опубликовано" run={async () => (await save('published')) && undefined}>Опубликовать снова</Act>}
              <Act kind="main" done="Сохранено" disabled={!dirty} run={async () => (await save()) && undefined}>Сохранить</Act>
            </>}
      </div>

      {preview && <Preview draft={d} onClose={() => setPreview(false)} />}
      {editPlan && d.plan && <PlanModal title="Схема этого мероприятия" plan={d.plan} onDone={(plan) => { set({ plan }); setEditPlan(false); }} onClose={() => setEditPlan(false)} />}
      {duplicate && <Duplicate draft={d} onClose={() => setDuplicate(false)} />}
    </div>
  );
}

function Duplicate({ draft, onClose }: { draft: Draft; onClose: () => void }) {
  const [date, setDate] = useState('');
  const [start, setStart] = useState(draft.start);
  return (
    <Modal title="Копия на другую дату" onClose={onClose}>
      <p class="ad-hint">Скопируются тексты, афиша, билеты, цены и схема. Заказы не копируются. Копия будет черновиком.</p>
      <div class="ad-grid">
        <Field label="Новая дата"><input type="date" value={date} onInput={(e) => setDate(val(e))} /></Field>
        <Field label="Начало"><input type="time" value={start} onInput={(e) => setStart(val(e))} /></Field>
      </div>
      <div class="ad-actions">
        <Act kind="main" done="Копия создана" run={async () => {
          if (!date || !start) throw new Error('Укажите дату и время начала.');
          const copy: Draft = {
            ...draft, id: null, status: 'draft', date, start, zoneId: {}, types: draft.types.map((t) => ({ ...t, ui: uid(), id: null })),
            slugManual: true, slug: `${draft.slug.replace(/-\d{4}-\d\d-\d\d(-[a-z0-9]+)?$/, '').slice(0, 64).replace(/-+$/, '')}-${date}`,
          };
          // The end of sales stays as far from the event as it was.
          if (draft.until_date && draft.date) {
            const days = Math.round((Date.parse(date) - Date.parse(draft.date)) / 86400000);
            copy.until_date = new Date(Date.parse(`${draft.until_date}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
          }
          const save = () => saveEvent(toSave(copy, 'draft'));
          let made: { id: string };
          try { made = await save(); }
          catch (x) {
            if (!/slug_taken/.test(errText(x))) throw new Error(saveError(errText(x), copy).text);
            copy.slug = `${copy.slug}-${uid().slice(0, 3)}`;
            made = await save();
          }
          onClose();
          go(`#/events/${made.id}/edit`);
        }}>Создать копию</Act>
      </div>
    </Modal>
  );
}
