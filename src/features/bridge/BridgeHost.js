'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { usePathname } from '@/i18n/navigation';
import { RADIO_DOCK_ATTRIBUTE } from '@/shell/radioDockStore';
import { getBridgeState } from '@/shell/bridgeStore';
import ToastStack from '@/features/overlays/ToastStack/ToastStack';
import ShareDialog from './ShareDialog/ShareDialog';
import SharingPanel from './SharingPanel/SharingPanel';
import StopDialog from './StopDialog';
import { STABLE_TARGETS, firstVisible } from './focusReturn';
import useBridgeHost from './useBridgeHost';

// The controller page has NextOverlays' ToastStack and a content page with a
// radio has the dock's. Elsewhere (/firmware, a dismissed dock) the bridge's
// notices would go nowhere, so the host brings its own.
function subscribeDock(listener) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: [RADIO_DOCK_ATTRIBUTE] });
  return () => observer.disconnect();
}
const hasDock = () => document.documentElement.hasAttribute(RADIO_DOCK_ATTRIBUTE);

function useNeedsToastStack() {
  const pathname = usePathname();
  const dock = useSyncExternalStore(subscribeDock, hasDock, () => false);
  return pathname !== '/' && !dock;
}

// Where focus goes when what had it is gone (the Radio tools item that opened
// the dialog, the panel's Stop button, a toast's Stop): see focusReturn.js.
// Never <body> (WCAG 2.4.3).
function focusStable() {
  const active = document.activeElement;
  const lost = !active || active === document.body || !document.contains(active) || Boolean(active.closest('[hidden], dialog:not([open])'));
  if (!lost || document.querySelector('dialog[open]')) return;
  firstVisible(STABLE_TARGETS)?.focus({ preventScroll: true });
}

/**
 * The root of the bridge chunk (BridgeHostMount loads it on the first "Share
 * radio"): the Share dialog, the sharing panel and the Stop confirmation.
 * Mounted because the user asked to share, so it opens the dialog on mount;
 * a remount during a running share or a start (language switch) does not.
 * The dialog stays mounted across a share (setup, active, Stop, setup).
 */
export default function BridgeHost() {
  const { view, actions } = useBridgeHost();
  const needsToasts = useNeedsToastStack();
  const previous = useRef(view);

  useEffect(() => {
    const { active, busy } = getBridgeState();
    if (!active && !busy && !actions.getSnapshot().dialogOpen) actions.openDialog();
  }, [actions]);

  useEffect(() => {
    const before = previous.current;
    previous.current = view;
    const ended = before.stage === 'active' && view.stage !== 'active';
    const dialogClosed = before.dialogOpen && !view.dialogOpen;
    // The Stop confirmation can be opened from the lockout toast's Stop,
    // which is gone by the time "Keep sharing" closes it.
    const confirmClosed = Boolean(before.confirm) && !view.confirm;
    if (!ended && !dialogClosed && !confirmClosed) return undefined;
    // After the dialog or panel has handed focus back (or failed to).
    requestAnimationFrame(focusStable);
    return undefined;
  }, [view]);

  return (
    <>
      <ShareDialog view={view} actions={actions} />
      <SharingPanel view={view} actions={actions} />
      <StopDialog view={view} actions={actions} />
      {needsToasts && <ToastStack />}
    </>
  );
}
