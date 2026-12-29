'use client';

// App code (not a port). The file session's transport, as the UI reads it.
// Two channels, never 'sdrSettings':
//
// - usePlayback(): the STRUCTURAL state ({ playing, ended, durationSec, loop,
//   speed, speeds, canSeek, seekReason, speedReason, seekEpoch }), or null
//   outside a running file session. SdrService emits 'sdrPlayback' only when
//   it changes (play, pause, end, seek, loop, speed, a capture or a scan
//   starting or stopping), so its readers render at that rate. The snapshot
//   is the service's own state, cached by value: getPlaybackState() builds a
//   new object on every call, and useSyncExternalStore needs the same one
//   back while nothing changed.
// - usePlaybackPosition(): the position in WHOLE seconds, from the 4 Hz
//   'sdrPlaybackClock' (and from the service after a structural change, a
//   seek while paused). Whole seconds, so a reader renders once a second at
//   most. It listens only while its surface is shown (useSurfaceShown); a
//   hidden reader keeps the second it last read and catches up when shown.

import { useSyncExternalStore } from 'react';
import eventBus from '@/class/EventBus';
import { getService } from '@/sdr/sdrStore';
import { useSurfaceShown } from '../surfaceShown';

function subscribeStructural(onChange) {
  eventBus.on('sdrPlayback', onChange);
  eventBus.on('sdrStatus', onChange);
  return () => {
    eventBus.off('sdrPlayback', onChange);
    eventBus.off('sdrStatus', onChange);
  };
}

let cachedKey = 'null';
let cached = null;

function readStructural() {
  const state = getService()?.getPlaybackState?.() ?? null;
  if (!state) {
    cachedKey = 'null';
    cached = null;
    return null;
  }
  const { positionSec: _position, ...structural } = state;
  const key = JSON.stringify(structural);
  if (key !== cachedKey) {
    cachedKey = key;
    cached = Object.freeze(structural);
  }
  return cached;
}
const serverStructural = () => null;

/** The structural playback state of the file session, or null (no file plays). */
export function usePlayback() {
  return useSyncExternalStore(subscribeStructural, readStructural, serverStructural);
}

let lastPositionSec = 0;
const readServicePosition = () => {
  const state = getService()?.getPlaybackState?.() ?? null;
  return state ? state.positionSec : null;
};

function subscribePosition(onChange) {
  const onClock = payload => {
    if (Number.isFinite(payload?.positionSec)) lastPositionSec = payload.positionSec;
    onChange();
  };
  const onStructural = () => {
    const at = readServicePosition();
    if (at !== null) lastPositionSec = at;
    onChange();
  };
  // A reader that (re)subscribes reads where the file is now: hidden, it
  // heard none of the ticks.
  const at = readServicePosition();
  if (at !== null) lastPositionSec = at;
  eventBus.on('sdrPlaybackClock', onClock);
  eventBus.on('sdrPlayback', onStructural);
  return () => {
    eventBus.off('sdrPlaybackClock', onClock);
    eventBus.off('sdrPlayback', onStructural);
  };
}
const LISTEN_TO_NOTHING = () => () => {};
const readPosition = () => Math.max(0, Math.floor(lastPositionSec));
const serverPosition = () => 0;

/** The file's position in whole seconds; listens only while the surface is shown. */
export function usePlaybackPosition() {
  const shown = useSurfaceShown();
  return useSyncExternalStore(shown ? subscribePosition : LISTEN_TO_NOTHING, readPosition, serverPosition);
}

/** "1:23", "10:05", "1:02:03": the transport's clock (a machine-free m:ss). */
export function clockText(totalSec) {
  const sec = Math.max(0, Math.floor(Number(totalSec) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** Unit tests only. */
export function resetPlaybackStore() {
  cachedKey = 'null';
  cached = null;
  lastPositionSec = 0;
}
