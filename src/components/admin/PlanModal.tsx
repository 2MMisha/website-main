// The plan editor over the whole screen, working on a copy until "Готово".
import { useEffect, useState } from 'preact/hooks';
import PlanEditor from '../plan/PlanEditor';
import { tr } from '../../lib/format';
import type { Problem } from '../../lib/plan';
import type { Plan } from '../../lib/types';
import { confirmBox } from './ui';

export function problemText(p: Problem, plan: Plan): string {
  const zone = tr(plan.zones.find((z) => z.key === p.zone)?.name, 'ru') || 'без названия';
  return {
    empty: 'В схеме нет ни одного места.',
    zone_empty: `Зона «${zone}» ни на чём не используется.`,
    zone_missing: 'У одного из элементов не выбрана зона.',
    zone_kind: `Зона «${zone}» не подходит элементу: сидячие и стоячие зоны разные.`,
    row_dup: `В зоне «${zone}» два одинаковых места: ряд ${p.row}, место ${p.seat}. Измените номер ряда или номер первого места.`,
    table_dup: `В зоне «${zone}» повторяются номера столов.`,
    overlap: 'Некоторые места наезжают друг на друга.',
    capacity: `В зоне «${zone}» не указана вместимость.`,
  }[p.code];
}

export function PlanModal({ title, plan, onDone, onClose }: { title: string; plan: Plan; onDone: (p: Plan) => void; onClose: () => void }) {
  const [value, set] = useState(plan);
  useEffect(() => {
    document.body.classList.add('ad-noscroll');
    return () => document.body.classList.remove('ad-noscroll');
  }, []);
  const close = async () => {
    if (value !== plan && !(await confirmBox({ title: 'Закрыть без изменений?', text: 'Правки этой схемы пропадут.', ok: 'Закрыть', danger: true }))) return;
    onClose();
  };
  return (
    <div class="ad-full" role="dialog" aria-label={title}>
      <header class="ad-full-head">
        <h2>{title}</h2>
        <button type="button" class="ad-btn" onClick={close}>Отменить</button>
        <button type="button" class="ad-btn ad-btn-main" onClick={() => onDone(value)}>Готово</button>
      </header>
      <PlanEditor value={value} onChange={set} />
    </div>
  );
}
