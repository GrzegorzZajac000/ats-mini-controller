'use client';

// App code (not a port).

import { useTranslations } from 'next-intl';
import { formatFreqGrouped } from '@/functions/sdrFormat';
import { SDR_STATUS } from '@/sdr/status';
import { VFO_MODE_LABELS, dbfsToMeterFill, vfoColourToken } from '@/sdr/tuning';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { useSdr, useSdrLevels } from '../SdrProvider/SdrProvider';
import { useSdrFormat } from '../useSdrFormat';
import S from './FullscreenHeader.module.scss';

/**
 * The read-only tuning header of the full-screen spectrum: in full
 * screen the VFO bar is off screen, so the card says what it is tuned to:
 * the active VFO's letter (its colour plus the letter, never colour alone),
 * its frequency at display-frequency-l, its mode, the squelch in a word
 * (Open / Closed, or why there is none) and the level as a bar without
 * numbers (`aria-hidden`: the VFO bar's S-meter is the meter). Mounted only
 * while the card is full screen, so its 10 Hz level reads cost nothing
 * otherwise. Plain text, no live region: the squelch word changes on a
 * transition, and the page's live regions are not repeated here.
 */
export default function FullscreenHeader() {
  const t = useTranslations('SdrSpectrum');
  const fmt = useSdrFormat();
  const { activeVfo: vfo, status } = useSdr();
  const { levels } = useSdrLevels();
  if (!vfo) return null;
  const level = levels[vfo.id];
  const streaming = status === SDR_STATUS.RUNNING;
  const outside = streaming && level?.outside === true && level?.sweeping !== true;
  let squelch;
  if (!streaming) squelch = t('fullscreen.noStream');
  else if (outside) squelch = t('fullscreen.outside');
  else if (!vfo.squelchEnabled) squelch = t('fullscreen.squelchOff');
  else squelch = (level?.open ?? true) ? t('fullscreen.open') : t('fullscreen.closed');
  const fill = streaming && !outside && level ? dbfsToMeterFill(level.dbfs) : 0;

  return (
    <div className={S.header} data-testid="sdr-fullscreen-header" style={{ ['--vfo-color']: `var(${vfoColourToken(vfo.id)})` }}>
      <span className={S.vfo}>{vfo.id}</span>
      {/* Drawn in digit groups, said in MHz (see SdrStatusBar). */}
      <span className={S.freq} aria-hidden="true">
        {formatFreqGrouped(vfo.freqHz)}
        <span className={S.unit}>{t('fullscreen.unit')}</span>
      </span>
      <VisuallyHidden>{`${fmt.freqMhz(vfo.freqHz)} ${t('fullscreen.unit')}`}</VisuallyHidden>
      <span className={S.mode}>{VFO_MODE_LABELS[vfo.mode] ?? vfo.mode}</span>
      <span className={S.squelch}>
        <span className={S.squelchLabel}>{t('fullscreen.squelch')}</span>
        {' '}
        <span className={S.squelchState}>{squelch}</span>
      </span>
      <span className={S.meter} aria-hidden="true">
        <span className={S.level} data-fullscreen-level="" style={{ width: `${Math.round(fill * 100)}%` }} />
      </span>
    </div>
  );
}
