'use client';

import { useRef, useState } from 'react';

/**
 * ── Volume ──────────────────────────────────────────────────────────
 * The device exposes only volumeUp/volumeDown (no absolute set), so the
 * slider commits by emitting the delta as repeated up/down steps and
 * waiting for the device to report the target level. While dragging,
 * `dragVolume` drives the thumb; on release it clears and the slider
 * tracks `deviceStatus.volume` as it ramps to the target.
 */
export default function useVolumeControl({ deviceStatus, emitAndWait }) {
  const [dragVolume, setDragVolume] = useState(null);
  const dragVolumeRef = useRef(null);
  const volumeValue = dragVolume ?? deviceStatus?.volume ?? 0;

  // Mirror the dragged value in a ref so the window-level release handler
  // (below) always sees the final value, free of stale closures.
  const trackVolume = v => {
    dragVolumeRef.current = v;
    setDragVolume(v);
  };

  const commitVolume = () => {
    const target = dragVolumeRef.current;
    dragVolumeRef.current = null;
    setDragVolume(null);
    if (target == null || !deviceStatus || target === deviceStatus.volume) return;
    const cmd = target > deviceStatus.volume ? 'volumeUp' : 'volumeDown';
    emitAndWait(cmd, Math.abs(target - deviceStatus.volume), status => status.volume === target);
  };

  // A drag to the 0 / max extreme usually ends with the pointer released
  // outside the slider, so a release bound to the input itself (onMouseUp /
  // onTouchEnd) never fires and the change is silently dropped. Bind the
  // release to `window` for the duration of the drag so it's caught wherever
  // the cursor lands. No commands are sent mid-drag, so the volume captured
  // here can't go stale before release.
  const beginVolumeDrag = () => {
    const onRelease = () => {
      window.removeEventListener('pointerup', onRelease);
      window.removeEventListener('pointercancel', onRelease);
      commitVolume();
    };
    window.addEventListener('pointerup', onRelease);
    window.addEventListener('pointercancel', onRelease);
  };

  // A keyboard change (arrows, Home/End) has no pointer release: commit it
  // straight away as one step towards the new value.
  const setVolumeTo = target => {
    if (!deviceStatus || target === deviceStatus.volume) return;
    const cmd = target > deviceStatus.volume ? 'volumeUp' : 'volumeDown';
    emitAndWait(cmd, Math.abs(target - deviceStatus.volume), status => status.volume === target);
  };

  // The firmware has no mute command, so mute is app-side: remember the
  // current level and ramp down to 0; unmute ramps back up. If the user
  // raises the volume by other means while muted, the next click is a
  // fresh mute (volume > 0 wins over the saved level).
  const [preMuteVolume, setPreMuteVolume] = useState(null);

  const toggleMute = () => {
    if (!deviceStatus) return;
    if (deviceStatus.volume > 0) {
      setPreMuteVolume(deviceStatus.volume);
      emitAndWait('volumeDown', deviceStatus.volume, status => status.volume === 0);
    } else if (preMuteVolume != null) {
      setPreMuteVolume(null);
      emitAndWait('volumeUp', preMuteVolume, status => status.volume === preMuteVolume);
    }
  };

  return { volumeValue, trackVolume, commitVolume, beginVolumeDrag, setVolumeTo, toggleMute, preMuteVolume };
}
