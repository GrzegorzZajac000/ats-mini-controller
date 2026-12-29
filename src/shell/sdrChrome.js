'use client';

// App code (not a port).
//
// What the site chrome (BottomBar, the mobile header's connection chip) needs
// to know of the RTL-SDR, on every page: whether the family is selected and
// whether a stick is streaming. Two booleans, each its own selector over
// sdrStore (the useDeviceSummary pattern): the store notifies on every session
// change (settings, VFOs, status), and a boolean that stays the same renders
// nothing, so the chrome follows the stick at the rate it connects and drops,
// never at the rate settings move. Only sdrStore and status.js, the SDR
// session's light half, reach the initial load from here (pinned by
// tests/unit/sdrLazyService.test.js).
import { useSyncExternalStore } from 'react';
import { usePathname } from '@/i18n/navigation';
import { getSnapshot, subscribe } from '@/sdr/sdrStore';
import { SDR_STATUS } from '@/sdr/status';
import { DEVICE_FAMILY_RTL_SDR, useDeviceFamily } from './deviceFamilyStore';
import { useRadioDockPresent } from './radioDockStore';

const isStreaming = () => getSnapshot().status === SDR_STATUS.RUNNING;
// A file session's deviceInfo carries `file`: the chrome names it a file, not USB.
const isFile = () => getSnapshot().deviceInfo?.file != null;
// The server never loads the engine, and renders the ATS chrome.
const notStreaming = () => false;

/**
 * { sdr: the RTL-SDR family is selected, streaming: a source streams (status
 * RUNNING), file: that source is an IQ file }.
 */
export function useSdrChrome() {
  const sdr = useDeviceFamily() === DEVICE_FAMILY_RTL_SDR;
  const streaming = useSyncExternalStore(subscribe, isStreaming, notStreaming);
  const file = useSyncExternalStore(subscribe, isFile, notStreaming);
  return { sdr, streaming, file };
}

// The SDR radio dock on content pages: 'live' while the stick
// streams or stops, 'lost' after it went away, null otherwise. A reconnect
// (STARTING after a loss) stays 'lost', as the workspace keeps its lost
// layout through it, so the dock does not vanish and come back. The loss
// memory follows useReconnectLost's rule: set on ERROR + lost, kept only
// into the STARTING that follows, forgotten in every other state (RUNNING,
// STOPPING, IDLE, any other ERROR: a failed reconnect's next STARTING is a
// fresh connect). The selector itself keeps the memory, so useSdrDockState
// must run on EVERY render of its reader, before any early return
// (RadioDock does; pinned in tests/unit/sdrDockEligibility.test.js).
let lossSeen = false;
const dockState = () => {
  const { status, error } = getSnapshot();
  if (status === SDR_STATUS.ERROR && error?.code === 'lost') {
    lossSeen = true;
    return 'lost';
  }
  if (status === SDR_STATUS.STARTING) return lossSeen ? 'lost' : null;
  lossSeen = false;
  return status === SDR_STATUS.RUNNING || status === SDR_STATUS.STOPPING ? 'live' : null;
};
const noDock = () => null;

/** 'live' | 'lost' | null: whether the SDR dock shows, and how (null on the server). */
export function useSdrDockState() {
  return useSyncExternalStore(subscribe, dockState, noDock);
}

// The workspace's own shortcuts list (SdrShortcuts) is mounted with its
// grid: streaming, stopping, or lost.
const hasSdrShortcuts = () => {
  const { status, error } = getSnapshot();
  return status === SDR_STATUS.RUNNING || status === SDR_STATUS.STOPPING
    || (status === SDR_STATUS.ERROR && error?.code === 'lost');
};

/**
 * What the site's "Keyboard shortcuts" item (Help menu, More sheet) opens:
 * 'ats' (the site's list of the ATS keys), 'sdr' (the RTL-SDR list,
 * `sdrOpenShortcuts`: on the controller page while its grid is there, and
 * on a content page while the SDR dock is mounted: the dock answers
 * with the list and a note that the keys work on the receiver page) or
 * null: no item, with RTL-SDR selected anywhere else (the SDR list lives in
 * the lazy sdr.js, and the ATS one would list the wrong keys). In RTL-SDR
 * mode the dock present is always the SDR one (RadioDock renders no ATS
 * dock then), and the store says so only once it has mounted.
 */
export function useShortcutsEntry() {
  const sdr = useDeviceFamily() === DEVICE_FAMILY_RTL_SDR;
  const pathname = usePathname();
  const listed = useSyncExternalStore(subscribe, hasSdrShortcuts, notStreaming);
  const docked = useRadioDockPresent();
  if (!sdr) return 'ats';
  if (pathname === '/') return listed ? 'sdr' : null;
  return docked ? 'sdr' : null;
}

/** The EventBus event the entry opens, or null. */
export const SHORTCUTS_EVENT = { ats: 'shortcuts:open', sdr: 'sdrOpenShortcuts' };
