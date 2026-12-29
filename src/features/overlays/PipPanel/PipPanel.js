'use client';

import { ChevronLeft, ChevronRight, Minus, Plus, Volume2, VolumeX } from 'lucide-react';
import { useId } from 'react';
import { useTranslations } from 'next-intl';
import config from '@/const/config';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import Badge from '@/ui/Badge/Badge';
import IconButton from '@/ui/IconButton/IconButton';
import { formatFrequency } from '@/features/controller/format';
import useQuickControls from '../useQuickControls';
import VolumeLockNote from '@/features/bridge/VolumeLockNote/VolumeLockNote';
import { lockAttrs } from '@/features/bridge/VolumeLockNote/lockAttrs';
import S from './PipPanel.module.scss';

/**
 * The mini window: frequency,
 * band and mode, and pairs of buttons for tune, band, mode, step and volume.
 * Rendered through a portal into the Document Picture-in-Picture window; it
 * runs in the opener's JavaScript, so the command flow is the app's own, and
 * useDocumentPip copies the stylesheets and the appearance across.
 */
export default function PipPanel({ connected }) {
  const t = useTranslations('PipControls');
  const tv = useTranslations('Controller.overlays.cockpit');
  const { deviceStatus: status, capabilities, device: profile } = useDeviceStatusContext();
  const q = useQuickControls({ deviceStatus: status, capabilities, profile, connected });
  const freq = formatFrequency(status?.frequencyHz, status?.mode);
  const disabled = q.disabled;
  const max = config.device.volumeMax;
  const lockId = useId();
  const lock = lockAttrs(q.volumeLocked, lockId);

  const pair = (label, prev, next, prevLabel, nextLabel, { minus = false, off = false } = {}) => (
    <div className={S.group} role="group" aria-label={label}>
      <span className={S.overline} aria-hidden="true">{label}</span>
      <div className={S.buttons}>
        <IconButton icon={minus ? Minus : ChevronLeft} variant="secondary" label={prevLabel} data-repeatable="" disabled={disabled || off} className={S.button} onClick={() => q.emit(prev)} />
        <IconButton icon={minus ? Plus : ChevronRight} variant="secondary" label={nextLabel} data-repeatable="" disabled={disabled || off} className={S.button} onClick={() => q.emit(next)} />
      </div>
    </div>
  );

  return (
    <div className={S.pip}>
      <div className={S.status}>
        <span className={connected ? S.dotOn : S.dotOff} role="img" aria-label={connected ? t('connected') : t('disconnected')} />
        <span className={S.freq}>{freq.value}</span>
        <span className={S.unit}>{freq.unit}</span>
        {status?.bandName && <Badge tone="accent">{status.bandName}</Badge>}
        {status?.mode && <Badge>{status.mode}</Badge>}
      </div>
      {!(q.hasTune || q.hasBand || q.hasMode || q.hasStep || q.hasVolume) && <p className={S.note}>{t('unverifiedControls')}</p>}
      <div className={S.grid}>
        {q.hasTune && pair(t('tune'), 'left', 'right', t('tuneDown'), t('tuneUp'))}
        {q.hasBand && pair(t('band'), 'previousBand', 'nextBand', t('bandDown'), t('bandUp'))}
        {q.hasMode && pair(t('mode'), 'previousMode', 'nextMode', t('modePrev'), t('modeNext'), { off: q.isVhf })}
        {q.hasStep && pair(t('step'), 'previousStep', 'nextStep', t('stepDown'), t('stepUp'), { minus: true })}
      </div>
      {q.hasVolume && (
        <div className={S.group} role="group" aria-label={t('volumeGroup')}>
          <span className={S.overline} aria-hidden="true">{t('volumeGroup')}</span>
          <div className={S.buttons}>
            <IconButton icon={Minus} variant="secondary" label={t('volumeDown')} data-repeatable="" disabled={disabled} className={S.volumeStep} {...lock} onClick={q.volumeLocked ? undefined : () => q.emit('volumeDown')} />
            {q.hasMute ? (
              <button
                type="button"
                className={S.mute}
                aria-pressed={q.muted}
                aria-label={tv(q.muted ? 'unmuteLabel' : 'muteLabel', { value: q.volume ?? 0, max })}
                disabled={q.muteDisabled || undefined}
                {...lock}
                onClick={q.toggleMute}
              >
                {q.muted ? <VolumeX className={S.icon} aria-hidden="true" /> : <Volume2 className={S.icon} aria-hidden="true" />}
                <span aria-hidden="true">{tv('volumeValue', { value: q.volume ?? '—', max })}</span>
              </button>
            ) : (
              <span className={S.mute}>{tv('volumeValue', { value: q.volume ?? '—', max })}</span>
            )}
            <IconButton icon={Plus} variant="secondary" label={t('volumeUp')} data-repeatable="" disabled={disabled} className={S.volumeStep} {...lock} onClick={q.volumeLocked ? undefined : () => q.emit('volumeUp')} />
          </div>
          {q.volumeLocked && <VolumeLockNote id={lockId} variant="short" />}
        </div>
      )}
    </div>
  );
}
