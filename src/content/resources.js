// Content is per-locale. The bare exports stay pinned to English; pages
// resolve their locale's module via getResourceContent().
import * as en from './en/resources.js';
import * as pl from './pl/resources.js';
import { contentLocale } from './contentLocale.js';

export * from './en/resources.js';

export function getResourceContent(locale) {
  return contentLocale(locale) === 'pl' ? pl : en;
}
