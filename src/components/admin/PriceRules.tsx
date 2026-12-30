// Prices that depend on when and where a ticket is sold, and a table of what comes out of them.
import { dateTime, money } from '../../lib/format';
import type { PriceRule } from '../../lib/types';
import { newRule, priceTable, priced, type Draft, type Errors, type PriceDraft } from './model';
import { Field, checked, val } from './ui';

const WHEN: Record<PriceRule['when'], string> = { at: 'С даты и времени', day: 'В день мероприятия, с 00:00', now: 'Сразу и всё время' };
const PLACE: Record<PriceRule['place'], string> = { both: 'Везде: и на сайте, и в кассе', desk: 'Только в кассе, на месте', site: 'Только на сайте' };

export function PriceRules({ d, errors, set }: { d: Draft; errors: Errors; set: (patch: Partial<Draft>) => void }) {
  const tickets = priced(d);
  const table = d.rules.length ? priceTable(d, Date.now()).filter((t) => t.rows.length > 1 || t.rows[0]?.site !== t.rows[0]?.desk) : [];
  const change = (r: PriceDraft, patch: Partial<PriceDraft>) => set({ rules: d.rules.map((x) => (x.ui === r.ui ? { ...x, ...patch } : x)) });
  return (
    <>
      <h3>Другая цена по времени или в кассе</h3>
      <p class="ad-hint">Например, с 25 января дороже, или другая цена для тех, кто покупает на месте без заказа. Кто уже заказал, платит цену своего заказа.</p>
      {d.rules.map((r, i) => {
        const bad = errors[`rule:${r.ui}`];
        return (
          <fieldset class={`ad-type ad-rule${bad ? ' ad-bad' : ''}`} key={r.ui}>
            <legend>Другая цена {i + 1}</legend>
            <div class="ad-grid">
              <Field label="Когда">
                <select value={r.when} onChange={(e) => change(r, { when: val(e) as PriceDraft['when'] })}>
                  {(Object.keys(WHEN) as PriceRule['when'][]).map((k) => <option key={k} value={k}>{WHEN[k]}</option>)}
                </select>
              </Field>
              <Field label="Где">
                <select value={r.place} onChange={(e) => change(r, { place: val(e) as PriceDraft['place'] })}>
                  {(Object.keys(PLACE) as PriceRule['place'][]).map((k) => <option key={k} value={k}>{PLACE[k]}</option>)}
                </select>
              </Field>
              {r.when === 'at' && <Field label="С даты"><input type="date" value={r.date} onInput={(e) => change(r, { date: val(e) })} /></Field>}
              {r.when === 'at' && <Field label="Со времени" hint="Пусто — с 00:00."><input type="time" value={r.time} onInput={(e) => change(r, { time: val(e) })} /></Field>}
            </div>
            <div class="ad-grid ad-grid-3">
              {tickets.map((t) => (
                <Field key={t.key} label={`${t.name}, ₪`} hint={t.price.trim() ? `Обычная цена ${t.price.trim()} ₪` : undefined}>
                  <input inputMode="decimal" placeholder="без изменений" value={r.prices[t.key] ?? ''} onInput={(e) => change(r, { prices: { ...r.prices, [t.key]: val(e) } })} />
                </Field>
              ))}
            </div>
            {bad && <p class="ad-error" role="alert">{bad}</p>}
            <div class="ad-rule-end">
              <label class="ad-check"><input type="checkbox" checked={r.show} onChange={(e) => change(r, { show: checked(e) })} /> Показывать на странице мероприятия</label>
              <button type="button" class="ad-btn ad-btn-quiet" onClick={() => set({ rules: d.rules.filter((x) => x.ui !== r.ui) })}>Убрать</button>
            </div>
          </fieldset>
        );
      })}
      <div class="ad-actions"><button type="button" class="ad-btn" onClick={() => set({ rules: [...d.rules, newRule()] })}>Добавить другую цену</button></div>
      {table.length > 0 && (
        <>
          <h3>Что получится</h3>
          <table class="ad-table ad-stack ad-outcome">
            <thead><tr><th>Билет</th><th>Когда</th><th class="ad-r">На сайте</th><th class="ad-r">В кассе</th></tr></thead>
            <tbody>
              {table.flatMap((t, n) => t.rows.map((row, i) => (
                <tr key={`${n}-${row.at}`}>
                  <td data-label="Билет" class="ad-strong">{i ? <span class="ad-same">{t.name}</span> : t.name}</td>
                  <td data-label="Когда">{row.at ? `с ${dateTime(row.at, 'ru')}` : 'сейчас'}</td>
                  <td data-label="На сайте" class="ad-r">{money(row.site)}</td>
                  <td data-label="В кассе" class="ad-r">{money(row.desk)}</td>
                </tr>
              )))}
            </tbody>
          </table>
          <p class="ad-hint">Если подходят несколько цен, действует та, что началась последней. Промокоды действуют на любую цену, распродажи — на все, кроме цены «Только в кассе».</p>
        </>
      )}
    </>
  );
}
