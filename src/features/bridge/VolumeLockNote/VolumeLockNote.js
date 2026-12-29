'use client';

import { Lock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import cx from '@/ui/cx';
import S from './VolumeLockNote.module.scss';

/**
 * Why a volume control is unavailable while the radio is shared. Every
 * locked control points at it with aria-describedby (aria-disabled with the description). `variant`: 'note'
 * (the long text, under a slider) or 'short'; `hidden` keeps it for assistive
 * technology only (the dock's narrow rail).
 */
export default function VolumeLockNote({ id, variant = 'note', hidden = false, className }) {
  const t = useTranslations('Bridge.lock');
  return (
    <p id={id} className={cx(hidden ? S.hidden : S.note, className)}>
      {!hidden && <Lock className={S.icon} aria-hidden="true" />}
      {t(variant === 'short' ? 'short' : 'note')}
    </p>
  );
}
