'use client';

import { useSyncExternalStore } from 'react';

const pad = n => String(n).padStart(2, '0');

// One shared one-second clock for every UtcTime on the page (status bar,
// status strip, cockpit): a single interval, started by the first subscriber
// and stopped by the last.
const listeners = new Set();
let timer = null;
let second = null;

function tick() {
  second = Math.floor(Date.now() / 1000);
  for (const listener of listeners) listener();
}

function subscribe(listener) {
  listeners.add(listener);
  if (!timer) {
    tick();
    timer = setInterval(tick, 1000);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(timer);
      timer = null;
    }
  };
}

/**
 * Ticking UTC clock ("12:43:07 UTC", on phones "12:43 UTC").
 * A <time> element, NOT a live region: a clock announcing itself every
 * second would drown every other announcement. Empty on the server, so the
 * prerendered HTML carries no stale build-time value.
 */
export default function UtcTime({ seconds = true, className, suffixClassName }) {
  const epoch = useSyncExternalStore(subscribe, () => second, () => null);
  if (epoch === null) return <span className={className} aria-hidden="true" />;
  const now = new Date(epoch * 1000);
  const hms = `${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}${seconds ? `:${pad(now.getUTCSeconds())}` : ''}`;
  return (
    <time className={className} dateTime={now.toISOString()}>
      {hms}
      <span className={suffixClassName}> UTC</span>
    </time>
  );
}
