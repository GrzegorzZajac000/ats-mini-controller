'use client';

import { NextIntlClientProvider, useLocale, useMessages } from 'next-intl';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';

// The RTL-SDR message namespaces, one generated file per locale (sdr.js,
// scripts/generate-messages.mjs). They are not in index.js, so not in any
// page's message payload, the Worker or src/i18n/t.js; this module brings
// them in for the SDR UI. One import() per locale file, and this module is
// reached only from the lazy SDR chunks (the workspace, the status strip,
// the content pages' dock), never from code a page loads up front or
// renders on the server.
const loaders = {
  en: () => import('@/i18n/messages/en/sdr'),
  pl: () => import('@/i18n/messages/pl/sdr'),
  de: () => import('@/i18n/messages/de/sdr'),
  it: () => import('@/i18n/messages/it/sdr'),
};

// Loaded locales, kept for the page's life: a language switch remounts the
// layout and every SdrMessages with it, and a locale loaded once renders at
// once. Concurrent mounts (the workspace and the strip) share one request.
// A failed load is not kept: every mount that waited on it shows the error
// (the promise rejects for each), and the next mount asks again.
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
export function resetSdrMessagesCache() {
  loaded.clear();
  pending.clear();
  notify();
}

/**
 * Wraps an SDR root (SdrWorkspace, the SDR strip, SdrDockEntry) in the page's messages
 * plus the SDR namespaces for the active locale. Until those arrive it
 * renders `fallback`; if the load fails (a chunk gone after a deploy), it
 * renders `error`, which must offer the way out (SdrLoadError: an alert
 * and Reload), never a wait that cannot end. A new mount tries again. The
 * nested provider inherits the page provider's time
 * zone, formats, `now` and error handler (use-intl's IntlProvider falls back
 * to the parent context for anything not passed), so only the locale and
 * the merged messages are given here.
 *
 * Every SDR component that reads a Sdr* namespace must render inside one:
 * React portals (dialogs, the Picture-in-Picture output window) keep the
 * provider, because context follows the React tree, not the DOM.
 */
export default function SdrMessages({ children, fallback = null, error = null }) {
  const page = useLocale();
  const locale = Object.hasOwn(loaders, page) ? page : 'en';
  const parent = useMessages();
  const sdr = useSyncExternalStore(subscribe, () => loaded.get(locale) ?? null, () => null);
  // This mount's own attempt failed (state, not the module cache: a fresh
  // mount starts clean and asks again).
  const [failedLocale, setFailedLocale] = useState(null);
  useEffect(() => {
    let live = true;
    load(locale).catch(() => {
      if (live) setFailedLocale(locale);
    });
    return () => {
      live = false;
    };
  }, [locale]);
  const messages = useMemo(() => (sdr ? { ...parent, ...sdr } : null), [parent, sdr]);
  if (!messages) return failedLocale === locale ? error : fallback;
  return (
    <NextIntlClientProvider locale={page} messages={messages}>
      {children}
    </NextIntlClientProvider>
  );
}
