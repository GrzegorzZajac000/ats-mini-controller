'use client';

import { Crosshair } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import Dialog from '@/ui/Dialog/Dialog';
import { useSdrFormat } from '../useSdrFormat';
import S from './RecaptureDialog.module.scss';

/**
 * Activating a VFO outside the capture:
 * the two choices ARE the actions (no footer),
 * plus "always re-centre". Initial focus lands on Cancel: the safe action
 * owns the Enter key in an alertdialog. `leftBehind` always holds at
 * least one VFO — with nobody behind, the caller recentres directly.
 */
export default function RecaptureDialog({ open, onClose, target, leftBehind, captureHz, onRecentre }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrTune');
  const checkboxId = useId();
  const cancelRef = useRef(null);
  const [always, setAlways] = useState(false);

  const close = () => {
    setAlways(false);
    onClose();
  };
  const recentre = () => {
    const skip = always;
    setAlways(false);
    onRecentre(skip);
  };

  const freq = fmt.freqMhz(target.freqHz);
  const nameOf = vfo => `VFO ${vfo.id} (${fmt.freqMhz(vfo.freqHz)} MHz)`;
  const one = leftBehind.length === 1;

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('recapture.title')}
      titleIcon={Crosshair}
      description={t(one ? 'recapture.bodyOne' : 'recapture.bodyMany', {
        id: target.id,
        freq,
        capture: fmt.compactHz(captureHz),
        other: one ? nameOf(leftBehind[0]) : undefined,
        others: one ? undefined : leftBehind.map(nameOf).join(', '),
      })}
      role="alertdialog"
      size="sm"
      initialFocusRef={cancelRef}
    >
      <div className={S.choices}>
        <button type="button" className={S.choice} onClick={recentre}>
          <span className={S.choiceTitle}>{t('recapture.recentre', { freq })}</span>
          <span className={S.choiceDesc}>
            {one
              ? t('recapture.recentreDescOne', { id: target.id, other: leftBehind[0].id })
              : t('recapture.recentreDescMany', { id: target.id, count: leftBehind.length })}
          </span>
        </button>
        <button ref={cancelRef} type="button" className={S.choice} onClick={close}>
          <span className={S.choiceTitle}>{t('recapture.cancel')}</span>
          <span className={S.choiceDesc}>{t('recapture.cancelDesc')}</span>
        </button>
      </div>
      <p className={S.checkbox}>
        <input
          type="checkbox"
          id={checkboxId}
          checked={always}
          onChange={event => setAlways(event.target.checked)}
        />
        <label htmlFor={checkboxId}>{t('recapture.always')}</label>
      </p>
    </Dialog>
  );
}
