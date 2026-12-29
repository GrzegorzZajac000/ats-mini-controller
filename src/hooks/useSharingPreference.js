'use client';

import { useSyncExternalStore, useCallback, useMemo } from 'react';

// Whether new logbook entries are published to the community feed. OFF unless
// the stored value is exactly `true`, so a missing key, a corrupt value, a
// disabled localStorage and a first visit all mean "not sharing" — the only
// safe default for a preference whose "on" position sends data to a public,
// unrecallable feed.
const STORAGE_KEY = 'ats-mini-logbook-sharing';
// Same-document notification. The native `storage` event fires only in OTHER
// tabs, so without this the settings block and the publish path (mounted under
// different components, each with its own useSyncExternalStore subscription)
// would not see each other's writes until something else re-rendered them.
const CHANGE_EVENT = 'ats-logbook-sharing-change';

// Deliberately the same subscribe/getSnapshot/getServerSnapshot shape as
// src/hooks/useGeolocation.js — a browser-owned value React does not own, read
// through an external store so it survives a reload and stays SSR-safe (this
// app prerenders, and localStorage does not exist there).
function subscribe(callback) {
  window.addEventListener('storage', callback);
  window.addEventListener(CHANGE_EVENT, callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener(CHANGE_EVENT, callback);
  };
}

function getSnapshot() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

// Must be the same value getSnapshot returns for "off" on the client's first
// paint, or React reports a hydration mismatch on every load.
function getServerSnapshot() {
  return null;
}

export default function useSharingPreference() {
  const raw = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const sharingEnabled = useMemo(() => raw === 'true', [raw]);

  const setSharingEnabled = useCallback(next => {
    try {
      localStorage.setItem(STORAGE_KEY, next ? 'true' : 'false');
      window.dispatchEvent(new Event(CHANGE_EVENT));
    } catch {
      // Private-mode / quota / blocked storage. Nothing to surface: the value
      // simply stays off, which is the safe position.
    }
  }, []);

  return { sharingEnabled, setSharingEnabled };
}
