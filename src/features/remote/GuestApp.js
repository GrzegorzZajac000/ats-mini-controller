'use client';

import { useState, useSyncExternalStore } from 'react';
import { createGuestSession } from '@/bridge/guest/guestSession';
import GuestPage from './GuestPage';

/**
 * The guest client: the only module that creates a session, and so the
 * only way into CPace and @noble. RemoteGuestView loads it through
 * next/dynamic with ssr: false; never import it statically
 * (tests/unit/remoteGuestPage.test.js).
 */
export default function GuestApp({ roomId, createSession = createGuestSession }) {
  // Creating a session has no side effects, so StrictMode's second call is harmless.
  const [session] = useState(() => createSession({ roomId }));
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  return <GuestPage snapshot={snapshot} session={session} />;
}
