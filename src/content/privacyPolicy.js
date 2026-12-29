// Per-locale content for /privacy-policy: Polish and English only; every other
// locale renders English, marked with `lang` via contentLang().
import * as en from './en/privacyPolicy.js';
import * as pl from './pl/privacyPolicy.js';
import { contentLocale } from './contentLocale.js';

export function getPrivacyPolicyContent(locale) {
  return contentLocale(locale) === 'pl' ? pl : en;
}
