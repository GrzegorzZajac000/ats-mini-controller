'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useDeviceControlContext } from '@/context/DeviceControlContext';

/**
 * Clipboard copy with a transient "copied" marker per key (copy buttons flip
 * their label for two seconds) and a toast when the clipboard refuses (the
 * page is not focused, permissions). The SDR dialogs and the connect card
 * share it — one behaviour for every "Copy …" button in SDR mode.
 */
export function useCopy() {
  const t = useTranslations('SdrConnect');
  const { toast: { showToast } } = useDeviceControlContext();
  const [copiedKey, setCopiedKey] = useState(null);
  const timer = useRef(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const copy = useCallback(async (text, key) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      showToast(t('copyFailed'), 'warning');
      return false;
    }
    setCopiedKey(key);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopiedKey(null), 2000);
    return true;
  }, [showToast, t]);

  return { copiedKey, copy };
}
