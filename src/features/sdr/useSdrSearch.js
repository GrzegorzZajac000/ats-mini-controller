'use client';

// App code (not a port). What the RTL-SDR workspace adds to the ⌘K palette,
// the counterpart of the ATS controller's useControllerSearch:
// a tuner with the SDR syntax, the bookmarks and scenes, and the SDR tools.
// Mounted in WorkspaceBody (inside SdrMessages, from the connect card on),
// so it exists exactly where the controller page shows the receiver, and
// the palette's chunk gets the parser, the titles and the actions only
// through this registration (it imports nothing of src/sdr: pinned in
// tests/unit/sdrSearch.test.js). On a content page it registers only round
// the SDR dock (scope 'dock'): the tuner, the bookmarks and scenes,
// "Open the receiver" and the dock's shortcuts list, none of the tools that
// need the workspace's surfaces. Without a dock nothing registers there, and
// the palette offers no "Tune to".

import { Binary, Bookmark, BookOpen, Cpu, Crosshair, FileAudio, Keyboard, Layers, Radar, Radio, Settings2, SlidersHorizontal } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { parseSdrQuery, sdrFormatter } from '@/functions/sdrFormat';
import { SDR_STATUS } from '@/sdr/status';
import { VFO_MODE_LABELS } from '@/sdr/tuning';
import { setSearchTuneHandler, useRegisterSearchSource } from '@/shell/search/searchSources';
import { showOnce } from './failureToast';
import { useSdr } from './SdrProvider/SdrProvider';
import { isFileCaps } from './sdrFile';
import { useTuneGuard } from './tuneFailure';
import useReconnectLost from './useReconnectLost';
import { useSdrCapabilities } from './useSdrCapabilities';
import { useDecodersAvailable } from './useDecodersAvailable';
import { useSdrFormat } from './useSdrFormat';

// The schedule's modes (EiBi lists AM, USB, LSB) as VFO modes; anything
// else is AM, as the Stations tab tunes it.
const STATION_MODES = { AM: 'am', USB: 'usb', LSB: 'lsb' };
const SCENE_FAILURES = new Set(['busy', 'notRunning', 'rateFailed', 'tuneFailed', 'unknown', 'sceneNeedsReceiver']);

// The SDR tools as palette actions, in the Radio tools menu's order, with
// the surface each asks for (EventBus). `grid`: its listener lives in the
// workspace's grid (streaming, stopping, or lost and reconnecting), so
// without one the press says "Connect the stick first". Calibrate and
// Device info answer for themselves (SdrToolsMenu says the same), and the
// logbook is a reader, there with or without a stick. Titles: SdrStatus's
// tool names, `own` ones from SdrSearch. The site's "Keyboard shortcuts"
// lists the ATS keys: the SDR list replaces it while the workspace shows.
// `tool`: offered only when the source has that tool (capabilities.tools),
// as in Radio tools and the More sheet; `toolKeywords`: words
// that find the action only when the source has the tool they name.
// `fileKey`/`fileKeywords`: the title and words for a recording as the
// source ("File info", as Radio tools and the More sheet say).
// `decoders`: offered only while the registry has a decoder.
const TOOLS = [
  { id: 'scanner', key: 'tools.scanner', icon: Radar, event: 'sdrOpenSidePanel', payload: { tab: 'scanner' }, grid: true, keywords: ['scan', 'hits', 'activity'] },
  { id: 'decoders', key: 'tools.decoders', icon: Binary, event: 'sdrOpenOutput', payload: { tab: 'decoders' }, grid: true, decoders: true, keywords: ['decode', 'decoder'] },
  { id: 'settings', own: true, key: 'settings', icon: SlidersHorizontal, event: 'sdrOpenSettings', payload: {}, grid: true, keywords: ['source', 'gain', 'sample rate', 'audio', 'display'] },
  { id: 'recordings', own: true, key: 'recordings', icon: FileAudio, event: 'sdrOpenOutput', payload: { tab: 'recordings' }, grid: true, keywords: ['wav', 'iq', 'sigmf', 'files'] },
  { id: 'calibrate', key: 'tools.calibrate', icon: Crosshair, event: 'sdrOpenTool', payload: { tool: 'calibrate' }, tool: 'calibrate', keywords: ['ppm'] },
  { id: 'deviceInfo', key: 'tools.deviceInfo', icon: Cpu, event: 'sdrOpenTool', payload: { tool: 'deviceInfo' }, keywords: [], toolKeywords: { eeprom: 'eeprom', usbTest: 'usb test' }, fileKey: 'tools.fileInfo', fileKeywords: ['file', 'recording'] },
  { id: 'logbook', key: 'tools.logbook', icon: BookOpen, event: 'sdrOpenLogbook', keywords: ['log'] },
  // The set-once options (PreferencesDialog, mounted with the rail).
  { id: 'preferences', own: true, key: 'preferences', icon: Settings2, event: 'sdrOpenPreferences', grid: true, keywords: ['background', 'screen awake', 'wake lock', 'options'] },
  { id: 'shortcuts', key: 'tools.shortcuts', icon: Keyboard, event: 'sdrOpenShortcuts', grid: true, keywords: ['keys'], replaces: 'shell:shortcuts' },
];

// The dock's actions: the receiver page itself, and the shortcuts
// list the dock answers (`sdrOpenShortcuts`, with its note that the keys
// work on the receiver page). The grid-bound tools are not offered on a
// content page: an action that could only say "open the receiver first" is
// noise there.
const DOCK_SHORTCUTS = { id: 'shortcuts', key: 'tools.shortcuts', icon: Keyboard, event: 'sdrOpenShortcuts', keywords: ['keys'], replaces: 'shell:shortcuts' };

// The point form, found whatever the page's language.
const EN = sdrFormatter('en');

// What a search row shows of a bookmark, and what finds it besides the
// name: the frequency in MHz and kHz, the group, the tags and the notes
// (the Bookmarks tab's own search reads the same fields).
// The MHz shown is fmt.freqMhzExact ("145.500", "7.0745", de "145,500":
// three decimals, more only when the frequency has them, so a title never
// rounds what will be tuned); the keywords carry the page's form and the
// point forms, so "145,5" and "145.5" both find it in every language.
function bookmarkText(bm, fmt) {
  const sub = [`${fmt.freqMhzExact(bm.freqHz)} MHz`];
  if (bm.mode) sub.push(VFO_MODE_LABELS[bm.mode]);
  if (bm.bandwidthHz) sub.push(fmt.compactHz(bm.bandwidthHz));
  sub.push(bm.group);
  return {
    subtitle: sub.join(' · '),
    keywords: [fmt.freqMhzExact(bm.freqHz), EN.freqMhzExact(bm.freqHz), String(bm.freqHz / 1e6), String(bm.freqHz / 1e3), ...(bm.tags ?? []), bm.notes].filter(Boolean),
  };
}

// snapshotSettings() clones every bookmark on each sdrSettings (a pan, a
// zoom, any setter): the list is kept while what the rows show is the same,
// so the palette's sources change only with the bookmarks themselves.
const sameRow = (a, b) => a.id === b.id && a.name === b.name && a.freqHz === b.freqHz && a.mode === b.mode
  && a.bandwidthHz === b.bandwidthHz && a.group === b.group && a.notes === b.notes
  && (a.tags ?? []).join('\u0000') === (b.tags ?? []).join('\u0000')
  && (a.scene?.vfos?.length ?? 0) === (b.scene?.vfos?.length ?? 0);
function useStableBookmarks(bookmarks) {
  // The previous list kept in state (React's "adjust state while rendering"):
  // a new array with the same rows keeps it, a change replaces it at once.
  const [kept, setKept] = useState(bookmarks);
  const same = kept === bookmarks
    || (kept.length === bookmarks.length && bookmarks.every((bm, i) => sameRow(bm, kept[i])));
  if (!same) setKept(bookmarks);
  return same ? kept : bookmarks;
}

/**
 * Registers the SDR tuner, bookmarks and tools with the search palette
 * while the workspace (`scope: 'workspace'`, the default) or the SDR dock on
 * a content page (`scope: 'dock'`, with the router's `push`) is mounted. A frequency ("145.5 MHz nfm",
 * "162.4/12.5k") tunes the active VFO, sets the typed mode and width and is
 * remembered; a station tunes in its schedule's mode; a bookmark goes
 * through applyBookmark, a scene through applyScene (its refusals are the
 * Bookmarks tab's polite toasts). Every tune emits `radio:tuneStarted`, so
 * a phone sheet closes. Without a streaming stick a tune or a scene
 * says why in a polite toast and nothing moves (3.3.1).
 */
export default function useSdrSearch({ scope = 'workspace', push = null } = {}) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrSearch');
  const ts = useTranslations('SdrStatus');
  const tb = useTranslations('SdrBookmarks');
  const td = useTranslations('SdrDock');
  const dock = scope === 'dock';
  const { status, error, service, activeVfo, settings } = useSdr();
  const { phase } = useReconnectLost();
  const { toast: { showToast } } = useDeviceControlContext();
  const guard = useTuneGuard();
  const caps = useSdrCapabilities();
  const { any: decoders } = useDecodersAvailable();
  const { tools, maxTuneHz } = caps;
  const file = isFileCaps(caps);
  const running = status === SDR_STATUS.RUNNING && service !== null;
  const lost = status === SDR_STATUS.ERROR && error?.code === 'lost';
  // The surfaces Scanner, the settings and Recordings open exist only with
  // the workspace's grid (streaming, stopping, or lost and reconnecting).
  const grid = service !== null && (running || status === SDR_STATUS.STOPPING || phase !== null);

  // Everything the registered handlers do reads the latest state: they are
  // registered once, and the palette calls them long after.
  const latest = useRef(null);
  useLayoutEffect(() => {
    latest.current = { t, ts, tb, fmt, service, activeVfoId: activeVfo.id, running, lost, grid, showToast, guard, maxTuneHz, push };
  });

  // The tuner: parse, title, tune.
  useEffect(() => {
    const describe = entry => {
      const { t: tt, fmt: f, activeVfoId } = latest.current;
      const values = { id: activeVfoId, freq: `${f.freqMhzExact(entry.freqHz)} MHz` };
      const mode = entry.mode ? VFO_MODE_LABELS[entry.mode] : null;
      const bw = entry.bandwidthHz ? f.compactHz(entry.bandwidthHz) : null;
      if (mode && bw) return tt('tuneVfoModeBw', { ...values, mode, bw });
      if (mode) return tt('tuneVfoMode', { ...values, mode });
      if (bw) return tt('tuneVfoBw', { ...values, bw });
      return tt('tuneVfo', values);
    };
    // `entry` is the parse's result (a typed frequency); a station comes
    // without one, in the schedule's mode.
    const handler = (hz, scheduleMode, entry) => {
      const now = latest.current;
      if (!now.running) {
        showOnce(now.showToast, 'sdr-search:needsStick', now.t(now.lost ? 'needsStickLost' : 'needsStick'), 'info');
        return;
      }
      const svc = now.service;
      const vfoId = svc.getActiveVfo().id;
      const freqHz = entry ? entry.freqHz : hz;
      const mode = entry ? entry.mode : (STATION_MODES[scheduleMode] ?? 'am');
      now.guard(async () => {
        await svc.tune(vfoId, freqHz);
        // The same mode keeps the VFO's bandwidth (setVfoMode resets it);
        // a typed width goes on after the mode, which would reset it too.
        if (mode && svc.vfos.find(v => v.id === vfoId)?.mode !== mode) svc.setVfoMode(vfoId, mode);
        // Typed, and tuned (a refused tune threw above): offered again by
        // the keypad's recent list. A station is picked, not typed.
        if (entry) svc.rememberRecentTune(freqHz, svc.vfos.find(v => v.id === vfoId)?.mode ?? mode);
        if (entry?.bandwidthHz) await svc.setVfoBandwidth(vfoId, entry.bandwidthHz);
      }, vfoId, freqHz);
      eventBus.emit('radio:tuneStarted', { freqHz });
    };
    // The source's own top: a 6 GHz source reads "2400 MHz", the RTL
    // stick stops at 1766 MHz.
    const parse = query => parseSdrQuery(query, { maxHz: latest.current?.maxTuneHz });
    return setSearchTuneHandler(handler, { parse, describe });
  }, []);

  // Bookmarks and scenes, the "Bookmarks" group.
  const bookmarks = useStableBookmarks(settings.bookmarks ?? []);
  const bookmarkSource = useMemo(() => {
    const tuneBookmark = bm => {
      const now = latest.current;
      if (!now.running) {
        showOnce(now.showToast, 'sdr-search:needsStick', now.t(now.lost ? 'needsStickLost' : 'needsStick'), 'info');
        return;
      }
      const vfoId = now.service.getActiveVfo().id;
      now.guard(() => now.service.applyBookmark(bm.id), vfoId, bm.freqHz);
      eventBus.emit('radio:tuneStarted', { freqHz: bm.freqHz });
    };
    const applyScene = bm => {
      const now = latest.current;
      if (!now.running) {
        showOnce(now.showToast, 'sdr-scene-needs-running', now.tb(now.lost ? 'scene.needsRunningLost' : 'scene.needsRunning'), 'info');
        return;
      }
      const count = bm.scene?.vfos?.length ?? 0;
      // Keyed by scene and reason, as the Bookmarks tab's: the same refusal
      // repeated within 6 s stays quiet, a different one is still said.
      const refuse = reason => showOnce(
        now.showToast,
        `sdr-scene:${bm.id}:${reason}`,
        now.tb(`scene.failed.${SCENE_FAILURES.has(reason) ? reason : 'other'}`, { name: bm.name }),
      );
      now.service.applyScene(bm.id).then(result => {
        if (result?.ok) now.showToast(now.tb('scene.applied', { name: bm.name, count }), 'success', undefined, null, { live: 'polite' });
        else refuse(result?.reason ?? 'other');
      }, () => refuse('other'));
      eventBus.emit('radio:tuneStarted', {});
    };
    return {
      group: 'bookmarks',
      order: 3,
      items: bookmarks.map(bm => (bm.kind === 'scene' ? {
        id: `sdr-bookmark:${bm.id}`,
        title: bm.name,
        subtitle: t('scene', { count: bm.scene?.vfos?.length ?? 0 }),
        keywords: [bm.group, ...(bm.tags ?? []), bm.notes].filter(Boolean),
        icon: Layers,
        onSelect: () => applyScene(bm),
      } : {
        id: `sdr-bookmark:${bm.id}`,
        title: bm.name,
        ...bookmarkText(bm, fmt),
        icon: Bookmark,
        onSelect: () => tuneBookmark(bm),
      })),
    };
  }, [bookmarks, t, fmt]);
  useRegisterSearchSource('sdr:bookmarks', bookmarks.length ? bookmarkSource : null);

  // The SDR tools (TOOLS above); round the dock, its two actions.
  const actions = useMemo(() => {
    if (dock) {
      return {
        group: 'actions',
        order: 1,
        items: [
          {
            id: 'sdr-dock:open',
            title: td('openReceiver'),
            icon: Radio,
            keywords: ['receiver', 'rtl-sdr', 'sdr'],
            onSelect: () => latest.current.push?.('/'),
          },
          {
            id: `sdr-tool:${DOCK_SHORTCUTS.id}`,
            title: ts(DOCK_SHORTCUTS.key),
            icon: DOCK_SHORTCUTS.icon,
            keywords: DOCK_SHORTCUTS.keywords,
            replaces: DOCK_SHORTCUTS.replaces,
            onSelect: () => eventBus.emit(DOCK_SHORTCUTS.event),
          },
        ],
      };
    }
    const open = tool => {
      const now = latest.current;
      if (!tool.grid || now.grid) eventBus.emit(tool.event, tool.payload);
      else showOnce(now.showToast, 'sdr-search:needsGrid', now.ts('tools.needsStick'), 'info');
    };
    return {
      group: 'actions',
      order: 1,
      items: TOOLS.filter(tool => (!tool.tool || tools[tool.tool]) && (!tool.decoders || decoders)).map(tool => ({
        id: `sdr-tool:${tool.id}`,
        title: tool.own ? t(tool.key) : ts(file && tool.fileKey ? tool.fileKey : tool.key),
        icon: tool.icon,
        keywords: [
          ...tool.keywords,
          ...(file ? tool.fileKeywords ?? [] : []),
          ...Object.entries(tool.toolKeywords ?? {}).filter(([id]) => tools[id]).map(([, word]) => word),
        ],
        replaces: tool.replaces,
        onSelect: () => open(tool),
      })),
    };
  }, [dock, t, ts, td, tools, file, decoders]);
  useRegisterSearchSource('sdr:actions', actions);
}
