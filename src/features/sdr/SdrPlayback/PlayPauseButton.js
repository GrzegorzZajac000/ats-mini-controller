'use client';

// App code (not a port). The file session's Play/Pause, in
// its own module because the SDR dock carries it too (one button in the
// panel and the phone sheet) and must not bring the transport bar's
// slider and speed menu into its chunk. One button: its name swaps on the
// press ("Play" ↔ "Pause"), a change the user caused, and focus stays on
// it. Play after the end starts again from 0 (the service's rule).

import { Pause, Play } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { getService } from '@/sdr/sdrStore';
import IconButton from '@/ui/IconButton/IconButton';
import { guardPlayback } from './playbackToast';

/** `run(action, service => call)`: a façade call with its refusal toasted once; stable across renders. */
export function usePlaybackActions() {
  const t = useTranslations('SdrPlayback');
  const { toast: { showToast } } = useDeviceControlContext();
  return useCallback((action, call) => {
    const service = getService();
    if (!service) return Promise.resolve({ ok: false, reason: 'notFile' });
    return guardPlayback(showToast, t, action, () => call(service));
  }, [showToast, t]);
}

export default function PlayPauseButton({ state, className, size = 'md' }) {
  const t = useTranslations('SdrPlayback');
  const run = usePlaybackActions();
  const playing = state.playing;
  return (
    <IconButton
      icon={playing ? Pause : Play}
      label={t(playing ? 'pause' : 'play')}
      variant="secondary"
      size={size}
      className={className}
      data-sdr-playback-toggle=""
      onClick={() => run('play', service => service.togglePlayback())}
    />
  );
}
