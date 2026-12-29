'use client';

import { useCallback, useState } from 'react';
import eventBus from '@/class/EventBus';
import useVolumeLock from '@/hooks/controls/useVolumeLock';

/**
 * The few controls the cockpit and the mini window offer, gated the way the
 * main controls are: a pair of commands the firmware has no characters for
 * is hidden (`has`), not disabled. Commands go out with screenshot:false (a
 * knob spin or a mute ramp is many commands; per-command auto-screenshots
 * would swallow the status frames these views live on). Mute is app-side
 * (the firmware has none): remember the level, ramp to 0, ramp back; it needs
 * a firmware that accepts bursts. While the radio is shared the volume is
 * locked (`volumeLocked`): the views show the volume buttons as unavailable
 * with the reason, and mute does nothing.
 */
export default function useQuickControls({ deviceStatus, capabilities, profile, connected }) {
  const [preMuteVolume, setPreMuteVolume] = useState(null);
  const volumeLocked = useVolumeLock().locked;

  const emit = useCallback((command, count = 1) => {
    for (let i = 0; i < count; i++) eventBus.emit('command', { command, screenshot: false });
  }, []);

  const has = (...names) => names.every(name => profile.supportsCommand(name));
  const canBurst = capabilities.burstCommands !== false;
  const volume = deviceStatus?.volume;
  const muted = volume === 0 && preMuteVolume != null;

  const toggleMute = () => {
    if (!deviceStatus || volumeLocked) return;
    if (deviceStatus.volume > 0) {
      setPreMuteVolume(deviceStatus.volume);
      emit('volumeDown', deviceStatus.volume);
    } else if (preMuteVolume != null) {
      const target = preMuteVolume;
      setPreMuteVolume(null);
      emit('volumeUp', target);
    }
  };

  const hasVolume = has('volumeUp', 'volumeDown');
  return {
    emit,
    disabled: !connected,
    hasTune: has('left', 'right'),
    hasKnob: has('left', 'right') && canBurst,
    hasBand: has('previousBand', 'nextBand'),
    hasMode: has('previousMode', 'nextMode'),
    hasStep: has('previousStep', 'nextStep'),
    hasVolume,
    hasMute: hasVolume && canBurst,
    volumeLocked,
    // VHF is FM-only on this firmware: mode buttons do nothing there.
    isVhf: deviceStatus?.bandName === 'VHF',
    volume,
    muted,
    muteDisabled: !connected || !deviceStatus || (volume === 0 && preMuteVolume == null),
    toggleMute,
  };
}
