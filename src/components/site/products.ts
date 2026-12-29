// The product links of the menu and the footer. The footer leaves out the last one.
import { texts, type Lang } from '../../i18n';

export const products = (lang: Lang) => [
  { href: `/${lang}/products/rising-star-manager.html`, name: 'Rising Star Manager' },
  { href: `/${lang}/products/2m-photo.html`, name: '2M Photo' },
  { href: `/${lang}/products/coming-soon.html`, name: texts(lang).comingSoon },
];
