'use client';

// App code (not a port). Is the ADC overloaded? A boolean over the
// service's 2 Hz stream health, so its readers (the strip's badge, the
// dock's) render when the verdict changes, never on the polls in between and
// never on the 10 Hz level ticks that share the store's listeners.
//
// One verdict for every reader: a module store that steps
// overloadVerdict() once per new health snapshot while anyone listens (two
// readers counting polls each would disagree after a late mount). The
// verdict and the last snapshot outlive the last reader: a remount between
// two polls (the language switch) renders the verdict it left, and the first
// read after it steps only if the health is new (a stream that stopped
// meanwhile reads the idle health, which has no count: off).

import { useSyncExternalStore } from 'react';
import { overloadVerdict } from '@/sdr/overload';
import { getHealthSnapshot, subscribeLevels } from '@/sdr/sdrStore';

const OFF = Object.freeze({ on: false, quiet: 0 });

let verdict = OFF;
let seen = null;
let release = null;
// Health polls stepped since the page loaded, and the poll the current
// overload began on (-1: found already on by the first reader's first read,
// i.e. not news; see isOverloadNews).
let polls = 0;
let onAt = -1;
const listeners = new Set();

function step(initial = false) {
  const health = getHealthSnapshot();
  // The level ticks notify too; only a new health snapshot is a poll.
  if (health === seen) return;
  seen = health;
  polls += 1;
  const next = overloadVerdict(verdict, health?.clipped);
  const changed = next.on !== verdict.on;
  if (changed && next.on) onAt = initial === true ? -1 : polls;
  verdict = next;
  if (changed) for (const listener of [...listeners]) listener();
}

export function subscribeOverload(listener) {
  if (listeners.size === 0) {
    release = subscribeLevels(step);
    // The health as the store has it now (it re-reads the service when it
    // starts listening): the same snapshot as last time is no new poll.
    step(true);
  }
  listeners.add(listener);
  return () => {
    if (!listeners.delete(listener) || listeners.size > 0) return;
    release?.();
    release = null;
  };
}

export const getOverload = () => verdict.on;

/** Tests only: forget the verdict (it outlives its readers on purpose). */
export function resetOverload() {
  verdict = OFF;
  seen = null;
  onAt = -1;
}

/** The poll counter now: a reader keeps it at mount for isOverloadNews(). */
export const getOverloadPoll = () => polls;

/**
 * Did the current overload begin after `sincePoll` (a reader's mount)? An
 * overload found at a reader's mount (the language switch's remount, a
 * second reader such as the dock) is not news: announcing it again would
 * repeat what was said.
 */
export const isOverloadNews = sincePoll => verdict.on && onAt > sincePoll;
const getServerOverload = () => false;

/** True while the input is overloaded (with hysteresis); false on the server. */
export function useOverload() {
  return useSyncExternalStore(subscribeOverload, getOverload, getServerOverload);
}

export default useOverload;
