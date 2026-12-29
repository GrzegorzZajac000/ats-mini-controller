'use client';

import { NextIntlClientProvider, useLocale, useMessages } from 'next-intl';
import { useEffect, useMemo, useSyncExternalStore } from 'react';

// The help message namespaces (Help*.json), one generated file per locale
// (help.js, scripts/generate-messages.mjs). They hold copy shown only after
// a failure, a cancel or on request, so they are not in index.js: the locale
// layout's provider ships every index.js string in every page's HTML, and
// these would cost every page for the few visits that need them. This module
// brings them in on first use. One import() per locale file, and no other
// import of help.js anywhere in the app (tests/unit/helpMessagesPins.test.js).
//
// Unlike SdrMessages, this module is imported by initial-load components, so
// keep it small: no styles, no other app imports.
const loaders = {
  en: () => import('@/i18n/messages/en/help'),
  pl: () => import('@/i18n/messages/pl/help'),
  de: () => import('@/i18n/messages/de/help'),
  it: () => import('@/i18n/messages/it/help'),
};

// Loaded locales, kept for the page's life: a language switch remounts the
// layout and every HelpMessages with it, and a locale loaded once renders at
// once. Concurrent mounts share one request. A failed load is not kept: the
// mounts that waited on it keep their fallback, and the next mount asks
// again.
const loaded = new Map();
const pending = new Map();
const listeners = new Set();

function notify() {
  for (const listener of [...listeners]) listener();
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function load(locale) {
  if (loaded.has(locale)) return Promise.resolve();
  if (!pending.has(locale)) {
    pending.set(locale, loaders[locale]().then(
      module => {
        pending.delete(locale);
        loaded.set(locale, module.default);
        notify();
      },
      error => {
        pending.delete(locale);
        throw error;
      },
    ));
  }
  return pending.get(locale);
}

/** Unit tests only: forget every loaded locale. */
export function resetHelpMessagesCache() {
  loaded.clear();
  pending.clear();
  notify();
}

/**
 * Renders `children` inside the page's messages plus the Help* namespaces of
 * the active locale. Until those arrive, and after a failed load (a chunk
 * gone after a deploy), it renders `fallback`; a new mount tries again. Mount
 * it only where the help is about to show (after the failure, on the press),
 * never round a whole page, or every visit downloads help.js.
 *
 * The fallback must be honest on its own: a help text that cannot load must
 * never leave the person with nothing, so put the short global sentence (or
 * nothing, when the surrounding UI already says what happened) there, never
 * a spinner that may not end.
 *
 * The nested provider inherits the page provider's time zone, formats, `now`
 * and error handler (use-intl's IntlProvider falls back to the parent
 * context for anything not passed), so only the locale and the merged
 * messages are given here, as in SdrMessages. Portals keep the provider:
 * context follows the React tree, not the DOM.
 */
export default function HelpMessages({ children, fallback = null }) {
  const page = useLocale();
  const locale = Object.hasOwn(loaders, page) ? page : 'en';
  const parent = useMessages();
  const help = useSyncExternalStore(subscribe, () => loaded.get(locale) ?? null, () => null);
  useEffect(() => {
    // A failure keeps the fallback; the module cache forgets it, so the
    // next mount asks again.
    load(locale).catch(() => {});
  }, [locale]);
  const messages = useMemo(() => (help ? { ...parent, ...help } : null), [parent, help]);
  if (!messages) return fallback;
  return (
    <NextIntlClientProvider locale={page} messages={messages}>
      {children}
    </NextIntlClientProvider>
  );
}
