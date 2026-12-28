import { adminEvents } from '../../lib/api';
import { dateTime, money, tr } from '../../lib/format';
import type { AdminEvent } from '../../lib/types';
import { Loading, useLoad } from './ui';

export const STATUS: Record<AdminEvent['status'], string> = { draft: 'Черновик', published: 'Опубликовано', cancelled: 'Отменено' };
export const isPast = (e: Pick<AdminEvent, 'starts_at' | 'ends_at'>) =>
  !!e.starts_at && Date.parse(e.ends_at ?? e.starts_at) + (e.ends_at ? 0 : 6 * 3600000) < Date.now();

function Row({ e }: { e: AdminEvent }) {
  const href = `#/events/${e.id}${e.status === 'draft' && !e.stats.sold ? '/edit' : ''}`;
  return (
    <li>
      <a class="ad-event" href={href}>
        {e.poster_small ? <img src={e.poster_small} alt="" loading="lazy" /> : <span class="ad-noposter" aria-hidden="true" />}
        <span class="ad-event-name">
          <strong>{tr(e.title, 'ru') || 'Без названия'}</strong>
          <span class="ad-muted">{e.starts_at ? dateTime(e.starts_at, 'ru') : 'Дата не указана'}</span>
        </span>
        <dl class="ad-counts">
          <div><dt>Продано</dt><dd>{e.stats.sold}</dd></div>
          <div><dt>Оплачено</dt><dd>{e.stats.paid}</dd></div>
          <div><dt>Вошли</dt><dd>{e.stats.entered}</dd></div>
          <div><dt>Собрано</dt><dd>{money(e.stats.revenue)}</dd></div>
        </dl>
        <span class={`ad-tag ad-tag-${e.status}`}>{STATUS[e.status]}</span>
      </a>
    </li>
  );
}

export function EventList() {
  const list = useLoad(adminEvents, []);
  if (!list.data) return <Loading state={list} />;
  const at = (e: AdminEvent) => e.starts_at ?? '9999';
  const groups: [string, AdminEvent[]][] = [
    ['Предстоящие', list.data.filter((e) => e.status !== 'draft' && !isPast(e)).sort((a, b) => at(a).localeCompare(at(b)))],
    ['Черновики', list.data.filter((e) => e.status === 'draft')],
    ['Прошедшие', list.data.filter((e) => e.status !== 'draft' && isPast(e)).sort((a, b) => at(b).localeCompare(at(a)))],
  ];
  return (
    <>
      <div class="ad-head">
        <h1>Мероприятия</h1>
        <a class="ad-btn ad-btn-main" href="#/events/new">Новое мероприятие</a>
      </div>
      {!list.data.length && <p class="ad-note">Пока ничего нет. Создайте первое мероприятие: оно сохранится черновиком, и посетители его не увидят, пока вы не опубликуете.</p>}
      {groups.map(([title, items]) => items.length > 0 && (
        <section key={title}>
          <h2>{title} <span class="ad-muted">{items.length}</span></h2>
          <ul class="ad-events">{items.map((e) => <Row key={e.id} e={e} />)}</ul>
        </section>
      ))}
    </>
  );
}
