'use client';

import { useCallback, useEffect, useState } from 'react';
import eventBus from '@/class/EventBus';
import { track } from '@/analytics/track';
import { isDemo } from '@/demo/demoState';
import { getShortcutsEnabled } from '@/functions/shortcutsEnabled';
import { t as translate } from '@/i18n/t';
import { VIEW_MODE_KEY, WELCOME_DISMISSED_KEY } from './overlayKeys';

/**
 * Which controller overlay is open, and how each one opens: the EventBus
 * requests from the cards (gallery:open, scanner:open {tab, source}, …), the
 * D key for the cockpit, the persisted cockpit view, and the Welcome dialog
 * on a first visit. Also the connection toasts and closing the theme editor
 * when the radio goes away. Shared by the current UI's Overlays and the
 * redesign's NextOverlays; moved here unchanged from Overlays.js.
 *
 * `withWelcome: false` leaves Welcome out: the redesign mounts it in the
 * site shell (ShellDialogs), where it works on every page.
 */
export default function useOverlayState({ connected, showToast, withWelcome = true }) {
  const [showGallery, setShowGallery] = useState(false);
  const [showThemeEditor, setShowThemeEditor] = useState(false);
  const [showSeek, setShowSeek] = useState(false);
  const [showDecoder, setShowDecoder] = useState(false);
  const [showScanner, setShowScanner] = useState(false);
  const [scannerInitialTab, setScannerInitialTab] = useState('spectrum');
  const [scannerInitialSource, setScannerInitialSource] = useState('memory');
  const [showWelcome, setShowWelcome] = useState(false);
  const [showCockpit, setShowCockpit] = useState(false);

  // Restored after mount (localStorage does not exist during prerender, and
  // reading it in the initial state would mismatch the hydrated HTML).
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (withWelcome && window.localStorage.getItem(WELCOME_DISMISSED_KEY) !== 'true') {
      setShowWelcome(true);
    }
    if (window.localStorage.getItem(VIEW_MODE_KEY) === 'cockpit') {
      setShowCockpit(true);
    }
  }, [withWelcome]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const setCockpit = useCallback(open => {
    setShowCockpit(open);
    try {
      window.localStorage.setItem(VIEW_MODE_KEY, open ? 'cockpit' : 'normal');
    } catch {
      // Storage blocked: the view still switches for this page view.
    }
  }, []);
  const closeCockpit = useCallback(() => setCockpit(false), [setCockpit]);

  // D toggles the cockpit, under the same guards as the radio shortcuts.
  useEffect(() => {
    const handleKeyDown = e => {
      if (e.code !== 'KeyD' || e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || e.target?.isContentEditable) {
        return;
      }
      if (e.target?.closest?.('a, [role="link"], [role="slider"]')) return;
      if (!getShortcutsEnabled()) return;
      if (!showCockpit && !connected) return;
      e.preventDefault();
      if (!showCockpit) track('feature_use', { feature: 'cockpit' });
      setCockpit(!showCockpit);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [setCockpit, showCockpit, connected]);

  useEffect(() => {
    // Every opener lands here (menus, ⌘K): these two need a real radio.
    const refusedInDemo = () => {
      if (!isDemo()) return false;
      showToast(translate('Controller.status.demoUnavailable'), 'info');
      return true;
    };
    const handlers = {
      'gallery:open': () => { track('feature_use', { feature: 'gallery' }); setShowGallery(true); },
      'themeEditor:open': () => { if (refusedInDemo()) return; track('feature_use', { feature: 'theme_editor' }); setShowThemeEditor(true); },
      'seek:open': () => { track('feature_use', { feature: 'seek' }); setShowSeek(true); },
      'decoder:open': () => { if (refusedInDemo()) return; track('feature_use', { feature: 'decoder' }); setShowDecoder(true); },
      'cockpit:open': () => { track('feature_use', { feature: 'cockpit' }); setCockpit(true); },
      'scanner:open': ({ tab = 'spectrum', source = 'memory' } = {}) => {
        track('feature_use', { feature: 'scanner' });
        setScannerInitialTab(tab);
        setScannerInitialSource(source);
        setShowScanner(true);
      },
      ...(withWelcome ? { 'welcome:open': () => setShowWelcome(true) } : {}),
    };
    for (const [name, handler] of Object.entries(handlers)) eventBus.on(name, handler);
    return () => {
      for (const [name, handler] of Object.entries(handlers)) eventBus.off(name, handler);
    };
  }, [setCockpit, withWelcome, showToast]);

  useEffect(() => {
    const handleConnected = isConnected => {
      if (isConnected && !isDemo()) showToast(translate('home.connected'), 'success', 4000);
    };
    const handleLost = () => showToast(translate('home.connectionLost'), 'error', 6000);
    eventBus.on('connectionChange', handleConnected);
    eventBus.on('deviceLost', handleLost);
    return () => {
      eventBus.off('connectionChange', handleConnected);
      eventBus.off('deviceLost', handleLost);
    };
  }, [showToast]);

  // The theme editor talks to the radio; without one it has nothing to show.
  const [wasConnected, setWasConnected] = useState(connected);
  if (wasConnected !== connected) {
    setWasConnected(connected);
    if (!connected) setShowThemeEditor(false);
  }

  const dontShowWelcomeAgain = useCallback(() => {
    try {
      window.localStorage.setItem(WELCOME_DISMISSED_KEY, 'true');
    } catch {
      // Storage blocked: it closes now and comes back next visit.
    }
    setShowWelcome(false);
  }, []);

  return {
    gallery: { open: showGallery, close: () => setShowGallery(false) },
    themeEditor: { open: showThemeEditor, close: () => setShowThemeEditor(false) },
    seek: { open: showSeek, close: () => setShowSeek(false) },
    decoder: { open: showDecoder, close: () => setShowDecoder(false) },
    scanner: { open: showScanner, close: () => setShowScanner(false), tab: scannerInitialTab, source: scannerInitialSource },
    welcome: { open: showWelcome, close: () => setShowWelcome(false), openNow: () => setShowWelcome(true), dontShowAgain: dontShowWelcomeAgain },
    cockpit: { open: showCockpit, close: closeCockpit, set: setCockpit },
  };
}
