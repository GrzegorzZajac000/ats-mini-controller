'use client';

import dynamic from 'next/dynamic';
import { useSyncExternalStore } from 'react';
import { initialGuestState } from '@/bridge/guest/guestState';
import { initialListener } from '@/bridge/guest/listenerModel';
import GuestPage from './GuestPage';

const subscribeHash = callback => {
  window.addEventListener('hashchange', callback);
  return () => window.removeEventListener('hashchange', callback);
};
const readHash = () => window.location.hash.slice(1);

/** Before the guest client runs (hydration, then its chunk): the form, inert until a session exists. */
export const PENDING = Object.freeze({
  ...initialGuestState(true),
  listener: initialListener(),
  guestId: null,
  stats: { path: null, delayMs: null },
  playback: { playing: false, needsTap: false, volume: 1, volumeSupported: true },
  keepScreenOn: false,
  wakeLockSupported: false,
  announcement: null,
  refusal: null,
});

// The guest client (GuestApp → createGuestSession → CPace → @noble) is
// client-only and loads in its own chunk. The import() stays INLINE in
// dynamic() and is the only one in this module, with no prefetch: a static
// import, a named loader or a second import() site makes Turbopack build a
// server (SSR) chunk of it, which once put 42.7 KB gzip of
// client-only code into the Worker. Until it loads, the page is the pending
// one; its form is inert, so the remount when GuestApp arrives loses no
// input. A chunk that fails to load throws into [locale]/error.js, like any
// page chunk.
const GuestApp = dynamic(() => import('./GuestApp'), {
  ssr: false,
  loading: () => <GuestPage snapshot={PENDING} session={null} />,
});

/**
 * The remote bridge's guest page.
 * The room id is the URL fragment, so it never reaches a server
 * log; a different fragment starts a new session (the `key`).
 * `createSession` goes to GuestApp, for the tests; its default there is
 * createGuestSession.
 */
export default function RemoteGuestView({ createSession }) {
  const roomId = useSyncExternalStore(subscribeHash, readHash, () => null);
  if (roomId === null) return <GuestPage snapshot={PENDING} session={null} />;
  return <GuestApp key={roomId} roomId={roomId} createSession={createSession} />;
}
