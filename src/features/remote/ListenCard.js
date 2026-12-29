'use client';

import { Pause, Play, Volume2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import Slider from '@/ui/Slider/Slider';
import Switch from '@/ui/Switch/Switch';
import S from './ListenCard.module.scss';

/** The id of the visible "reconnecting" message (ListenerView writes it) that explains the disabled Play/Pause. */
export const RECONNECTING_ID = 'remote-reconnecting';

/**
 * Play/pause and the local volume. The volume is
 * element.volume on this device only; where it does not work (iPhone,
 * historically) the slider is replaced by a pointer to the hardware buttons.
 * "Keep screen on" only where Screen Wake Lock exists. The switch shows
 * whether the lock is HELD, not what was last pressed: the session sets keepScreenOn
 * only once the request is granted, so a refused request leaves it off.
 */
export default function ListenCard({ snapshot, session }) {
  const t = useTranslations('RemoteGuest.listen');
  const { playback, keepScreenOn, wakeLockSupported } = snapshot;
  const reconnecting = snapshot.phase === 'reconnecting';
  const percent = Math.round(playback.volume * 100);
  return (
    <Card as="section" aria-label={t('title')} density="compact" bodyClassName={S.body}>
      <div className={S.row}>
        <Button
          variant="primary"
          icon={playback.playing ? Pause : Play}
          data-listen-toggle=""
          aria-disabled={reconnecting || undefined}
          aria-describedby={reconnecting ? RECONNECTING_ID : undefined}
          onClick={() => {
            if (reconnecting) return;
            if (playback.playing) session?.pause();
            else session?.play();
          }}
        >
          {playback.playing ? t('pause') : t('play')}
        </Button>
        {playback.volumeSupported && (
          <div className={S.volume}>
            <Volume2 className={S.icon} aria-hidden="true" />
            <Slider
              className={S.slider}
              label={t('volume')}
              labelHidden
              min={0}
              max={100}
              step={5}
              value={percent}
              valueText={t('volumeValue', { percent })}
              onChange={value => session?.setVolume(value / 100)}
            />
            <span className={S.value} aria-hidden="true">{t('volumeValue', { percent })}</span>
          </div>
        )}
      </div>
      <p className={S.note}>{playback.volumeSupported ? t('volumeNote') : t('hardwareVolume')}</p>
      {wakeLockSupported && (
        <Switch checked={keepScreenOn} onChange={on => session?.setKeepScreenOn(on)} label={t('keepScreenOn')} description={t('keepScreenOnHint')} />
      )}
    </Card>
  );
}
