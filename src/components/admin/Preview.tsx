// How the gallery card and the event page will read, in each language.
import { useState } from 'preact/hooks';
import { dateLong, money, timeRange, tr } from '../../lib/format';
import { LANG_NAMES, LANG_ORDER } from './lib';
import { priceText, times, toSave, type Draft } from './model';
import { Modal, Tabs } from './ui';
import type { Lang } from '../../lib/config';

export function Preview({ draft, onClose }: { draft: Draft; onClose: () => void }) {
  const [lang, setLang] = useState<Lang>('ru');
  const { starts_at, ends_at } = times(draft);
  const title = tr(draft.title, lang) || 'Без названия';
  const when = starts_at ? `${dateLong(starts_at, lang)}, ${timeRange(starts_at, ends_at)}` : 'Дата не указана';
  const where = [tr(draft.place, lang), tr(draft.address, lang)].filter(Boolean).join(', ');
  const types = toSave(draft).types;
  const button = { ru: 'Заказать билет', en: 'Get tickets', he: 'להזמנת כרטיס' }[lang];
  return (
    <Modal title="Предпросмотр" onClose={onClose} wide>
      <p class="ad-hint">Примерный вид. На сайте шрифты и отступы как у остальных страниц.</p>
      <Tabs value={lang} onPick={setLang} tabs={LANG_ORDER.map((l) => [l, LANG_NAMES[l]])} />
      <div class="ad-preview" dir={lang === 'he' ? 'rtl' : 'ltr'} lang={lang}>
        <section>
          <h3>Карточка в галерее</h3>
          <div class="ad-pcard">
            {draft.poster_small ? <img src={draft.poster_small} alt="" /> : <div class="ad-pnone">Без афиши</div>}
            <strong>{title}</strong>
            <p>{tr(draft.summary, lang)}</p>
            <p class="ad-muted">{when}</p>
            <p class="ad-muted">{tr(draft.place, lang)}</p>
            <p class="ad-price">{priceText(draft, lang)}</p>
          </div>
        </section>
        <section class="ad-ppage">
          <h3>Страница мероприятия</h3>
          {draft.poster && <img src={draft.poster} alt="" />}
          <h4>{title}</h4>
          <p>{when}</p>
          {where && <p>{where}</p>}
          <ul>{types.map((t, i) => <li key={i}><span>{tr(t.name, lang)}</span><b>{money(t.price)}</b></li>)}</ul>
          <span class="ad-pbtn">{button}</span>
          <p class="ad-pre">{tr(draft.description, lang)}</p>
        </section>
      </div>
    </Modal>
  );
}
