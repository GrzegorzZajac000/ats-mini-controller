'use client';

import { memo } from 'react';
import { useTranslations } from 'next-intl';
import { NotebookPen } from 'lucide-react';
import eventBus from '@/class/EventBus';
import useDemo from '@/demo/useDemo';

// Pointer/assistive-tech counterpart of the H key: emits the identical
// `logbook:logRequest` event (useKeyboardShortcuts.js -> ControlButtons.js's
// handleLogEntry), so it runs through ControlButtons.js's existing listener
// — no second logging code path to keep in sync with useLogbook/logCurrent.
// Rendered by ControlButtons in its header, next to "Share this config";
// the caller passes the className so the two buttons share one style
// (ControlButtons.module.scss's .shareBtn) instead of this module keeping
// a near-duplicate of it.
//
// Unlike the H key, a <button>'s onClick fires on click/Enter/Space
// regardless of which element currently has focus: it is wired directly,
// not routed through useKeyboardShortcuts' keydown listener, so it does not
// inherit that listener's "focus is on a BUTTON/INPUT/link -> ignore" guard.
// Concretely: clicking the Logbook drawer's own toggle tab (itself a
// <button>) and then pressing H does nothing — a pre-existing, app-wide
// characteristic (true after clicking any button, e.g. Export CSV), not a
// regression — but clicking this button works every time, because its own
// click handler *is* the trigger rather than a second keydown listener.
//
// Disabled while disconnected, matching every sibling control this sits
// beside (the Share button carries the same gate, plus !deviceStatus):
// logging with no device connected cannot produce a real entry (logCurrent
// needs a live status frame), so a click here would only ever reproduce the
// H key's "no status frame" error toast. Not gated on the separate
// "keyboard shortcuts enabled" toggle (HelpFab) — that switch exists so
// single-character shortcuts can be turned off (WCAG 2.1.4) without
// removing the deliberate, Tab-reachable control that does the same thing.
function LogEntryButton({ connected, className }) {
  const t = useTranslations('LogbookPanel');
  const label = t('logButton');
  // The demo's receptions are not logged: a press says why (useLogEntryListener).
  const demo = useDemo();

  const handleClick = () => eventBus.emit('logbook:logRequest');

  return (
    <button
      type='button'
      className={className}
      onClick={handleClick}
      disabled={!connected}
      aria-disabled={demo || undefined}
      title={label}
    >
      <NotebookPen size={16} aria-hidden='true' /> {label}
    </button>
  );
}

export default memo(LogEntryButton);
