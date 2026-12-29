'use client';

import { useSyncExternalStore } from 'react';
import { isDemo } from '@/demo/demoState';

// The last few frequencies tuned from the Tune card ("Recent" chips). Kept in
// localStorage on this device only (a functional preference, listed in the
// privacy policy), newest first, no duplicates.

export const RECENT_TUNES_KEY = 'ats-mini-recent-tunes';
const MAX = 5;
const CHANGE = 'ats:recent-tunes';
const EMPTY = Object.freeze([]);
let cache = { raw: undefined, list: EMPTY };

function read() {
  let raw = null;
  try { raw = window.localStorage.getItem(RECENT_TUNES_KEY); } catch { /* storage blocked */ }
  if (raw === cache.raw) return cache.list;
  let list = EMPTY;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) list = parsed.filter(n => Number.isFinite(n) && n > 0).slice(0, MAX);
  } catch { /* corrupt: start over */ }
  cache = { raw, list };
  return list;
}

function subscribe(listener) {
  window.addEventListener('storage', listener);
  window.addEventListener(CHANGE, listener);
  return () => {
    window.removeEventListener('storage', listener);
    window.removeEventListener(CHANGE, listener);
  };
}

export function rememberTune(hz) {
  // The demo leaves nothing behind.
  if (isDemo()) return;
  if (!Number.isFinite(hz) || hz <= 0) return;
  const next = [hz, ...read().filter(n => n !== hz)].slice(0, MAX);
  try { window.localStorage.setItem(RECENT_TUNES_KEY, JSON.stringify(next)); } catch { /* storage blocked */ }
  window.dispatchEvent(new Event(CHANGE));
}

export function useRecentTunes() {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}
