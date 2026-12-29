'use client';

import { useTranslations } from 'next-intl';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import useMediaQuery, { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import Button from '@/ui/Button/Button';
import S from './PhoneTuningStatus.module.scss';

/**
 * Phones only: the Tune sheet closes the moment a tune starts (MobileSheet),
 * and its progress line and Cancel go with it. While a tune runs (a band
 * switch and a step cascade can take seconds on older firmware), the Radio
 * view shows them here. The live region is in the DOM before any text, so
 * each step is announced (SC 4.1.3); Cancel sits outside it.
 */
export default function PhoneTuningStatus() {
  const t = useTranslations('Controller.tune');
  const phone = useMediaQuery(MOBILE_QUERY);
  const { tuningInProgress, tuningStatus, cancelTuning } = useDeviceControlContext().tuning;
  if (!phone) return null;
  return (
    <div className={tuningInProgress ? S.bar : S.idle}>
      <p className={S.text} role="status">{tuningInProgress ? tuningStatus : ''}</p>
      {tuningInProgress && <Button size="sm" onClick={cancelTuning}>{t('cancel')}</Button>}
    </div>
  );
}
