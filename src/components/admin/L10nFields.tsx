// The same text in three languages, one tab each.
import { tr } from '../../lib/format';
import type { Lang } from '../../lib/config';
import type { ComponentChildren } from 'preact';
import type { L10n } from '../../lib/types';
import { LANG_NAMES, LANG_ORDER, LANG_WORD } from './lib';
import { Field, Tabs, val } from './ui';

export interface L10nSpec { key: string; label: string; value: L10n; rows?: number; error?: string; hint?: string }

const fallback = (l: L10n, lang: Lang) => {
  const shown = tr(l, lang);
  if (!shown) return '';
  const from = (['he', 'en', 'ru'] as const).find((k) => l[k]?.trim() === shown)!;
  return `Пусто: посетители увидят ${LANG_WORD[from]} текст «${shown.length > 60 ? `${shown.slice(0, 60)}…` : shown}».`;
};

/** optional: nothing has to be filled in, so an empty tab is not marked. */
export function L10nFields({ fields, lang, onLang, onChange, optional }: { optional?: boolean; fields: L10nSpec[]; lang: Lang; onLang: (l: Lang) => void; onChange: (key: string, value: L10n) => void }) {
  return (
    <>
      <Tabs value={lang} onPick={onLang} tabs={LANG_ORDER.map((l) => {
        const empty = optional ? 0 : fields.filter((f) => !f.value[l]?.trim()).length;
        return [l, <>{LANG_NAMES[l]}{empty > 0 && <span class="ad-miss">{empty === fields.length ? 'не заполнен' : `пусто: ${empty}`}</span>}</>] as [Lang, ComponentChildren];
      })} />
      {fields.map((f) => {
        const value = f.value[lang] ?? '';
        const set = (e: Event) => onChange(f.key, { ...f.value, [lang]: val(e) });
        const dir = lang === 'he' ? 'rtl' : 'ltr';
        return (
          <Field key={`${f.key}-${lang}`} label={`${f.label}, ${LANG_WORD[lang]}`} error={f.error} hint={value.trim() ? f.hint : fallback(f.value, lang) || f.hint}>
            {f.rows ? <textarea rows={f.rows} dir={dir} lang={lang} value={value} onInput={set} /> : <input dir={dir} lang={lang} value={value} onInput={set} />}
          </Field>
        );
      })}
    </>
  );
}
