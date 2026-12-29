'use client';

import { X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import config from '@/const/config';
import { formatFrequencyForMode } from '@/const/bands';
import useAntennaHint from '@/hooks/useAntennaHint';
import { Link } from '@/i18n/navigation';
import Badge from '@/ui/Badge/Badge';
import IconButton from '@/ui/IconButton/IconButton';
import Readout, { ReadoutList } from '@/ui/Readout/Readout';
import S from './RadioDisplayCard.module.scss';

const NO_VALUE = '—';

/**
 * The status frame as a grid of readouts (FREQ BAND MODE STEP / BW AGC RSSI SNR / VOL CAL BAT FW), with the current
 * UI's DeviceStatusPanel rules and strings: per-field guards (a sparse frame
 * is a present object with fields missing, and a real 0 must show), BFO
 * only in SSB, a tile a firmware never reports is hidden rather than dashed
 * (battery on Berndt), the firmware-specific extras (Monster brightness,
 * the boot banner, the output flag, RDS RadioText), the sparse-stream note
 * and the dismissible antenna hint in its own polite region.
 * A <dl>, never a live region: the values change twice a second.
 */
export default function DeviceReadouts({ deviceStatus, sparseStatus }) {
  const t = useTranslations('DeviceStatusPanel');
  const antennaHint = useAntennaHint(deviceStatus);
  const s = deviceStatus;
  const isSSB = config.device.ssbModes.includes(s?.mode);
  const signalLabel = s?.rssi != null ? (() => {
    for (const threshold of config.signal.thresholds) {
      if (s.rssi < threshold.max) return t(`signal.${threshold.labelKey}`);
    }
    return t(`signal.${config.signal.defaultLabelKey}`);
  })() : null;

  const rows = [
    ['freq', s?.frequencyHz != null ? formatFrequencyForMode(s.frequencyHz, s.mode) : NO_VALUE],
    ['band', s?.bandName ?? NO_VALUE],
    ['mode', s?.mode ?? NO_VALUE],
    ['step', s?.stepIdx ?? NO_VALUE],
    ['bw', s?.bandwidthIdx ?? NO_VALUE],
    ['agc', s?.agcIdx ?? NO_VALUE],
    ['rssi', s?.rssi != null ? <>{t('rssiValue', { value: s.rssi })}{signalLabel && <> <Badge className={S.signalBadge}>{signalLabel}</Badge></>}</> : NO_VALUE],
    ['snr', s?.snr != null ? t('snrValue', { value: s.snr }) : NO_VALUE],
    ['vol', s?.volume != null ? t('volValue', { volume: s.volume, max: config.device.volumeMax }) : NO_VALUE],
    ['cal', s?.bandCal ?? NO_VALUE],
    ...(isSSB ? [['bfo', s?.bfo != null ? t('bfoValue', { value: s.bfo }) : NO_VALUE]] : []),
    ...((!s || s.voltage != null) ? [['bat', s ? t('batValue', { value: s.voltage }) : NO_VALUE]] : []),
    ['fw', s?.version != null ? t('fwValue', { value: (s.version / 100).toFixed(2) }) : NO_VALUE],
    ...(s?.brightness != null ? [['brightness', t('brightnessValue', { value: s.brightness })]] : []),
    ...(s?.build != null ? [['build', s.build]] : []),
    ...(s?.outputEnabled != null ? [['output', s.outputEnabled ? t('outputOn') : t('outputOff')]] : []),
  ];

  return (
    <div className={S.readoutsWrap}>
      <ReadoutList className={S.readouts} data-track="readouts">
        {rows.map(([key, value]) => (
          <Readout key={key} label={<abbr title={t.has(`${key}Title`) ? t(`${key}Title`) : undefined} className={S.abbr}>{t(key)}</abbr>} value={value} />
        ))}
        {s?.radioText != null && (
          <Readout className={S.wide} label={<abbr title={t('radioTextTitle')} className={S.abbr}>{t('radioText')}</abbr>} value={s.radioText} />
        )}
      </ReadoutList>
      {sparseStatus && <p className={S.note}>{t('sparseStatusNote')}</p>}
      {/* Permanent live region (collapses when empty) so the hint is
          announced when it appears (SC 4.1.3). */}
      <div className={S.hintRegion} role="status">
        {antennaHint.visible ? (
          <p className={S.hint}>
            <span>
              {t('antennaHint')}{' '}
              <Link href="/gear/antennas" className={S.hintLink}>{t('antennaHintLink')}</Link>
            </span>
            <IconButton icon={X} size="sm" label={t('antennaHintDismiss')} onClick={antennaHint.dismiss} />
          </p>
        ) : null}
      </div>
    </div>
  );
}
