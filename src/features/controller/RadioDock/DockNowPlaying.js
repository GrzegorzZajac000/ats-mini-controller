'use client';

import { useTranslations } from 'next-intl';
import SignalMeter, { rssiToLevel } from '@/ui/SignalMeter/SignalMeter';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import cx from '@/ui/cx';
import { formatFrequency, formatRssi, formatSnr } from '../format';
import S from './RadioDock.module.scss';

const NO_VALUE = '—';

/**
 * The dock's LCD card: frequency, mode, band,
 * bandwidth, step, signal and volume from the status frames, and the EiBi
 * station on that frequency when the schedule has one. Not a live region
 * (the design's rule for live readouts): the values change twice a second.
 * `lastKnown`: the radio is gone and these are the last values it sent.
 */
export default function DockNowPlaying({ status, station, lastKnown = false }) {
  const t = useTranslations('RadioDock');
  const tc = useTranslations('Controller.controls');
  const ts = useTranslations('Controller.status');
  const { value, unit } = formatFrequency(status?.frequencyHz, status?.mode);
  const facts = [
    [tc('mode'), status?.mode, true],
    [tc('band'), status?.bandName, true],
    [t('bandwidth'), status?.bandwidthIdx, false],
    [tc('step'), status?.stepIdx, false],
  ];

  return (
    <section className={cx(S.lcd, lastKnown && S.lcdLast)} aria-label={t('nowPlaying')} data-track-area="dock" data-track="now-playing">
      {(station || lastKnown) && (
        <p className={S.lcdStation}>
          <span className={S.lcdDot} aria-hidden="true" />
          <span className={S.lcdName}>{lastKnown ? t('lastKnown') : station}</span>
          {!lastKnown && <span className={S.lcdSource}>{t('eibiOnAir')}</span>}
        </p>
      )}
      <p className={S.lcdFrequency}>
        <VisuallyHidden>{ts('frequency')} </VisuallyHidden>
        <span className={S.lcdValue}>{value}</span>
        {unit && <span className={S.lcdUnit}> {unit}</span>}
      </p>
      <dl className={S.lcdFacts}>
        {facts.map(([label, fact, bare]) => (
          <div key={label} className={S.lcdFact}>
            <dt className={bare ? S.srOnly : undefined}>{label}</dt>
            <dd>{fact ?? NO_VALUE}</dd>
          </div>
        ))}
      </dl>
      <div className={S.lcdSignal}>
        <SignalMeter level={rssiToLevel(status?.rssi)} className={S.lcdMeter} />
        <dl className={S.lcdFacts}>
          <div className={S.lcdFact}><dt>{ts('rssi')}</dt><dd>{formatRssi(status?.rssi)}</dd></div>
          <div className={S.lcdFact}><dt>{ts('snr')}</dt><dd>{formatSnr(status?.snr)}</dd></div>
          <div className={cx(S.lcdFact, S.lcdVolume)}><dt>{t('volumeShort')}</dt><dd>{status?.volume ?? NO_VALUE}</dd></div>
        </dl>
      </div>
      {!status && !lastKnown && <p className={S.lcdWaiting}>{t('waiting')}</p>}
    </section>
  );
}
