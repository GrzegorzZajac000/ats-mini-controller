'use client';

import { useSyncExternalStore } from 'react';

const tick = callback => {
  const id = setInterval(callback, 1000);
  return () => clearInterval(id);
};
const idle = () => () => {};
const second = () => Math.ceil(Date.now() / 1000) * 1000;

/**
 * The time rounded UP to the second: the true time is within the last second
 * below it, so a count derived from it reads higher than or equal to the true
 * remaining time, never lower (decide "is the wait over" with a margin of one
 * second, see JoinScreen), while `active` (countdowns: the wrong-password
 * wait, the host-away grace period); 0 on the server.
 */
export default function useSecondClock(active) {
  return useSyncExternalStore(active ? tick : idle, second, () => 0);
}
