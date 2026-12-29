'use client';

import { ChevronLeft, ChevronRight, Radio, Search, CircleStop, TriangleAlert } from 'lucide-react';
import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import useSeek from '@/hooks/overlays/useSeek';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import Readout, { ReadoutList } from '@/ui/Readout/Readout';
import Stepper from '@/ui/Stepper/Stepper';
import HeardShareButton from '@/features/controller/HeardShare/HeardShareButton';
import { formatRssi, formatSnr, frequencyText } from '@/features/controller/format';
import S from './SeekDialog.module.scss';

const THRESHOLD_MAX = 127;

/**
 * Seek station: steps through the band
 * until RSSI and SNR both reach their thresholds (useSeek, shared with the
 * current UI). The readouts follow the seek as it steps; the outcome goes to
 * one polite live region. Closing the dialog stops a running seek.
 */
export default function SeekDialog({ open, onClose, connected, showToast, profile }) {
  const t = useTranslations('Controller.overlays.seek');
  const ts = useTranslations('SeekPanel');
  const { deviceStatus } = useDeviceStatusContext();
  const seek = useSeek({ active: open, deviceStatus, showToast, profile });
  const { seeking, status, progress, found, isSSB, defaults } = seek;
  const canSeek = connected && deviceStatus && !isSSB && !seeking;

  const { abortSeek } = seek;
  const close = useCallback(() => {
    if (seeking) abortSeek();
    onClose();
  }, [seeking, abortSeek, onClose]);

  const freq = progress?.frequency ?? deviceStatus?.frequencyHz;
  const rssi = progress?.rssi ?? deviceStatus?.rssi;
  const snr = progress?.snr ?? deviceStatus?.snr;

  const threshold = (name, value, set, fallback) => {
    const current = value === '' ? fallback : Number(value);
    const change = delta => set(String(Math.min(THRESHOLD_MAX, Math.max(0, current + delta))));
    return (
      <div className={S.threshold}>
        <span className={S.thresholdLabel} aria-hidden="true">{t('threshold', { name, value: fallback })}</span>
        <Stepper
          label={t('threshold', { name, value: fallback })}
          value={current}
          disabled={seeking}
          onPrevious={() => change(-1)}
          onNext={() => change(1)}
        />
      </div>
    );
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('title')}
      titleIcon={Search}
      size="md"
      className={S.dialog}
      footer={seeking ? (
        <Button icon={CircleStop} fullWidth onClick={seek.stopSeek}>{t('stop')}</Button>
      ) : (
        <>
          <Button icon={ChevronLeft} className={S.half} disabled={!canSeek} title={ts('buttons.seekDownTitle')} onClick={() => seek.runSeek('prev')}>
            {t('seekDown')}
          </Button>
          <Button variant="primary" iconEnd={ChevronRight} className={S.half} disabled={!canSeek} title={ts('buttons.seekUpTitle')} onClick={() => seek.runSeek('next')}>
            {t('seekUp')}
          </Button>
        </>
      )}
    >
      <p className={S.description}>{ts('description')}</p>
      {!deviceStatus && <p className={S.warning}><TriangleAlert className={S.icon} aria-hidden="true" />{ts('waitingForStatus')}</p>}
      {isSSB && <p className={S.warning}><TriangleAlert className={S.icon} aria-hidden="true" />{ts('ssbWarning')}</p>}

      <ReadoutList className={S.readouts}>
        <Readout label={ts('statusLabels.band')} value={deviceStatus?.bandName ?? '—'} />
        <Readout label={ts('statusLabels.mode')} value={seek.mode ?? '—'} />
        <Readout label={ts('statusLabels.frequency')} value={freq != null ? frequencyText(freq, seek.mode) : '—'} />
        <Readout label={ts('statusLabels.rssi')} value={formatRssi(rssi)} />
        <Readout label={ts('statusLabels.snr')} value={formatSnr(snr)} />
        <Readout label={ts('statusLabels.steps')} value={progress?.steps ?? 0} />
      </ReadoutList>

      <div className={S.thresholds}>
        {threshold(t('rssi'), seek.rssiThreshold, seek.setRssiThreshold, defaults.rssi)}
        {threshold(t('snr'), seek.snrThreshold, seek.setSnrThreshold, defaults.snr)}
      </div>

      {/* Permanently mounted: only outcomes (found, not found, cancelled,
          error) are written here, never the step-by-step progress. */}
      <div className={S.status} role="status">
        {status && <><Radio className={S.statusIcon} aria-hidden="true" /><span>{status}</span></>}
      </div>

      {/* Only while the radio is still on the station the seek found. */}
      {connected && !seeking && found && deviceStatus?.frequencyHz === found.status.frequencyHz && (
        <HeardShareButton key={found.utc} status={deviceStatus} found={found} />
      )}
    </Dialog>
  );
}
