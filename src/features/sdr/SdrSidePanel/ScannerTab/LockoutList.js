'use client';

// App code (not a port).

import { LockOpen } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { formatFreqGrouped } from '@/functions/sdrFormat';
import Button from '@/ui/Button/Button';
import Disclosure from '@/ui/Disclosure/Disclosure';
import IconButton from '@/ui/IconButton/IconButton';
import { useSdr } from '../../SdrProvider/SdrProvider';
import { useSdrFormat } from '../../useSdrFormat';
import S from './ScannerTab.module.scss';

/**
 * The frequencies locked out of every scan (stored in the stick's profile):
 * a closed disclosure "Locked out · N frequencies", Unlock on each
 * row and Unlock all. An unlocked row goes away under the focused button:
 * focus moves to the row now in its place (else the one before, else Unlock
 * all). When the last one goes (Unlock all, or Unlock on the only row) the
 * section goes with it, and `onEmptied` says where focus goes then.
 */
export default function LockoutList({ onEmptied }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrScanner');
  const { service, settings } = useSdr();
  const lockouts = settings.scanner.lockouts;
  const listRef = useRef(null);
  // The row index whose Unlock was pressed: once the row is gone, focus goes
  // to the row now there (a ref, read after the commit that removed it).
  const focusIndex = useRef(null);

  useLayoutEffect(() => {
    const index = focusIndex.current;
    if (index === null) return;
    focusIndex.current = null;
    const buttons = [...(listRef.current?.querySelectorAll('[data-unlock]') ?? [])];
    const target = buttons[Math.min(index, buttons.length - 1)] ?? listRef.current?.querySelector('[data-unlock-all]');
    // The last row went, and the section with it: the caller's target.
    if (target) target.focus();
    else onEmptied?.();
  }, [lockouts, onEmptied]);

  if (lockouts.length === 0) return null;
  const sorted = [...lockouts].sort((a, b) => Number(a) - Number(b));
  return (
    <Disclosure label={t('lockouts.title', { count: lockouts.length })} className={S.lockouts}>
      <div ref={listRef} className={S.lockoutBody}>
        <ul className={S.lockoutList}>
          {sorted.map((key, i) => {
            const freq = formatFreqGrouped(Number(key));
            return (
              <li key={key} className={S.lockout}>
                <span className={S.mono}>{freq}</span>
                <IconButton
                  icon={LockOpen}
                  size="sm"
                  label={t('lockouts.unlock', { freq: `${fmt.freqMhzExact(Number(key))} MHz` })}
                  data-unlock=""
                  onClick={() => {
                    focusIndex.current = i;
                    if (!service?.unlockScanChannel(key)) focusIndex.current = null;
                  }}
                />
              </li>
            );
          })}
        </ul>
        <Button
          size="sm"
          variant="ghost"
          data-unlock-all=""
          onClick={() => {
            if (service?.clearScanLockouts()) onEmptied?.();
          }}
        >
          {t('lockouts.clear')}
        </Button>
      </div>
    </Disclosure>
  );
}
