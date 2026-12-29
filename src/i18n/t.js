import { createTranslator } from 'next-intl';
// Explicit `/index.js`, not the bare directory: identical resolution under
// Next's bundler, but required for this module to load under plain Node
// (scripts/*.mjs) — Node's ESM resolver does not do directory-index lookup.
import en from './messages/en/index.js';

// Imperative translator for code that runs outside React rendering:
// services, transports, functions and hooks that emit toast/terminal-log
// strings. React components should use useTranslations() instead.
//
// Starts as English; <LocaleSync /> (mounted in the [locale] layout) swaps it
// to the active locale after hydration — before any user-triggered string is
// emitted.
let translator = createTranslator({ locale: 'en', messages: en });

export function setImperativeLocale(locale, messages) {
  translator = createTranslator({ locale, messages });
}

export const t = (key, values, formats) => translator(key, values, formats);
