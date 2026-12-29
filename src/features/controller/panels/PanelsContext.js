'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import eventBus from '@/class/EventBus';
import { track } from '@/analytics/track';

// Which side panel (Propagation, Audio, Logbook, Terminal) is open: at most
// one, as the design asks. State and actions are separate contexts so the
// toggle buttons, which only need actions and their own `open` flag, do not
// re-render with every unrelated consumer.
//
// A panel can register an `onOpen` callback. It runs INSIDE open(), which is
// called from the click that opened the panel, so work that needs that user
// gesture (the geolocation prompt the Propagation and Logbook panels ask for
// on first open) still has it, whichever button opened the panel.
//
// EventBus 'panel:open' (payload: panel id) opens one from outside React
// (keyboard shortcuts, the command palette).

export const PANEL_IDS = Object.freeze(['propagation', 'audio', 'logbook', 'terminal']);

const PanelsStateContext = createContext(null);
const PanelsActionsContext = createContext(null);
const PanelsAvailableContext = createContext(PANEL_IDS);

// `available`: the panels this device has (its dashboard declares them); the
// toggles and the More sheet offer only those.
export function PanelsProvider({ children, initial = null, available = PANEL_IDS }) {
  const [openPanel, setOpenPanel] = useState(initial);
  const openRef = useRef(openPanel);
  const handlers = useRef(new Map());

  useEffect(() => {
    openRef.current = openPanel;
  }, [openPanel]);

  const availableRef = useRef(available);
  useEffect(() => {
    availableRef.current = available;
  }, [available]);

  const open = useCallback(id => {
    if (!availableRef.current.includes(id)) return;
    if (openRef.current !== id) {
      track('feature_use', { feature: id });
      handlers.current.get(id)?.();
    }
    openRef.current = id;
    setOpenPanel(id);
  }, []);
  const close = useCallback(() => {
    openRef.current = null;
    setOpenPanel(null);
  }, []);
  const toggle = useCallback(id => {
    if (openRef.current === id) close();
    else open(id);
  }, [open, close]);
  const registerOnOpen = useCallback((id, fn) => {
    handlers.current.set(id, fn);
    return () => {
      if (handlers.current.get(id) === fn) handlers.current.delete(id);
    };
  }, []);

  useEffect(() => {
    eventBus.on('panel:open', open);
    return () => eventBus.off('panel:open', open);
  }, [open]);

  const actions = useMemo(() => ({ open, close, toggle, registerOnOpen }), [open, close, toggle, registerOnOpen]);
  return (
    <PanelsAvailableContext.Provider value={available}>
      <PanelsActionsContext.Provider value={actions}>
        <PanelsStateContext.Provider value={openPanel}>{children}</PanelsStateContext.Provider>
      </PanelsActionsContext.Provider>
    </PanelsAvailableContext.Provider>
  );
}

/** Panel ids this device offers. */
export function useAvailablePanels() {
  return useContext(PanelsAvailableContext);
}

/** The id of the open panel, or null. */
export function useOpenPanel() {
  return useContext(PanelsStateContext);
}

export function usePanelActions() {
  const ctx = useContext(PanelsActionsContext);
  if (!ctx) throw new Error('usePanelActions must be used within a PanelsProvider');
  return ctx;
}

/** DOM ids linking a panel's toggles (aria-controls) to the panel. */
export const panelDomId = id => `side-panel-${id}`;
