import { act, screen } from '@testing-library/react';
import { vi } from 'vitest';
import { initialGuestState } from '@/bridge/guest/guestState';
import { initialListener } from '@/bridge/guest/listenerModel';

// Doubles for the remote bridge guest UI (src/features/remote): snapshots in
// the shape createGuestSession publishes, and a session store the test drives.

export const ROOM = 'Usxh8pRpCcE4iSik0cXOTw';
export const SESSION = {
  protocol: 1,
  device: { label: 'ATS Mini', firmware: '2.42' },
  control: true,
  commands: ['left', 'right', 'nextBand', 'previousBand', 'nextStep', 'previousStep'],
  bands: ['31 m'],
  modes: ['AM', 'LSB', 'USB', 'FM'],
};
export const STATE = { t: 'state', seq: 3, frequencyHz: 9580000, mode: 'AM', bandName: '31 m', stepIdx: '5k', bandwidthIdx: '4.0k', agcIdx: 0, rssi: 42, snr: 18 };
export const SLOTS = [{ slotNumber: 1, band: '31 m', frequency: 9580000, mode: 'AM', name: 'R Australia' }];

export function guestSnapshot(patch = {}) {
  return {
    ...initialGuestState(true),
    listener: initialListener(),
    guestId: null,
    stats: { path: null, delayMs: null },
    playback: { playing: false, needsTap: false, volume: 1, volumeSupported: true },
    keepScreenOn: false,
    wakeLockSupported: false,
    announcement: null,
    refusal: null,
    ...patch,
  };
}

export function listeningSnapshot(listener = {}, extra = {}) {
  return guestSnapshot({
    phase: 'listening',
    connectedOnce: true,
    guestId: 'me00000001',
    stats: { path: 'relay', delayMs: 240 },
    playback: { playing: true, needsTap: false, volume: 1, volumeSupported: true },
    listener: { ...initialListener(), session: SESSION, state: STATE, ...listener },
    ...extra,
  });
}

/** A stand-in for createGuestSession's store: `update(patch)` publishes a new snapshot. */
export function stubSession(initial = guestSnapshot()) {
  let snapshot = initial;
  const subscribers = new Set();
  const session = {
    getSnapshot: () => snapshot,
    subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); },
    update(patch) {
      snapshot = { ...snapshot, ...patch };
      act(() => { subscribers.forEach(fn => fn()); });
    },
  };
  for (const name of ['bindMedia', 'connect', 'retry', 'cancel', 'disconnect', 'pause', 'setVolume', 'setMediaTitle', 'dispose']) session[name] = vi.fn();
  session.play = vi.fn(async () => true);
  session.setKeepScreenOn = vi.fn(async on => on);
  session.command = vi.fn(async () => ({ ok: true, reason: null }));
  session.tune = vi.fn(async () => ({ ok: true, reason: null }));
  session.recall = vi.fn(async () => ({ ok: true, reason: null }));
  return session;
}

/** Text of every non-empty alert (the toast stack keeps an empty alert region in the page). */
export const alerts = () => screen.queryAllByRole('alert').map(a => a.textContent).filter(Boolean).join(' | ');
