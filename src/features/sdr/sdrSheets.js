'use client';

// App code (not a port). The RTL-SDR workspace on a phone: its
// sheets and the More sheet's "Radio tools". The sheets are views
// (viewStore: the hash names the open one, one history entry per sheet, Back
// closes it): Tune (the keypad) and Stations reuse the ATS names, Bookmarks,
// Scanner and Receiver settings are the SDR's own. The same views open the
// tablet's settings overlay and side drawer, so a rotation keeps an open
// surface open.

import { useEffect, useMemo } from 'react';
import { Binary, BookOpen, Cpu, Crosshair, FileAudio, ListMusic, Settings2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { DEFAULT_VIEW } from '@/features/controller/viewStore';
import { useRegisterMorePanels } from '@/shell/morePanelsStore';
import { isFileCaps } from './sdrFile';
import { useSdrCapabilities } from './useSdrCapabilities';
import { useDecodersAvailable } from './useDecodersAvailable';

/** The views the RTL-SDR workspace answers (the BottomBar keeps the same list). */
export const SDR_SHEETS = Object.freeze(['tune', 'bookmarks', 'stations', 'scanner', 'settings']);
// The views no wider presentation shows: the tablet's overlay and drawer and
// the desktop's rails take the others.
const PHONE_ONLY = new Set(['tune']);

/**
 * The SDR's sheets close by themselves, as the ATS ones do
 * (useSheetAutoClose), but through the workspace's guarded close
 * (useOverlayViews: a second close before the first one's Back has landed is
 * dropped; two Backs would leave the page):
 * - a view the workspace cannot show closes: on a phone without a streaming
 *   stick (the connect card, a Disconnect, a loss: the lost banner's alert
 *   must not sit in an inert page), elsewhere without the grid (the connect
 *   card; a lost stick keeps the tablet's overlay and drawer, as the desktop
 *   keeps its rails), a phone's own sheet (Tune) once the page is wider, and
 *   a view of the other family (an ATS #memory);
 * - on a phone a tune closes the open sheet (`radio:tuneStarted`: the
 *   keypad's Tune, a bookmark's or a station's Tune, Apply scene, a ⌘K tune):
 *   every tune goes back to the Radio view, as on the ATS. A tablet's
 *   overlay and drawer are non-modal and stay, like the desktop rails.
 *   Scanner actions emit nothing (a scan moves the VFO by itself), so they
 *   never close the Scanner sheet.
 * @param {{ view: string, close: (names: string[]) => void }} views useOverlayViews' view and close
 */
export function useSdrSheetAutoClose({ view, close }, { phone, streaming, showGrid }) {
  const connected = phone ? streaming : showGrid;
  useEffect(() => {
    // Tune is a phone's sheet alone (the keypad): left open by a rotation or
    // a resize to a wider presentation it shows nothing there, and a later
    // Back would only close an invisible view.
    const shown = phone || !PHONE_ONLY.has(view);
    if (view !== DEFAULT_VIEW && (!connected || !SDR_SHEETS.includes(view) || !shown)) close([view]);
  }, [connected, phone, view, close]);

  useEffect(() => {
    if (!phone) return undefined;
    const onTune = () => close(SDR_SHEETS);
    eventBus.on('radio:tuneStarted', onTune);
    return () => eventBus.off('radio:tuneStarted', onTune);
  }, [phone, close]);
}

/**
 * The More sheet's Panels section in RTL-SDR mode: headed "Radio tools",
 * the phone's way to the tools the desktop strip's Radio tools menu holds,
 * in the design's order. Registered while the workspace is mounted (from the
 * connect card on); the ATS tiles are not (ControllerView). No Share:
 * the host is desktop only.
 * - Decoders: first in the grid, only while the registry has a
 *   decoder to offer: the Output bar on its
 *   Decoders tab (`sdrOpenOutput`, like Recordings), which needs the grid.
 *   Wideband survey and Signal history: hidden until they are built,
 *   after Decoders when they come back, in that order. Their labels are the Radio tools menu's (SdrStatus.tools),
 *   except the survey's: a tile is a third of a 320 px sheet, and Polish
 *   "szerokopasmowy" is wider than one (its own shorter word,
 *   `SdrWorkspace.more.survey`, kept for then). The tiles flow, so the grid
 *   has no hole where they were.
 * - Recordings: the Output bar on its Recordings tab (`sdrOpenOutput`); the
 *   bar is part of the receiver grid, so without it (the connect card) the
 *   tile says to connect the stick first.
 * - Calibrate, Device info: the strip's dialogs (`sdrOpenTool`), which need
 *   a streaming stick; the same reason without one. Calibrate only for a
 *   source with the tool (`capabilities.tools.calibrate`, as Radio tools
 *   and ⌘K); Device info always (every source has an identity), named
 *   "File info" for a recording.
 * - Stations: the Stations sheet (`sdrOpenSidePanel`, which opens its view;
 *   EiBi and Spots, so the tab's own name), a sheet that needs a streaming
 *   stick too.
 * - Logbook: the strip's logbook dialog (`sdrOpenLogbook`), a reader that
 *   works without a stick.
 * A tile's press closes the More sheet first (MoreSheet), so focus is back on
 * More before the new surface records where to send it back.
 */
export function useSdrMoreTiles({ running, showGrid }) {
  const t = useTranslations('SdrWorkspace');
  const ts = useTranslations('SdrStatus');
  const heading = t('more.title');
  const caps = useSdrCapabilities();
  const calibrate = Boolean(caps.tools.calibrate);
  const { any: decoders } = useDecodersAvailable();
  // A recording names the same dialog "File info", as Radio tools does.
  const infoKey = isFileCaps(caps) ? 'tools.fileInfo' : 'tools.deviceInfo';
  const tiles = useMemo(() => {
    const needsStick = ts('tools.needsStick');
    const emit = (name, payload) => () => eventBus.emit(name, payload);
    const tile = (id, label, icon, onSelect, disabledReason = null) => (
      disabledReason ? { id, label, icon, onSelect, disabledReason } : { id, label, icon, onSelect }
    );
    return [
      ...(decoders ? [tile('decoders', ts('tools.decoders'), Binary, emit('sdrOpenOutput', { tab: 'decoders' }), showGrid ? null : needsStick)] : []),
      // Survey, signalHistory (hidden).
      tile('recordings', t('more.recordings'), FileAudio, emit('sdrOpenOutput', { tab: 'recordings' }), showGrid ? null : needsStick),
      ...(calibrate ? [tile('calibrate', ts('tools.calibrate'), Crosshair, emit('sdrOpenTool', { tool: 'calibrate' }), running ? null : needsStick)] : []),
      tile('deviceInfo', ts(infoKey), Cpu, emit('sdrOpenTool', { tool: 'deviceInfo' }), running ? null : needsStick),
      tile('stations', t('more.stations'), ListMusic, emit('sdrOpenSidePanel', { tab: 'stations' }), running ? null : needsStick),
      // Mounted with the settings rail: only while the grid exists.
      tile('preferences', ts('tools.preferences'), Settings2, emit('sdrOpenPreferences'), showGrid ? null : needsStick),
      tile('logbook', t('more.logbook'), BookOpen, emit('sdrOpenLogbook')),
    ];
  }, [running, showGrid, calibrate, decoders, infoKey, t, ts]);
  useRegisterMorePanels(tiles, { heading });
}
