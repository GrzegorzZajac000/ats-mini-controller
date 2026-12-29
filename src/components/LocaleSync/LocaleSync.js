'use client';

import { useEffect } from 'react';
import { useLocale, useMessages } from 'next-intl';
import { setImperativeLocale } from '@/i18n/t';

// Bridges the active locale into the imperative translator (src/i18n/t.js)
// used by services/functions/hooks outside React rendering. Effect (not
// render-time) so the shared server module is never mutated during SSR.
export default function LocaleSync() {
  const locale = useLocale();
  const messages = useMessages();

  useEffect(() => {
    setImperativeLocale(locale, messages);
  }, [locale, messages]);

  return null;
}
