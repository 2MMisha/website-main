import { useState } from 'preact/hooks';
import PlanEditor from '../plan/PlanEditor';
import { tr } from '../../lib/format';
import { checkPlan, emptyPlan, standingCapacity, templatePlan, zoneSeatCount, type TemplateKind } from '../../lib/plan';
import type { L10n, Plan } from '../../lib/types';
import type { Lang } from '../../lib/config';
import { loadHalls, type Hall, type Layout } from './EventEditor';
import { L10nFields } from './L10nFields';
import { run, table } from './lib';
import { problemText } from './PlanModal';
import { Act, Field, Loading, checked, clearDirty, confirmBox, go, useGuard, useLoad, val } from './ui';

const TEMPLATES: Record<TemplateKind | 'empty', string> = {
  theatre: 'Театр: ряды', banquet: 'Банкет: столы', standing: 'Танцпол: только вход', mixed: 'Смешанный: фан-зона, ряды, столы', empty: 'Пустая схема',
};
const places = (p: Plan) => p.zones.reduce((n, z) => n + (z.kind === 'seats' ? zoneSeatCount(p, z.key) : standingCapacity(p, z.key)), 0);
// An empty or half-filled jsonb default is not a plan yet.
const asPlan = (p: Plan) => (p?.items ? p : emptyPlan());

export function Halls({ hallId, layoutId }: { hallId?: string; layoutId?: string }) {
  const data = useLoad(loadHalls, [hallId, layoutId]);
  if (!data.data) return <Loading state={data} />;
  const { halls, layouts } = data.data;
  if (!hallId) return <HallList halls={halls} layouts={layouts} />;
  if (hallId === 'new') return <HallForm key="new" />;
  const hall = halls.find((h) => h.id === hallId);
  if (!hall) return <p class="ad-note">Такого зала нет. <a class="ad-link" href="#/halls">К списку залов</a></p>;
  const mine = layouts.filter((l) => l.hall_id === hall.id);
  if (layoutId) {
    const layout = mine.find((l) => l.id === layoutId);
    return layout ? <LayoutEditor key={layout.id} hall={hall} layout={layout} />
      : <p class="ad-note">Такой схемы нет. <a class="ad-link" href={`#/halls/${hall.id}`}>К залу</a></p>;
  }
  return (
    <>
      <HallForm key={hall.id} hall={hall} />
      <Layouts hall={hall} layouts={mine} reload={data.reload} />
    </>
  );
}

function HallList({ halls, layouts }: { halls: Hall[]; layouts: Layout[] }) {
  return (
    <>
      <div class="ad-head"><h1>Залы</h1><a class="ad-btn ad-btn-main" href="#/halls/new">Новый зал</a></div>
      {!halls.length && <p class="ad-note">Залов пока нет. Зал нужен, только если продаёте места по схеме.</p>}
      <ul class="ad-rows">
        {halls.map((h) => (
          <li key={h.id} class={h.archived ? 'ad-off' : ''}>
            <a class="ad-rows-main" href={`#/halls/${h.id}`}>
              <strong>{h.name}</strong>
              <span class="ad-muted">{[tr(h.address, 'ru'), `схем: ${layouts.filter((l) => l.hall_id === h.id).length}`, h.archived ? 'в архиве' : ''].filter(Boolean).join(', ')}</span>
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}

function HallForm({ hall }: { hall?: Hall }) {
  const start = { name: hall?.name ?? '', place: (hall?.place ?? {}) as L10n, address: (hall?.address ?? {}) as L10n, map_url: hall?.map_url ?? '', archived: hall?.archived ?? false };
  const [h, set] = useState(start);
  const [saved, setSaved] = useState(() => JSON.stringify(start));
  const [lang, setLang] = useState<Lang>('ru');
  const [error, setError] = useState<{ name?: string; map?: string }>({});
  const dirty = JSON.stringify(h) !== saved;
  useGuard(dirty);
  const save = async () => {
    const e = {
      name: h.name.trim() ? undefined : 'Введите название зала.',
      map: h.map_url.trim() && !/^https?:\/\//i.test(h.map_url.trim()) ? 'Ссылка должна начинаться с https://' : undefined,
    };
    setError(e);
    if (e.name || e.map) return false;
    const row = { ...h, name: h.name.trim(), map_url: h.map_url.trim() };
    if (hall) {
      await run(table('halls').update(row).eq('id', hall.id));
      setSaved(JSON.stringify(h));
    } else {
      const { data, error } = await table('halls').insert(row).select('id').single();
      if (error) throw new Error(error.message);
      clearDirty();
      go(`#/halls/${data.id}`);
    }
  };
  return (
    <>
      <div class="ad-head">
        <div><p class="ad-crumbs"><a href="#/halls">Залы</a></p><h1>{hall ? hall.name : 'Новый зал'}</h1></div>
      </div>
      <section class="ad-card">
        <Field label="Название зала для себя" error={error.name}><input value={h.name} onInput={(e) => set({ ...h, name: val(e) })} /></Field>
        <L10nFields lang={lang} onLang={setLang} onChange={(k, v) => set({ ...h, [k]: v })} fields={[
          { key: 'place', label: 'Название места для посетителей', value: h.place },
          { key: 'address', label: 'Адрес', value: h.address },
        ]} />
        <Field label="Ссылка на карту" error={error.map}><input type="url" value={h.map_url} onInput={(e) => set({ ...h, map_url: val(e) })} /></Field>
        {hall && <label class="ad-check"><input type="checkbox" checked={h.archived} onChange={(e) => set({ ...h, archived: checked(e) })} /> В архиве: не предлагать для новых мероприятий</label>}
        <div class="ad-actions">
          <Act kind="main" run={save} done="Зал сохранён" disabled={!!hall && !dirty}>{hall ? 'Сохранить зал' : 'Создать зал'}</Act>
          {hall && <Act kind="danger" done="Зал удалён" run={async () => {
            if (!(await confirmBox({ title: 'Удалить зал?', text: `«${hall.name}» и все его схемы пропадут. Мероприятия не пострадают: у них свои копии схем.`, ok: 'Удалить', danger: true }))) return false;
            await run(table('halls').delete().eq('id', hall.id));
            clearDirty();
            go('#/halls');
          }}>Удалить зал</Act>}
        </div>
      </section>
    </>
  );
}

async function addLayout(hall_id: string, name: string, plan: Plan) {
  const { data, error } = await table('hall_layouts').insert({ hall_id, name, plan }).select('id').single();
  if (error) throw new Error(error.message);
  return data.id as string;
}

function Layouts({ hall, layouts, reload }: { hall: Hall; layouts: Layout[]; reload: () => Promise<void> }) {
  const [kind, setKind] = useState<TemplateKind | 'empty'>('theatre');
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  return (
    <section class="ad-card">
      <h2>Схемы зала</h2>
      {!layouts.length && <p class="ad-hint">У одного зала может быть несколько схем: концерт, банкет, только вход.</p>}
      <ul class="ad-rows">
        {layouts.map((l) => (
          <li key={l.id}>
            {renaming?.id === l.id ? (
              <form class="ad-rows-main ad-rename" onSubmit={(e) => e.preventDefault()}>
                <input aria-label="Новое название схемы" value={renaming.name} onInput={(e) => setRenaming({ id: l.id, name: val(e) })} autoFocus />
                <Act kind="main" done="Переименовано" run={async () => {
                  if (!renaming.name.trim()) throw new Error('Введите название.');
                  await run(table('hall_layouts').update({ name: renaming.name.trim() }).eq('id', l.id));
                  setRenaming(null);
                  await reload();
                }}>Сохранить</Act>
                <button type="button" class="ad-btn" onClick={() => setRenaming(null)}>Отмена</button>
              </form>
            ) : (
              <a class="ad-rows-main" href={`#/halls/${hall.id}/${l.id}`}><strong>{l.name}</strong><span class="ad-muted">мест: {places(asPlan(l.plan))}</span></a>
            )}
            <div class="ad-actions">
              <a class="ad-btn" href={`#/halls/${hall.id}/${l.id}`}>Открыть</a>
              <button type="button" class="ad-btn" onClick={() => setRenaming({ id: l.id, name: l.name })}>Переименовать</button>
              <Act done="Копия схемы создана" run={async () => { await addLayout(hall.id, `${l.name.slice(0, 110)} (копия)`, l.plan); await reload(); }}>Дублировать</Act>
              <Act kind="danger" done="Схема удалена" run={async () => {
                if (!(await confirmBox({ title: 'Удалить схему?', text: `«${l.name}» пропадёт. Мероприятия не пострадают: у них свои копии.`, ok: 'Удалить', danger: true }))) return false;
                await run(table('hall_layouts').delete().eq('id', l.id));
                await reload();
              }}>Удалить</Act>
            </div>
          </li>
        ))}
      </ul>
      <h3>Новая схема</h3>
      <form class="ad-grid ad-grid-3" onSubmit={(e) => e.preventDefault()}>
        <Field label="Заготовка">
          <select value={kind} onChange={(e) => setKind(val(e) as TemplateKind)}>
            {Object.entries(TEMPLATES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
        <Field label="Название"><input value={name} placeholder={TEMPLATES[kind].split(':')[0]} onInput={(e) => setName(val(e))} /></Field>
        <div class="ad-actions ad-end">
          <Act kind="main" run={async () => {
            const id = await addLayout(hall.id, name.trim() || TEMPLATES[kind].split(':')[0], kind === 'empty' ? emptyPlan() : templatePlan(kind));
            go(`#/halls/${hall.id}/${id}`);
          }}>Создать схему</Act>
        </div>
      </form>
    </section>
  );
}

function LayoutEditor({ hall, layout }: { hall: Hall; layout: Layout }) {
  const [start] = useState(() => asPlan(layout.plan));
  const [plan, setPlan] = useState(start);
  const [saved, setSaved] = useState(start);
  const dirty = plan !== saved;
  useGuard(dirty);
  const problems = checkPlan(plan);
  return (
    <>
      <div class="ad-head ad-head-tight">
        <div>
          <p class="ad-crumbs"><a href="#/halls">Залы</a> / <a href={`#/halls/${hall.id}`}>{hall.name}</a></p>
          <h1>{layout.name}</h1>
        </div>
        <div class="ad-actions">
          <span class="ad-muted">мест: {places(plan)}{dirty ? ', не сохранено' : ''}</span>
          <Act kind="main" disabled={!dirty} done="Схема сохранена" run={async () => {
            await run(table('hall_layouts').update({ plan, updated_at: new Date().toISOString() }).eq('id', layout.id));
            setSaved(plan);
          }}>Сохранить схему</Act>
        </div>
      </div>
      {problems.some((p) => p.code === 'empty') && <p class="ad-hint">{problemText({ code: 'empty' }, plan)} Добавьте ряды, столы или стоячую зону.</p>}
      <PlanEditor value={plan} onChange={setPlan} />
    </>
  );
}
