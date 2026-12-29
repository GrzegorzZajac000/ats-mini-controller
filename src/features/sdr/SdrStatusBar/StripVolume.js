'use client';

// App code (not a port).

import { Volume2, VolumeX } from 'lucide-react';
import { useTranslations } from 'next-intl';
import IconButton from '@/ui/IconButton/IconButton';
import { rememberAudible, toggleMasterMute } from '../masterVolumeMemory';
import { useSdr } from '../SdrProvider/SdrProvider';
import S from './SdrStatusBar.module.scss';

// The level a mute gives back lives in masterVolumeMemory.js, shared with
// the content pages' dock: one master mute.

/**
 * The strip's master volume (the volume must be
 * reachable at all times, not only in the rail or the phone's Radio view):
 * a mute toggle and a compact range on `settings.volume`, on desktop and
 * tablet; phones keep their volume row. Mute sets the volume to 0 and an
 * unmute gives back the level it had (aria-pressed says the state; the name
 * stays the same). The range is a native one: arrow, Page and Home/End keys,
 * and a press on the track sets a value with no drag (WCAG 2.5.7). Not a
 * live region: the value is in aria-valuetext only.
 */
export default function StripVolume() {
  const t = useTranslations('SdrStatus');
  const { settings, service } = useSdr();
  const volume = settings.volume;
  const muted = volume === 0;
  return (
    <div className={S.volume} data-sdr-strip-volume="">
      <IconButton
        icon={muted ? VolumeX : Volume2}
        label={t('volume.mute')}
        size="sm"
        pressed={muted}
        className={S.volumeMute}
        onClick={() => toggleMasterMute(service, volume)}
      />
      <input
        type="range"
        className={S.volumeRange}
        aria-label={t('volume.label')}
        min={0}
        max={100}
        step={1}
        value={volume}
        aria-valuetext={t('volume.value', { v: volume })}
        style={{ '--fill': `${volume}%` }}
        onChange={event => {
          const next = Number(event.target.value);
          // A slide down to 0 is a mute too: the unmute gives back the last
          // audible level, not the one before the slide.
          rememberAudible(next);
          service.setVolume(next);
        }}
      />
    </div>
  );
}
