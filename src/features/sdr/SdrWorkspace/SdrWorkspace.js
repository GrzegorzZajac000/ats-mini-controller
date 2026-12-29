'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import useView from '@/features/controller/useView';
import { closeView, openView, readView } from '@/features/controller/viewStore';
import { getService } from '@/sdr/sdrStore';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { tabId } from '@/ui/Tabs/Tabs';
import { SDR_STATUS } from '@/sdr/status';
import cx from '@/ui/cx';
import { DEVICE_FAMILY_RTL_SDR, readDeviceFamily } from '@/shell/deviceFamilyStore';
import { resetAviationLabels } from '../stations/aviationLabels';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useSdrMoreTiles, useSdrSheetAutoClose } from '../sdrSheets';
import SdrMessages from '../SdrMessages/SdrMessages';
import SdrLoadError from '../SdrMessages/SdrLoadError';
import SdrCenterColumn from '../SdrCenterColumn/SdrCenterColumn';
import SdrConnectCard from '../SdrConnectCard/SdrConnectCard';
import SdrLostBanner from '../SdrLostBanner/SdrLostBanner';
import SdrSettingsRail, { SETTINGS_RAIL_ID, SETTINGS_SECTIONS } from '../SdrSettingsRail/SdrSettingsRail';
import { showOnce } from '../failureToast';
import useReconnectLost from '../useReconnectLost';
import SdrShortcuts from '../SdrShortcuts/SdrShortcuts';
import IqFileRequests from './IqFileRequests';
import SdrSidePanel, { SIDE_TABS } from '../SdrSidePanel/SdrSidePanel';
import { SIDE_PANEL_ID, setSidePanelOpen } from '../sidePanelStore';
import useSdrPresentation from '../useSdrPresentation';
import { takePendingSettings } from '../pendingSettings';
import useSdrNews from '../useSdrNews';
import useSdrSearch from '../useSdrSearch';
import { SettingsStrip, SideStrip } from './RailStrips';
import { useSdrFormat } from '../useSdrFormat';
import S from './SdrWorkspace.module.scss';

/**
 * The RTL-SDR receiver workspace:
 * rendered through
 * ControllerView's dashboardComponent hatch instead of the section walker,
 * because the SDR layout (settings rail + spectrum centre + tabs rail)
 * fits none of the ATS layout slots. The device switcher, site header,
 * search, footer and radio dock stay shared.
 *
 * SDR messages or engine not loaded yet → a loading status ("Loading the
 * receiver…", from the page's own Controller namespace, so it needs neither);
 * the messages chunk failed (a deploy) → an alert with Reload.
 * Not streaming → the connect card (paired sticks, failures, driver help).
 * Streaming (or stopping, or lost mid-stream with the workspace frozen) →
 * the receiver grid: on desktop three columns, as tall as the window (the
 * Output bar visible without scrolling the page), whose rails
 * collapse to 56 px strips with shortcuts, on a tablet the settings strip beside the centre
 * with the settings overlay and the side drawer over the page, on a phone the
 * centre column alone (the Radio view) with the settings and the side panel
 * as sheets over it (see "The receiver settings and the side panel by
 * presentation" below).
 */
export default function SdrWorkspace() {
  return (
    <SdrMessages fallback={<LoadingStatus />} error={<SdrLoadError />}>
      <WorkspaceBody />
    </SdrMessages>
  );
}

// A polite status, read once. Its text lives in the page's Controller
// namespace: it shows while the SDR namespaces themselves are loading.
function LoadingStatus() {
  const t = useTranslations('Controller');
  return <p role="status" className={S.loading}>{t('sdrLoading')}</p>;
}

// Where focus goes when the stick's session ends or reopens and the control
// that held it is gone (the banner, the chip menu's item, the Disconnect
// button, the connect card's button): focus has fallen to <body>, and it
// must not stay there.
//   connect card → grid (the stick opened; the card and the button that
//   was pressed are gone)                             → the frequency field
//   still the grid, running again after a Reconnect → the frequency field
//   grid → connect card (failed or closed reopen, Close the receiver,
//   Disconnect; the status passes STOPPING with the grid still up, so this
//   waits for the card itself)                       → its error action, else its first button
// Focus that is somewhere real (the chip menu's trigger, a dialog, the
// header) is left. Nothing moves on the first render, nor when the grid
// follows the loading status (the engine's chunk): a page that mounts on a
// running stick keeps the focus the page gave it.
function useFocusRescue(showGrid, phase, status, ready) {
  const was = useRef(null);
  useLayoutEffect(() => {
    const before = was.current;
    was.current = { showGrid, phase, card: ready && !showGrid };
    if (!before) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    if (!before.showGrid) {
      if (before.card && showGrid) document.querySelector('[data-sdr-freq]')?.focus();
      return;
    }
    if (showGrid) {
      if (before.phase !== null && phase === null && status === SDR_STATUS.RUNNING) {
        document.querySelector('[data-sdr-freq]')?.focus();
      }
      return;
    }
    connectCardTarget()?.focus();
  }, [showGrid, phase, status, ready]);
}

/** The connect card's error action (Retry, the driver help…), else its first button. */
function connectCardTarget() {
  const card = document.querySelector('[data-testid="sdr-connect"]');
  return card?.querySelector('[data-testid^="sdr-error-"] button, [data-testid^="sdr-error-"] a')
    ?? card?.querySelector('button:not(:disabled)')
    ?? null;
}

/**
 * The lost banner's Reconnect while the banner shows, or its "Open
 * recordings" for a source that has no Reconnect (a file or network
 * source); null without a banner (the callers go on to the connect card).
 */
function reconnectTarget() {
  const banner = document.querySelector('[data-testid="sdr-lost-banner"]');
  if (!banner) return null;
  return usable(banner.querySelector('[data-sdr-reconnect]')) ?? usable(banner.querySelector('[data-sdr-open-recordings]'));
}

/**
 * Focus that is nowhere a user can be: <body>, a removed or disabled
 * element, one in a hidden or inert subtree, except inside a dialog still
 * open there (it keeps its surface drawn and holds focus).
 */
function focusLost(element) {
  if (!(element instanceof HTMLElement) || element === document.body || !element.isConnected) return true;
  if (element.disabled === true) return true;
  return !!element.closest('[hidden], [inert]') && !element.closest('dialog[open]');
}

/**
 * Phones: the stick stopping (a loss, a Disconnect) closes the open sheet
 * and turns the BottomBar's sheet buttons off, in the same commit (both read
 * the session store). Focus that the commit leaves nowhere moves on before it
 * ends, never a frame later: off <body>, off the button that was just
 * disabled, out of the sheet that was just hidden. A loss sends it to the lost
 * banner's Reconnect (mounted in this commit), a Disconnect to the connect
 * card's error action or first button. MobileSheet's own close, a passive
 * effect after this one, then finds focus somewhere real and leaves it.
 */
function useStreamStopRescue(phone, streaming) {
  const was = useRef(streaming);
  useLayoutEffect(() => {
    const stopped = was.current && !streaming;
    was.current = streaming;
    if (!phone || !stopped || !focusLost(document.activeElement)) return;
    (reconnectTarget() ?? connectCardTarget())?.focus({ preventScroll: true });
  }, [phone, streaming]);
}

// A scan that stopped for something the user did elsewhere (tuned the scan
// VFO, moved the capture, a scene, a schedule…): news no press on the
// Scanner tab caused, so it is listened to here, mounted from the connect
// card on, never in the tab (which may be closed). One polite toast per
// reason within 6 s; the user's own Stop and a lost stick send none (the
// lost banner's alert is the message).
const SCAN_STOP_REASONS = new Set([
  'tuned', 'recentred', 'scene', 'rate', 'removed', 'schedule', 'busy', 'playback', 'disconnected', 'tuneFailed', 'profile',
]);
function useScanToasts() {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrScanner');
  const { toast: { showToast } } = useDeviceControlContext();
  useEffect(() => {
    const onStopped = ({ reason, vfoId, freqHz } = {}) => {
      const key = SCAN_STOP_REASONS.has(reason) ? reason : 'other';
      const freq = Number.isFinite(freqHz) ? fmt.freqMhz(freqHz) : '';
      showOnce(showToast, `scan:stopped:${key}`, t(`stopped.${key}`, { id: vfoId ?? '', freq }));
    };
    eventBus.on('sdrScanStopped', onStopped);
    return () => eventBus.off('sdrScanStopped', onStopped);
  }, [showToast, t, fmt]);
}

// The scan's transitions, said once each by one polite status: a start (with
// its span and channel count), a hold, a release or a resume, a pause, the
// user's own Stop. Never a progress tick or a level (useScanStatus changes on
// transitions only). A stop for any other reason is the toast's to say. A
// repeated text alternates a zero-width space, so it is heard again.
function ScanAnnouncer() {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrScanner');
  const [text, setText] = useState('');
  useEffect(() => {
    // The service replaces scanStatus only on a transition (a tick keeps
    // the same object), so comparing it is the whole rule.
    let was = getService()?.scanStatus ?? null;
    const onScan = () => {
      const service = getService();
      const status = service?.scanStatus;
      if (!status || status === was) return;
      const before = was ?? { state: 'idle', holdFreqHz: null };
      was = status;
      let next = null;
      if (status.state === 'sweeping' && before.state === 'idle') {
        next = t('announce.start', {
          from: fmt.freqMhz(status.fromHz ?? service.scan?.fromHz ?? 0),
          to: fmt.freqMhz(status.toHz ?? service.scan?.toHz ?? 0),
          count: service.scan?.channels ?? 0,
        });
      } else if (status.state === 'holding' && (before.state !== 'holding' || before.holdFreqHz !== status.holdFreqHz)) {
        next = t('announce.hold', { freq: fmt.freqMhz(status.holdFreqHz ?? 0) });
      } else if (status.state === 'sweeping' && (before.state === 'holding' || before.state === 'paused')) {
        next = t('announce.resume');
      } else if (status.state === 'paused' && before.state !== 'paused') {
        next = t('announce.paused');
      } else if (status.state === 'idle' && before.state !== 'idle' && service.scan?.reason === 'user') {
        next = t('announce.stopped');
      }
      if (next !== null) setText(previous => (previous === next ? `${next}\u200b` : next));
    };
    eventBus.on('sdrScan', onScan);
    return () => eventBus.off('sdrScan', onScan);
  }, [t, fmt]);
  return <VisuallyHidden role="status" data-testid="sdr-scan-status">{text}</VisuallyHidden>;
}

// ── The receiver settings and the side panel by presentation ──
//
//   desktop  the 280 px rail | the centre | the 340 px panel; a collapsed
//            side is its 56 px strip, whose shortcuts reopen it at a section
//            or tab. Open or collapsed is local state, remembered below.
//   tablet   the 56 px strip | the centre; the rail is a non-modal overlay
//            beside the strip (the view `settings`) and the panel a
//            non-modal drawer from the end edge (the views `bookmarks`,
//            `stations`, `scanner`): Back closes them, one replaces the
//            other, a rotation to a phone keeps them open as its sheets.
//   phone    the centre column is the page (the Radio view); the rail is
//            the modal sheet "Receiver settings" (the view `settings`) and
//            the panel the sheets Bookmarks, Stations and Scanner (their
//            views), opened only while the stick streams. Each sits
//            in a MobileSheet, which is `display: contents` above 640 px.
// The rail and the panel are the same elements in every presentation and
// whether open, closed or collapsed (`hidden`, never unmounted): a
// remounted Source body would cancel a running filter measurement, and the
// Scanner tab's typed range would be lost. A phone's open state comes from
// the views alone, never from what a desktop collapsed.

const SECTION_IDS = SETTINGS_SECTIONS.map(section => section.id);
const SETTINGS_STRIP = '[data-testid="sdr-settings-strip"]';
const SIDE_STRIP = '[data-testid="sdr-side-strip"]';
// The tablet's drawer button, in the status strip.
const SIDE_TOGGLE = '[data-testid="sdr-side-toggle"]';

// The desktop rails' open state and the side panel's tab outlive the
// workspace's remount (the language switch remounts the [locale] layout), as
// ScannerTab's view does. Leaving RTL-SDR for the ATS family forgets them:
// the family has changed by the time the workspace unmounts.
// The settings rail starts open, the side panel collapsed to its strip
// (the spectrum gets the room first); a later choice is remembered.
const REMEMBERED_DEFAULTS = Object.freeze({ left: true, right: false, tab: 'bookmarks' });
const remembered = { ...REMEMBERED_DEFAULTS };
function useRemembered(key) {
  const [value, setValue] = useState(remembered[key]);
  // Stable: the event subscriptions call it.
  const choose = useCallback(next => {
    remembered[key] = next;
    setValue(next);
  }, [key]);
  return [value, choose];
}
function useForgetOnLeave() {
  useEffect(() => () => {
    if (readDeviceFamily() !== DEVICE_FAMILY_RTL_SDR) {
      Object.assign(remembered, REMEMBERED_DEFAULTS);
      // The aviation labels are the RTL-SDR session's.
      resetAviationLabels();
    }
  }, []);
}

// The tablet's overlay and drawer are views. Closing one goes Back through
// the history, which lands a moment later: an open asked for meanwhile (a
// press on the drawer button closes the overlay as an outside press first,
// then its click opens the drawer) waits for it, or the Back would undo it;
// and a second close before it lands would go Back twice, off the page.
function useOverlayViews() {
  const view = useView();
  const pending = useRef({ from: null, then: null, timer: 0 });
  const settle = useCallback(() => {
    const p = pending.current;
    clearTimeout(p.timer);
    const then = p.then;
    Object.assign(p, { from: null, then: null, timer: 0 });
    if (then && readView() !== then) openView(then);
  }, []);
  useEffect(() => {
    if (pending.current.from !== null && view !== pending.current.from) settle();
  }, [view, settle]);
  useEffect(() => {
    const p = pending.current;
    return () => clearTimeout(p.timer);
  }, []);
  const open = useCallback(next => {
    if (pending.current.from !== null) {
      pending.current.then = next;
      return;
    }
    openView(next);
  }, []);
  const close = useCallback(names => {
    const p = pending.current;
    if (p.from !== null) {
      p.then = null;
      return;
    }
    const current = readView();
    if (!names.includes(current)) return;
    p.from = current;
    // A Back that never changes the view must not hold every later open.
    p.timer = setTimeout(settle, 1000);
    closeView();
  }, [settle]);
  return { view, open, close };
}

/** Which surface a focused element belongs to, and which of its controls. */
function zoneOf(element) {
  if (!element?.closest) return null;
  if (element.closest(SETTINGS_STRIP)) {
    return { zone: 'leftStrip', key: element.closest('[data-sdr-rail-section]')?.getAttribute('data-sdr-rail-section') ?? 'toggle' };
  }
  if (element.closest(SIDE_STRIP)) {
    return { zone: 'rightStrip', key: element.closest('[data-sdr-side-tab]')?.getAttribute('data-sdr-side-tab') ?? 'toggle' };
  }
  if (element.closest(`#${SETTINGS_RAIL_ID}`)) return { zone: 'rail' };
  if (element.closest(`#${SIDE_PANEL_ID}`)) return { zone: 'panel' };
  return null;
}

const visible = element => (element instanceof HTMLElement && element.isConnected && !element.closest('[hidden]') ? element : null);
// Visible and able to take focus: not disabled, not inert, drawn (a control
// a media query hides, such as the BottomBar from 640 px, is not).
const usable = element => (visible(element) && !element.disabled && !element.closest('[inert]')
  && element.checkVisibility?.() !== false ? element : null);

/** The control that takes over the drawer's job when it is gone: the status strip's drawer button, else the frequency field. */
function sideFallback() {
  return visible(document.querySelector(SIDE_TOGGLE)) ?? visible(document.querySelector('[data-sdr-freq]'));
}

/**
 * Where focus goes when the control that held it went away with its surface
 * or strip. On a phone the surfaces are sheets and there are no strips: back
 * to the control that opened the sheet (`opener`), else, while the stick is
 * lost, Reconnect, else the Radio view's way back to the settings or its
 * frequency field.
 */
function rescueTarget(where, phone = false, opener = null) {
  if (phone) {
    if (where?.zone !== 'rail' && where?.zone !== 'panel') return null;
    return usable(opener)
      ?? reconnectTarget()
      ?? (where.zone === 'rail' ? usable(document.querySelector('[data-sdr-open-settings]')) : null)
      ?? usable(document.querySelector('[data-sdr-freq]'));
  }
  const rail = document.getElementById(SETTINGS_RAIL_ID);
  const panel = document.getElementById(SIDE_PANEL_ID);
  switch (where?.zone) {
    case 'leftStrip':
      return visible(where.key === 'toggle'
        ? rail?.querySelector('[data-sdr-rail-collapse]')
        : rail?.querySelector(`[data-sdr-rail-trigger="${where.key}"]`))
        ?? visible(document.querySelector('[data-sdr-freq]'));
    case 'rightStrip':
      return visible(where.key === 'toggle'
        ? panel?.querySelector('[data-sdr-panel-toggle]')
        : document.getElementById(tabId('sdr-side', where.key)))
        ?? sideFallback();
    case 'rail':
      return visible(document.querySelector(`${SETTINGS_STRIP} [data-sdr-rail-expand]`)) ?? visible(document.querySelector('[data-sdr-freq]'));
    case 'panel':
      return visible(document.querySelector(`${SIDE_STRIP} [data-sdr-rail-expand]`)) ?? sideFallback();
    default:
      return null;
  }
}

/**
 * The workspace's own focus rescue for its surfaces (the useFocusRescue rule
 * extended to the strips and the hidden rail and panel): a collapse hides
 * the button that was pressed, an expand removes the strip whose button was
 * pressed, a resize hides a surface or a strip under focus. Focus goes to
 * the control that took the job: the strip's toggle for a collapsed rail,
 * the rail's collapse button or the section's trigger for a strip's toggle
 * or shortcut, the drawer button for a closed drawer. Focus that is
 * somewhere real is left alone. Returns the grid's onFocus (it notes where
 * focus was, for the case it has already fallen to <body>).
 */
function useSurfaceFocusRescue(state, openers) {
  const last = useRef(null);
  const was = useRef(state);
  useLayoutEffect(() => {
    const before = was.current;
    was.current = state;
    const active = document.activeElement;
    const onBody = !active || active === document.body;
    // A dialog still open inside a hidden surface keeps it drawn and holds
    // focus; its own close is useDialogCloseRescue's.
    if (!onBody && (!active.closest('[hidden]') || active.closest('dialog[open]'))) return;
    let where = onBody ? last.current : zoneOf(active);
    if (onBody) {
      // From <body> only right after the surface or strip that held focus went away.
      const gone = {
        leftStrip: before.leftStrip && !state.leftStrip,
        rightStrip: before.rightStrip && !state.rightStrip,
        rail: before.rail && !state.rail,
        panel: before.panel && !state.panel,
      };
      if (!where || !gone[where.zone]) where = null;
    }
    const phone = state.presentation === 'phone';
    const opener = where?.zone === 'rail' ? openers.settings.current : where?.zone === 'panel' ? openers.side.current : null;
    rescueTarget(where, phone, opener)?.focus({ preventScroll: true });
  });
  return useCallback(event => {
    last.current = zoneOf(event.target);
  }, []);
}

/**
 * A dialog of the rail or the panel (the filter measurement, the bookmark
 * editor, the import) can outlive its surface: Back or a resize hides the
 * surface while the dialog is open (CSS keeps a surface with an open dialog
 * drawn). When the dialog then closes, its own close puts focus back on its
 * opener, inside the now hidden surface, which no browser can focus: focus
 * falls to <body>, and no render of the workspace follows to rescue it. So
 * the surfaces are watched: a dialog closing (the `close` event, captured:
 * it does not bubble) or removed while open (a dialog unmounted by its
 * owner's state sends no `close`) inside a hidden surface hands focus, a
 * frame later, to the surface's opener, else its strip toggle or fallback.
 */
function useDialogCloseRescue(active, settingsOpener, sideOpener, phone) {
  const phoneRef = useRef(phone);
  useLayoutEffect(() => {
    phoneRef.current = phone;
  });
  useEffect(() => {
    if (!active) return undefined;
    const surfaces = [document.getElementById(SETTINGS_RAIL_ID), document.getElementById(SIDE_PANEL_ID)].filter(Boolean);
    let frame = 0;
    const rescue = surface => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!surface.hidden) return;
        const focused = document.activeElement;
        const lost = !focused || focused === document.body
          || (surface.contains(focused) && !focused.closest('dialog[open]'));
        if (!lost) return;
        const rail = surface.id === SETTINGS_RAIL_ID;
        const opener = usable((rail ? settingsOpener : sideOpener).current);
        const where = { zone: rail ? 'rail' : 'panel' };
        (opener && !surface.contains(opener) ? opener : rescueTarget(where, phoneRef.current))?.focus({ preventScroll: true });
      });
    };
    const onClose = event => {
      const surface = surfaces.find(s => s.contains(event.target));
      if (surface?.hidden) rescue(surface);
    };
    const hasDialog = node => node.nodeName === 'DIALOG' || !!node.querySelector?.('dialog');
    const observers = surfaces.map(surface => {
      const observer = new MutationObserver(records => {
        if (surface.hidden && records.some(record => [...record.removedNodes].some(hasDialog))) rescue(surface);
      });
      observer.observe(surface, { childList: true, subtree: true });
      return observer;
    });
    for (const surface of surfaces) surface.addEventListener('close', onClose, true);
    return () => {
      cancelAnimationFrame(frame);
      for (const observer of observers) observer.disconnect();
      for (const surface of surfaces) surface.removeEventListener('close', onClose, true);
    };
  }, [active, settingsOpener, sideOpener]);
}

/**
 * Desktop has no overlay views: a view a tablet left behind (the drawer open
 * on Scanner, then the window widened; a rotation from a phone's sheet) or a
 * link's hash becomes the desktop's own state, the rail open (its open
 * section is the overlay's: the same element) or the panel on that tab, and
 * the view closes the way every view closes (viewStore's closeView, through
 * useOverlayViews' guard): Back over the history entry the app pushed for it,
 * so the next Back is a real step and not a press that only drops a leftover
 * entry; a link's or a reload's hash, which has no entry of the app's own, is
 * replaced.
 */
function useDesktopTakesViews(desktop, view, close, { setLeftOpen, setRightOpen, setSideTab }) {
  useEffect(() => {
    if (!desktop) return;
    if (view === 'settings') setLeftOpen(true);
    else if (SIDE_TABS.includes(view)) {
      setRightOpen(true);
      setSideTab(view);
    } else return;
    close([view]);
  }, [desktop, view, close, setLeftOpen, setRightOpen, setSideTab]);
}

/**
 * The control that opened a phone sheet, noted when the sheet opens: the
 * BottomBar opens its sheets through the view itself, so no press of the
 * workspace's records it. Focus inside the surface (a rotation from a
 * tablet's open drawer) keeps the opener noted before.
 */
function useNoteSheetOpener(open, openerRef, surfaceId) {
  const was = useRef(open);
  useLayoutEffect(() => {
    const opened = open && !was.current;
    was.current = open;
    if (!opened) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && !document.getElementById(surfaceId)?.contains(active)) {
      openerRef.current = active;
    }
  }, [open, openerRef, surfaceId]);
}

function WorkspaceBody() {
  const { status, ready } = useSdr();
  const { loss, phase } = useReconnectLost();
  const presentation = useSdrPresentation();
  const tablet = presentation === 'tablet';
  const desktop = presentation === 'desktop';
  const phone = presentation === 'phone';
  // The tablet's overlays and the phone's sheets are views; the desktop's
  // rails are local state.
  const viewBased = !desktop;
  const streaming = status === SDR_STATUS.RUNNING;
  const [leftOpen, setLeftOpen] = useRemembered('left');
  const [rightOpen, setRightOpen] = useRemembered('right');
  // The side panel's tab lives here, so collapsing and reopening the panel
  // (or the grid giving way to the connect card and back) keeps it.
  const [sideTab, setSideTab] = useRemembered('tab');
  useForgetOnLeave();
  const views = useOverlayViews();
  // The news nobody pressed for (an HF re-centre, recording auto-stops,
  // an IQ file that will not play): shared with the content pages' dock.
  useSdrNews();
  useScanToasts();
  // `phase` also covers the reopen after Reconnect (STARTING with a loss
  // remembered): the grid, the banner and the open Output tab stay put
  // instead of giving way to the connect card for the ~0.6 s it takes.
  const showGrid = ready && (status === SDR_STATUS.RUNNING
    || status === SDR_STATUS.STOPPING
    || phase !== null);
  useFocusRescue(showGrid, phase, status, ready);
  useSdrSheetAutoClose(views, { phone, streaming, showGrid });
  useStreamStopRescue(phone, streaming);
  useSdrMoreTiles({ running: streaming, showGrid });
  useSdrSearch();

  const settingsOverlay = tablet && views.view === 'settings';
  const drawer = tablet && SIDE_TABS.includes(views.view);
  // A phone's sheets need a streaming stick: lost or reopening, none
  // shows, whatever the hash says.
  const settingsSheet = phone && streaming && views.view === 'settings';
  const sideSheet = phone && streaming && SIDE_TABS.includes(views.view);
  const railOpen = tablet ? settingsOverlay : phone ? settingsSheet : leftOpen;
  const panelOpen = tablet ? drawer : phone ? sideSheet : rightOpen;
  // The drawer's and the side sheet's tab is their view.
  const viewTab = drawer || sideSheet;
  const shownTab = viewTab ? views.view : sideTab;
  const leftStrip = tablet || (desktop && !leftOpen);
  const rightStrip = desktop && !rightOpen;
  // Where an open request may go: a tablet's overlay needs the grid, a
  // phone's sheet a streaming stick.
  const canOpenView = phone ? streaming : showGrid;

  // The controls that opened the overlay and the drawer (Escape puts
  // focus back there). Pressed strip buttons come along; an event takes
  // whatever had focus, and focus inside the surface being replaced hands
  // over that surface's opener.
  const settingsOpener = useRef(null);
  const sideOpener = useRef(null);
  useNoteSheetOpener(settingsSheet, settingsOpener, SETTINGS_RAIL_ID);
  useNoteSheetOpener(sideSheet, sideOpener, SIDE_PANEL_ID);
  const openerFrom = button => {
    if (button) return button;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active === document.body) return null;
    if (document.getElementById(SETTINGS_RAIL_ID)?.contains(active)) return settingsOpener.current;
    if (document.getElementById(SIDE_PANEL_ID)?.contains(active)) return sideOpener.current;
    return active;
  };

  // Requests that move focus once their surface shows: a section's trigger
  // (the rail does it, `section`), a side tab (here).
  const [railRequest, setRailRequest] = useState(null);
  const [tabRequest, setTabRequest] = useState(null);
  const focusedTab = useRef(null);
  useEffect(() => {
    if (!tabRequest || !panelOpen || focusedTab.current === tabRequest) return;
    focusedTab.current = tabRequest;
    document.getElementById(tabId('sdr-side', tabRequest.tab))?.focus();
  }, [tabRequest, panelOpen]);

  // On a phone the sheet itself takes focus (MobileSheet): a section or a
  // tab asked for is only selected.
  const openSettings = (section, button = null) => {
    if (viewBased) {
      if (!canOpenView) return;
      settingsOpener.current = openerFrom(button);
      views.open('settings');
    } else {
      setLeftOpen(true);
    }
    const id = SECTION_IDS.includes(section) ? section : null;
    setRailRequest(r => ({ id, n: (r?.n ?? 0) + 1 }));
  };
  const toggleSettings = button => {
    if (!viewBased) setLeftOpen(true);
    else if (railOpen) views.close(['settings']);
    else openSettings(null, button);
  };
  const collapseSettings = () => {
    if (viewBased) views.close(['settings']);
    else setLeftOpen(false);
  };
  const openSide = (tab, button = null) => {
    if (!SIDE_TABS.includes(tab)) return;
    if (viewBased) {
      if (!canOpenView) return;
      sideOpener.current = openerFrom(button);
      views.open(tab);
    } else {
      setRightOpen(true);
    }
    setSideTab(tab);
    if (!phone) setTabRequest(r => ({ tab, n: (r?.n ?? 0) + 1 }));
  };
  // The tablet's drawer button: open the drawer on its tab, focus in it
  // (Escape is then the drawer's). On desktop, the collapsed panel's strip
  // toggle: the panel opens and the rescue puts focus on its collapse button,
  // the button that took the toggle's job. A phone's sheets the same way as
  // the tablet's drawer.
  const toggleSide = (open, button = null) => {
    const isOpen = viewBased ? viewTab : rightOpen;
    const next = open ?? !isOpen;
    if (next === isOpen) return;
    if (viewBased) {
      if (next) openSide(sideTab, button);
      else views.close(SIDE_TABS);
      return;
    }
    setRightOpen(next);
  };
  const collapseSide = () => {
    if (viewBased) views.close(SIDE_TABS);
    else setRightOpen(false);
  };
  const changeTab = tab => {
    setSideTab(tab);
    if (viewTab) views.open(tab);
  };

  // The drawer's and the side sheet's tab follows its view (a Back, a link,
  // the BottomBar, a rotation), and stays the panel's tab after it closes.
  useEffect(() => {
    if (viewTab && views.view !== sideTab) setSideTab(views.view);
  }, [viewTab, views.view, sideTab, setSideTab]);

  // News for the status strip's drawer button, which lives outside.
  useEffect(() => {
    setSidePanelOpen(showGrid && panelOpen);
  }, [showGrid, panelOpen]);
  useEffect(() => () => setSidePanelOpen(false), []);

  // Requests from anywhere: the S key and Radio tools ask for the Scanner,
  // ⌘K and the phone's Radio view for the settings, the status strip's
  // drawer button toggles the drawer. Read through a ref: subscribed once.
  const actions = useRef(null);
  useLayoutEffect(() => {
    actions.current = { openSettings, openSide, toggleSide };
  });
  useEffect(() => {
    const onSettings = payload => actions.current.openSettings(payload?.section ?? null);
    const onSide = payload => actions.current.openSide(payload?.tab);
    const onToggle = payload => actions.current.toggleSide(typeof payload?.open === 'boolean' ? payload.open : undefined);
    eventBus.on('sdrOpenSettings', onSettings);
    eventBus.on('sdrOpenSidePanel', onSide);
    eventBus.on('sdrToggleSidePanel', onToggle);
    return () => {
      eventBus.off('sdrOpenSettings', onSettings);
      eventBus.off('sdrOpenSidePanel', onSide);
      eventBus.off('sdrToggleSidePanel', onToggle);
    };
  }, []);

  // A request left by a content page (the dock's overload link):
  // the settings at its section, once, when the grid is there.
  // After the subscription above, so the request finds its listener.
  useEffect(() => {
    if (!showGrid) return;
    const section = takePendingSettings();
    if (section) eventBus.emit('sdrOpenSettings', { section });
  }, [showGrid]);

  const noteFocus = useSurfaceFocusRescue(
    { leftStrip, rightStrip, rail: railOpen, panel: panelOpen, presentation },
    { settings: settingsOpener, side: sideOpener },
  );
  useDialogCloseRescue(showGrid, settingsOpener, sideOpener, phone);
  useDesktopTakesViews(desktop, views.view, views.close, { setLeftOpen, setRightOpen, setSideTab });

  // The engine arrives in a lazy chunk (sdrStore.js). This module's own
  // chunk carries it too, so the wait is a frame or two at most; until
  // then nothing here may touch the service.
  if (!ready) {
    return <LoadingStatus />;
  }

  if (!showGrid) {
    return <SdrConnectCard />;
  }

  const lost = phase !== null;
  const settingsDismiss = tablet ? {
    onClose: () => views.close(['settings']),
    openerRef: settingsOpener,
    fallback: () => visible(document.querySelector(`${SETTINGS_STRIP} [data-sdr-rail-expand]`)),
    exempt: target => !!target.closest(SETTINGS_STRIP),
  } : null;
  const sideDismiss = tablet ? {
    onClose: () => views.close(SIDE_TABS),
    openerRef: sideOpener,
    fallback: sideFallback,
    exempt: target => !!target.closest(SIDE_TOGGLE),
  } : null;

  return (
    <div
      className={cx(S.grid, desktop && S.fitViewport)}
      data-testid="sdr-workspace"
      data-lost={lost || undefined}
      data-presentation={presentation}
      onFocus={noteFocus}
    >
      {lost && <SdrLostBanner key={loss?.at ?? 'lost'} />}
      {/* The rail and its strip share one cell: the strip shows for a
          collapsed rail and on tablets, where the rail floats beside it. */}
      <div className={cx(S.start, desktop && S.oneScroll)}>
        {leftStrip ? (
          <SettingsStrip expanded={railOpen} onToggle={toggleSettings} onSection={openSettings} />
        ) : null}
        <SdrSettingsRail
          presentation={phone ? 'sheet' : tablet ? 'overlay' : 'rail'}
          open={railOpen}
          section={railRequest}
          onCollapse={phone ? null : collapseSettings}
          dismiss={settingsDismiss}
        />
      </div>
      <SdrCenterColumn frozen={lost} />
      <SdrShortcuts />
      <ScanAnnouncer />
      <IqFileRequests />
      <div className={cx(S.end, desktop && S.oneScroll)}>
        {rightStrip ? (
          <SideStrip expanded={false} onToggle={() => toggleSide(true)} onTab={openSide} />
        ) : null}
        <SdrSidePanel
          presentation={phone ? 'sheet' : tablet ? 'drawer' : 'panel'}
          open={panelOpen}
          tab={shownTab}
          onTabChange={changeTab}
          onCollapse={phone ? null : collapseSide}
          dismiss={sideDismiss}
        />
      </div>
    </div>
  );
}
