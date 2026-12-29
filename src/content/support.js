// Per-locale content for /support: Polish and English only; every other
// locale renders English, marked with `lang` via contentLang().
import * as en from './en/support.js';
import * as pl from './pl/support.js';
import { contentLocale } from './contentLocale.js';

export function getSupportContent(locale) {
  return contentLocale(locale) === 'pl' ? pl : en;
}
