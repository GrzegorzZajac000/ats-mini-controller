'use client';

import dynamic from 'next/dynamic';
import { Component, createContext, useContext, useMemo, useState, useSyncExternalStore } from 'react';
import {
  getHealthSnapshot,
  getLevelsSnapshot,
  getServerHealthSnapshot,
  getServerLevelsSnapshot,
  getServerSnapshot,
  getService,
  getSnapshot,
  subscribe,
  subscribeLevels,
} from '@/sdr/sdrStore';
import { DEVICE_FAMILY_RTL_SDR, useDeviceFamily } from '@/shell/deviceFamilyStore';

// The engine's lazy chunk. ONE inline ssr:false dynamic(), no named loader,
// no prefetch, no second site loading this module: either of those made
// Turbopack emit client-only code into a Worker SSR chunk (as the radio
// dock and BridgeHostMount found). Pinned in tests/unit/sdrLazyService.test.js.
// React.lazy, under next/dynamic, keeps a failed load for good, so a failure
// swaps in a new lazy component and the next switch to RTL-SDR asks again.
const lazySessionHost = () => dynamic(() => import('./SdrSessionHost'), { ssr: false });
let SessionHost = lazySessionHost();
const reloadSessionHost = () => { SessionHost = lazySessionHost(); };

// The provider sits in the root [locale] layout, outside every error.js: a
// chunk that fails to load (a tab left open across a deploy gets 404 for the
// old chunks) must take only the host down, never the whole app. The SDR
// strip and the workspace carry the engine in their own chunks, so they can
// still bring it; without them a content page simply has no stick.
class SessionHostBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    this.props.onFailed();
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

// Two contexts, split by update rate (the DeviceStatus/DeviceControl
// precedent): session state changes on user action or connect events, while
// levels tick at 10 Hz and the stream health at 2 Hz. Meters subscribe to the fast one;
// settings panels never re-render for a meter tick.
const SdrSessionContext = createContext(null);
const SdrLevelsContext = createContext(null);

/**
 * The SDR session for the React tree. Mounted in DeviceSession (the locale
 * layout) next to the ATS providers, so the stick — like the ATS port —
 * survives a client-side trip to a guide and the language switch's remount.
 *
 * The provider is light: it reads src/sdr/sdrStore.js and never imports
 * SdrService. The engine loads in a lazy chunk once the RTL-SDR family is
 * selected (SdrSessionHost below), or with the SDR strip or workspace; until
 * then `useSdr()` says `ready: false` and `service: null`.
 */
export function SdrProvider({ children }) {
  const family = useDeviceFamily();
  // Down after a failed load until the family leaves RTL-SDR: retrying
  // while it stays selected would refetch a missing chunk in a loop.
  // Adjusted during render (the family is a store read, not an event).
  const [hostFailed, setHostFailed] = useState(false);
  if (hostFailed && family !== DEVICE_FAMILY_RTL_SDR) setHostFailed(false);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const levels = useSyncExternalStore(subscribeLevels, getLevelsSnapshot, getServerLevelsSnapshot);
  // Stream health (stats, drop verdict) is SdrService's own 2 Hz poll,
  // published on the fast channel: nothing of it runs on a page that never
  // loads the engine.
  const health = useSyncExternalStore(subscribeLevels, getHealthSnapshot, getServerHealthSnapshot);

  // The store replaces its snapshot on every session change (and only
  // then), so the snapshot alone keys the context value.
  const session = useMemo(() => ({
    status: snapshot.status,
    error: snapshot.error,
    deviceInfo: snapshot.deviceInfo,
    vfos: snapshot.vfos,
    activeVfoId: snapshot.activeVfoId,
    activeVfo: snapshot.vfos.find(v => v.id === snapshot.activeVfoId) ?? snapshot.vfos[0],
    settings: snapshot.settings,
    ready: snapshot.ready,
    service: snapshot.ready ? getService() : null,
  }), [snapshot]);

  const metered = useMemo(
    () => ({ levels, stats: health.stats, streamHealth: health.streamHealth }),
    [levels, health],
  );

  return (
    <SdrSessionContext.Provider value={session}>
      <SdrLevelsContext.Provider value={metered}>
        {/* Its own slot before the children: appearing or going never
            remounts the page. Switching back to ATS unmounts it, which
            changes nothing (the engine, once loaded, stays). */}
        {family === DEVICE_FAMILY_RTL_SDR && !hostFailed && (
          <SessionHostBoundary onFailed={() => { reloadSessionHost(); setHostFailed(true); }}>
            <SessionHost />
          </SessionHostBoundary>
        )}
        {children}
      </SdrLevelsContext.Provider>
    </SdrSessionContext.Provider>
  );
}

/** Session state: status, VFOs, settings, device info, `ready` + the service (null until the engine loads). */
export function useSdr() {
  const ctx = useContext(SdrSessionContext);
  if (!ctx) throw new Error('useSdr must be used inside SdrProvider');
  return ctx;
}

/** Fast state: per-VFO levels (10 Hz) + transfer stats and drop health (2 Hz). Meters only. */
export function useSdrLevels() {
  const ctx = useContext(SdrLevelsContext);
  if (!ctx) throw new Error('useSdrLevels must be used inside SdrProvider');
  return ctx;
}
