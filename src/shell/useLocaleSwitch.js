'use client';

import { useCallback } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { getDeviceBusyPhase } from '@/functions/firmwareWriteLock';
import { usePathname, useRouter } from '@/i18n/navigation';

// Language names in their own language (never translated): a Polish speaker
// stuck on the English site must be able to find their own entry.
export const LOCALE_LABELS = Object.freeze({ en: 'English', pl: 'Polski', it: 'Italiano', de: 'Deutsch' });

/**
 * Switch the page to another locale, keeping the path and the query string
 * (?f=… deep links).
 *
 * The firmware installer holds the radio's serial port while it reads or
 * writes flash, and this navigation would unmount it mid-operation, which on
 * a write can leave the receiver unable to start. It is the one navigation
 * the installer's own guards cannot see (no anchor for its click guard, no
 * unload for beforeunload), so it asks first. Confirm rather than block: a
 * genuinely hung flash still needs a way out. Same rule as the current UI's
 * SiteHeader (pinned in scripts/test-firmware.mjs).
 *
 * Returns switchTo(locale) → true if it navigated.
 */
export default function useLocaleSwitch() {
  const t = useTranslations('AppShell');
  const locale = useLocale();
  const pathname = usePathname();
  const router = useRouter();

  const switchTo = useCallback(next => {
    if (next === locale) return false;
    const phase = getDeviceBusyPhase();
    if (phase && !window.confirm(t(`deviceBusyConfirm.${phase}`))) return false;
    router.replace(pathname + window.location.search, { locale: next });
    return true;
  }, [locale, pathname, router, t]);

  return { locale, switchTo };
}
