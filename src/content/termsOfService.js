// Per-locale content for /terms-of-service: Polish and English only; every other
// locale renders English, marked with `lang` via contentLang().
import * as en from './en/termsOfService.js';
import * as pl from './pl/termsOfService.js';
import { contentLocale } from './contentLocale.js';

export function getTermsOfServiceContent(locale) {
  return contentLocale(locale) === 'pl' ? pl : en;
}
