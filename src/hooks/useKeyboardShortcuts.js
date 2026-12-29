'use client';
import { useEffect } from 'react';
import eventBus from '@/class/EventBus';
import serialService from '@/services/SerialService';
import keyCommandMap from '@/const/keyCommandMap';
import { getShortcutsEnabled } from '@/functions/shortcutsEnabled';

export default function useKeyboardShortcuts() {
  useEffect(() => {
    // The handler must run synchronously during event dispatch — a deferred
    // (debounced) call makes preventDefault() a no-op, so arrows would both
    // tune the radio and scroll the page. Rapid repeats need no limiter here:
    // CommandQueue already spaces writes 50 ms apart.
    const handleKeyDown = e => {
      // Never intercept browser/OS combos (Ctrl/Cmd/Alt + key: copy, find,
      // print, screen-reader hotkeys…).
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || e.target?.isContentEditable) {
        return;
      }
      // Keep native link activation: Enter maps to the 'ok' command below and
      // preventDefault() would swallow navigation on a focused link. A
      // slider (the cockpit's tuning knob) owns its arrow and Page keys.
      if (e.target?.closest?.('a, [role="link"], [role="slider"]')) return;
      // WCAG 2.1.4: single-character shortcuts can be switched off (HelpFab).
      if (!getShortcutsEnabled()) return;
      const mapping = keyCommandMap.find(item => item.keyCode === e.code);
      if (!mapping) return;
      // The active profile decides, read here rather than captured: a
      // firmware confirmation can land at any point in a session, and this
      // listener is installed once. A command the profile has no character
      // for must keep its key with the browser — preventDefault() first
      // would swallow it for a firmware that can never act on it, and
      // emitting would hand the transport an undefined character.
      // 'logEntry' ('H') is a UI-side action with no entry in any command
      // map (same exemption HelpFab makes), so it is never filtered.
      if (mapping.command !== 'logEntry'
        && !serialService.profile?.supportsCommand(mapping.command)) {
        return;
      }
      e.preventDefault();
      if (mapping.command === 'screenshot') {
        eventBus.emit('screenshot');
      } else if (mapping.command === 'logEntry') {
        // Not a device command — must never reach the serial queue.
        eventBus.emit('logbook:logRequest');
      } else {
        eventBus.emit('command', { command: mapping.command });
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);
}
