// Texts of the public site. The wording lives in site.json, one block per language.
import { LANGS, type Lang } from '../lib/config';
import site from './site.json';

export { LANGS, type Lang };
export const texts = (lang: Lang) => site[lang];
export const dir = (lang: Lang) => (lang === 'he' ? 'rtl' : 'ltr');
/** For getStaticPaths() of every page under [lang]. */
export const langPaths = () => LANGS.map((lang) => ({ params: { lang }, props: { lang } }));
