// Public by design: visitors can only run the functions the database allows them.
export const SUPABASE_URL = 'https://nzcrrizkbvyettkvzxfv.supabase.co';
export const SUPABASE_KEY = 'sb_publishable__4P_EcJhZIqK9HZxAYweZg_e-vlBie8';
export const APP_FN = `${SUPABASE_URL}/functions/v1/app`;

// ETUDE Dance School: only the public list of events with open sign-up.
export const ETUDE_URL = 'https://lilignwfbznhkoxdvcau.supabase.co';
export const ETUDE_KEY = 'sb_publishable_Vef08Ivt3xxB0JMHnjttUQ_p6v507eY';
export const ETUDE_SIGNUP = 'https://etude.ristar.co/signup/?e=';

export const SITE = 'https://2mmedia.co';
export const WHATSAPP = '972547798676';
export const TZ = 'Asia/Jerusalem';
export const LANGS = ['en', 'ru', 'he'] as const;
export type Lang = (typeof LANGS)[number];
/** Cash and cheque only at the entrance; for Bit and transfer we contact the buyer. No cards. */
export const PAY_METHODS = ['cash', 'cheque', 'bit', 'transfer'] as const;
export const AT_DOOR: readonly string[] = ['cash', 'cheque'];
