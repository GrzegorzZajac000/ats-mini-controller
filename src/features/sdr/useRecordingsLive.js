'use client';

// App code (not a port). The recordings as the pieces that show a capture
// live read them: the VFO bar's Record button, the strip's "● REC 02:13",
// the rail's Recording summary. One hook so they agree; used in a small
// component of its own, each re-renders once a second (the list changes on
// every progress tick) without dragging its parent along.
//
// The list travels two channels: every change (progress ticks, the squelch
// gate's pause, add, finish, remove) on 'sdrRecordings', the structural ones
// on 'sdrSettings' as well (settings.recordings, the tab count). Rather than
// seeding state from settings and following the event, this reads the
// service's own array through useSyncExternalStore: SdrService replaces that
// array on every change and never edits it, so its identity is the
// snapshot. That closes the two gaps a seeded copy has: a tick between the
// render and the effect's subscription (lost until the next tick), and a
// settings snapshot that re-seeds over a newer tick. Entries are the
// service's: read them, never write them.

import { useMemo, useSyncExternalStore } from 'react';
import eventBus from '@/class/EventBus';
import { getService } from '@/sdr/sdrStore';

const NONE = Object.freeze([]);

function subscribe(onChange) {
  eventBus.on('sdrRecordings', onChange);
  eventBus.on('sdrSettings', onChange);
  return () => {
    eventBus.off('sdrRecordings', onChange);
    eventBus.off('sdrSettings', onChange);
  };
}

// No engine loaded yet: no recordings either (the service starts empty).
const getSnapshot = () => getService()?.recordings ?? NONE;
const getServerSnapshot = () => NONE;

/**
 * The recordings list plus the running capture, summed.
 * @returns {{ list: Array, active: Array, recording: boolean, durationSec: number, bytes: number, paused: boolean, saving: boolean }}
 *   `active`: the entries with status 'active' (two for an audio + IQ
 *   session, one file each); `durationSec`: the longest of them; `bytes`:
 *   their sum; `paused`: the squelch gate holds any of them; `saving`: the
 *   capture is stopped and its files are still being finished (the rows
 *   stay 'active' meanwhile, so `recording` holds too).
 */
export function useRecordingsLive() {
  const list = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return useMemo(() => {
    const active = list.filter(rec => rec.status === 'active');
    let durationSec = 0;
    let bytes = 0;
    let paused = false;
    let saving = active.length > 0;
    for (const rec of active) {
      if (rec.durationSec > durationSec) durationSec = rec.durationSec;
      bytes += rec.bytes;
      if (rec.paused) paused = true;
      if (!rec.saving) saving = false;
    }
    return {
      list,
      active: active.length > 0 ? active : NONE,
      recording: active.length > 0,
      durationSec,
      bytes,
      paused,
      saving,
    };
  }, [list]);
}
