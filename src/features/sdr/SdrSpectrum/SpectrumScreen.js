'use client';

import { Bookmark as BookmarkIcon, ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import eventBus from '@/class/EventBus';
import useMediaQuery from '@/hooks/useMediaQuery';
import { formatFreqGrouped } from '@/functions/sdrFormat';
import { segmentsInView } from '@/sdr/bandplan';
import { useScanView } from './useScanView';
import { bandLabel } from '../SdrCenterColumn/BandPlanList';
import {
  PASSBAND_WHEEL_STEP_HZ,
  createAxisLock,
  createWheelAccumulator,
  panByPixels,
  passbandShiftApplies,
  stepBandwidth,
  wheelPixels,
  zoomAround,
} from '@/sdr/spectrumGestures';
import { TAP_SLOP_PX, createTouchRecognizer } from '@/sdr/touchGestures';
import {
  COLOUR_MAP_STOPS,
  DB_BOTTOM_MAX,
  DB_BOTTOM_MIN,
  DB_RANGE_MIN_SPAN,
  DB_TOP_MAX,
  DB_TOP_MIN,
  VIEW_MIN_WIDTH_HZ,
  vfoColourToken,
} from '@/sdr/tuning';
import {
  channelPowerDb,
  dbTicks,
  freqTicks,
  freqToBin,
  freqToX,
  timeTicks,
} from '@/sdr/spectrumView';
import { createRowMeta } from '@/sdr/display/waterfallRows';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useTuneGuard } from '../tuneFailure';
import { useSdrPresentation } from '../useSdrPresentation';
import { getWaterfallMarks } from '../waterfallMarks';
import useDbRange from './useDbRange';
import DbRange from './DbRange';
import SpectrumActions from './SpectrumActions';
import SpectrumCanvas from './SpectrumCanvas';
import SpectrumSplit from './SpectrumSplit';
import VfoFlags, { SquelchLine } from './VfoFlags';
import AirportLabels from './AirportLabels';
import WaterfallCanvas from './WaterfallCanvas';
import ZoomScrollbar from './ZoomScrollbar';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { useSdrFormat } from '../useSdrFormat';
import { fileClock, fileStartMs, useFileSession } from '../sdrFile';
import S from './SpectrumScreen.module.scss';

const EDGE_PX = 7;
// A passband's edges drag its width only when it is at least this wide on
// screen: narrower, a press near it would change the width by accident;
// the tip says to zoom in (Ctrl+wheel, ↑/↓ and the select still change it).
const PASSBAND_EDGE_MIN_PX = 24;
// A click this close to a mark on the waterfall tunes to the mark.
const MARK_REACH_PX = 8;
const DRAG_THROTTLE_MS = 40;
// Shift+←/→ on the focused spectrum pans by a tenth of the view, as the
// zoom scrollbar's arrows do.
const KEY_PAN_FRACTION = 10;
// What `@include touch` styles for (src/styles/_breakpoints.scss): the
// spectrum's description adds the touch gestures there.
const COARSE_POINTER_QUERY = '(pointer: coarse)';
// A touch long press may raise a contextmenu event as the hold ends (or a
// moment after, on a busy page), and some browsers' contextmenu carries no
// pointerType: within this long after a touch it is the touch's, and the
// recogniser's long press is the only one.
const TOUCH_CONTEXT_MENU_MS = 800;
const NO_LONG_PRESS = () => {};
// A touch on a VFO's passband hits it across at least this much (WCAG
// 2.5.8): an NFM passband is a few pixels wide on a phone.
const PASSBAND_TOUCH_MIN_PX = 24;
// A pointer event's timeStamp is on performance.now()'s clock in a browser:
// a sample is timed by when the finger moved, not by when a busy main
// thread got round to it (the fake stick's DSP shares that thread), so a
// tap or a hold is judged by the finger. A stamp off that clock (jsdom's
// are wall-clock ms) or from the future falls back to now.
const SAMPLE_STAMP_MAX_AGE_MS = 10_000;
// The actions menu opened from the keyboard (ContextMenu, Shift+F10) sits
// this far under the top of the spectrum, at the active VFO's x.
const KEY_ACTIONS_INSET_PX = 8;
// Chromium follows a touch's lift with mousedown, mouseup and click where
// the finger was, a long press's lift too (measured in the phone e2e: all
// three within 2 ms of the pointerup, the click on whatever lay under the
// finger). After a long press what lies under it is the menu it opened, so
// the lift's mouse events are swallowed: only real presses (detail > 0, so
// never a keyboard's or assistive tech's click) within LIFT_REACH_PX of
// where the finger was, while it is down (at most LIFT_HOLD_MAX_MS) and
// after the lift until its click, a new press, or LIFT_GUARD_MS.
const LIFT_GUARD_MS = 400;
const LIFT_HOLD_MAX_MS = 5000;
const LIFT_REACH_PX = 2 * TAP_SLOP_PX;
const LIFT_EVENTS = ['mousedown', 'mouseup', 'click'];
// The waterfall's row ring starts this tall; WaterfallCanvas sizes it to
// the canvas on its first frame.
const ROW_META_START = 1024;
// The clock ruler: ticks at least this far apart, none closer than
// half a label to the top or bottom of the row (a label there was cut).
const TIME_TICK_GAP_PX = 96;
const TIME_EDGE_PX = 8;
// A band-plan label shows only when its segment holds it with this much to
// spare ("SSB & C…", "R…" at a full span); the name stays in the
// segment's tip and in the band plan list.
const BAND_LABEL_PAD_PX = 8;
// The waterfall readout turns to the pointer's other side this close to the
// canvas's end or bottom (about its size: "145.6250 MHz", "12:10:42 UTC · 14 s ago").
const WATER_TIP_ROOM_X = 220;
const WATER_TIP_ROOM_Y = 64;
const MAC_CTRL_CLICK = event => event.ctrlKey && document.documentElement.dataset.platform === 'apple';

/** 12:10:42 (UTC, 24 h) for a wall time in ms. */
function utcClock(atMs) {
  return new Date(atMs).toISOString().slice(11, 19);
}

/**
 * The waterfall's clock ruler: UTC clock times at the ticks
 * timeTicks spaces out, each the time of the row it sits on (from the row
 * metadata, so a frozen or slowed waterfall is labelled truthfully), none
 * at the very top edge and none on rows never drawn. Its own component and
 * its own 1 s clock: the labels change once a second, and only it renders
 * for them (only when a label actually changed). With a recording as the
 * source (`file`) a row that carries a file time is labelled with
 * it: the recording's UTC time when it names its start (`fileStart`), else
 * the place in the file ("1:23").
 */
const TimeAxis = memo(function TimeAxis({ rowMeta, rowsPerSec, show, file = false, fileStart = null }) {
  const ref = useRef(null);
  const [height, setHeight] = useState(0);
  const [labels, setLabels] = useState([]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => setHeight(el.getBoundingClientRect().height || el.clientHeight || 0);
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    return () => resize.disconnect();
  }, []);
  useEffect(() => {
    if (!show || !(height > 0)) return undefined;
    const read = () => {
      const { ticks } = timeTicks(rowsPerSec, height, TIME_TICK_GAP_PX, { edgePx: TIME_EDGE_PX });
      // A waterfall too short for one tick at the gap still says when it is:
      // one label at mid-height.
      const at = ticks.length > 0 ? ticks.map(tick => tick.y) : [Math.round(height / 2)];
      const next = [];
      for (const y of at) {
        const row = rowMeta.rowAt(y);
        if (!row) continue;
        if (file && row.fileMs !== null) {
          const at = fileClock(row.fileMs, fileStart);
          next.push({ y, text: at.time ?? at.place });
        } else next.push({ y, text: utcClock(row.atMs) });
      }
      setLabels(prev => (prev.length === next.length && prev.every((l, i) => l.y === next[i].y && l.text === next[i].text) ? prev : next));
    };
    read();
    const timer = setInterval(read, 1000);
    return () => clearInterval(timer);
  }, [rowMeta, rowsPerSec, height, show, file, fileStart]);
  return (
    <div ref={ref} className={S.timeAxis} aria-hidden="true" data-testid="sdr-time-axis">
      {show && labels.map(label => (
        <span key={label.y} className={S.timeTick} style={{ top: label.y }} data-time-tick="">
          {label.text}
        </span>
      ))}
    </div>
  );
});

const SAME_HOVER_KEYS = ['x', 'y', 'flipX', 'flipY', 'freqHz', 'atMs', 'ago', 'fileMs'];
const sameHover = (a, b) => (a === b) || (a !== null && b !== null
  && SAME_HOVER_KEYS.every(key => a[key] === b[key])
  && a.mark?.id === b.mark?.id && a.mark?.endMs === b.mark?.endMs);

/**
 * The waterfall's hover readout (a mark's tip), its own memoised
 * component so a pointer move renders only it (the whole screen
 * rendered on every move). SpectrumScreen hands it the pointer through
 * `handleRef` (`move(x, y)`, `leave()`), and it reads the row under the
 * pointer once per animation frame while the pointer is over the
 * waterfall, through `resolveRef` (the screen's current mapping), so
 * the readout follows the rows as they scroll and its age ticks while the
 * pointer stands still. It renders only when what it shows changed.
 * `aria-hidden`, like the spectrum's readout: the Events tab and the
 * spectrum group's keys are the text twins. With a recording as the source
 * (`file`) a row's time and a mark's are the times IN the file:
 * "12:10:42 UTC · 1:23 in the file" (the start known, `fileStart`) or
 * "1:23 in the file", and a mark's duration is file time.
 */
const WaterHover = memo(function WaterHover({ handleRef, resolveRef, file = false, fileStart = null }) {
  const t = useTranslations('SdrSpectrum');
  const fmt = useSdrFormat();
  const [hover, setHover] = useState(null);
  useEffect(() => {
    const loop = { x: 0, y: 0, frame: 0, on: false };
    const tick = () => {
      loop.frame = 0;
      if (!loop.on) return;
      const next = resolveRef.current?.(loop.x, loop.y) ?? null;
      setHover(prev => (sameHover(prev, next) ? prev : next));
      loop.frame = requestAnimationFrame(tick);
    };
    handleRef.current = {
      move(x, y) {
        loop.x = x;
        loop.y = y;
        loop.on = true;
        if (!loop.frame) loop.frame = requestAnimationFrame(tick);
      },
      leave() {
        loop.on = false;
        if (loop.frame) cancelAnimationFrame(loop.frame);
        loop.frame = 0;
        setHover(null);
      },
    };
    return () => {
      loop.on = false;
      if (loop.frame) cancelAnimationFrame(loop.frame);
      handleRef.current = null;
    };
  }, [handleRef, resolveRef]);
  if (!hover) return null;
  const { mark } = hover;
  const fileMark = file && mark && mark.fileMs !== null ? fileClock(mark.fileMs, mark.fileStartMs) : null;
  const fileRow = file && !mark && hover.fileMs !== null ? fileClock(hover.fileMs, fileStart) : null;
  return (
    <>
      <span className={S.hoverLine} style={{ left: hover.x }} aria-hidden="true" />
      <span
        className={`${S.tooltip} ${S.waterTooltip}`}
        style={{ left: hover.x, top: hover.y }}
        data-flip-x={hover.flipX ? '' : undefined}
        data-flip-y={hover.flipY ? '' : undefined}
        aria-hidden="true"
        data-testid="sdr-waterfall-hover"
      >
        {fileMark ? (
          <span className={S.tooltipFreq}>
            {t(fileMark.time ? 'mark.tip' : 'mark.tipPlace', {
              kind: t(`mark.${mark.source}`, { id: mark.vfoId ?? '' }),
              freq: `${fmt.freqMhz(mark.freqHz)} MHz`,
              time: fileMark.time ?? '',
              place: fileMark.place,
              dur: mark.fileEndMs === null ? t('mark.noDur') : t('mark.dur', { s: fmt.number((mark.fileEndMs - mark.fileMs) / 1000, 1) }),
            })}
          </span>
        ) : mark ? (
          <span className={S.tooltipFreq}>
            {t('mark.tip', {
              kind: t(`mark.${mark.source}`, { id: mark.vfoId ?? '' }),
              freq: `${fmt.freqMhz(mark.freqHz)} MHz`,
              time: utcClock(mark.startMs),
              dur: mark.endMs === null ? t('mark.noDur') : t('mark.dur', { s: fmt.number((mark.endMs - mark.startMs) / 1000, 1) }),
            })}
          </span>
        ) : (
          <>
            <span className={S.tooltipFreq}>{t('waterfall.hoverFreq', { freq: fmt.freqMhz(hover.freqHz, 4) })}</span>
            {fileRow ? (
              <span className={S.tooltipDb}>
                {fileRow.time
                  ? t('waterfall.hoverFileTime', { time: fileRow.time, place: fileRow.place })
                  : t('waterfall.hoverFilePlace', { place: fileRow.place })}
              </span>
            ) : hover.atMs !== null && (
              <span className={S.tooltipDb}>
                {t('waterfall.hoverTime', { time: utcClock(hover.atMs), s: hover.ago })}
              </span>
            )}
          </>
        )}
      </span>
    </>
  );
});

function sampleTime(event) {
  const now = performance.now();
  const stamp = event.timeStamp;
  return Number.isFinite(stamp) && stamp <= now && now - stamp < SAMPLE_STAMP_MAX_AGE_MS ? stamp : now;
}

/**
 * The actions menu's anchor for `at` ({ rx: share of the canvas's width,
 * y: px down from its top }) and the spectrum + waterfall box, in px of the
 * canvas wrap (the menu's containing block), measured now; null without
 * the elements.
 */
export function actionsAnchor(at, wrapEl, screenEl) {
  const wrap = wrapEl?.getBoundingClientRect();
  const box = screenEl?.getBoundingClientRect();
  if (!wrap || !box) return null;
  // Only the part of the box the page's chrome leaves in view: the sticky
  // header and strip above, the phone's BottomBar below, as the page's own
  // scroll padding states them (base.css, ControllerView). A menu opened
  // from the keyboard at the top of a short phone's spectrum (320 × 568)
  // had its "Tune here" under the BottomBar (the phone sweep; WCAG 2.4.11).
  const style = getComputedStyle(document.documentElement);
  const coveredTop = parseFloat(style.scrollPaddingTop) || 0;
  const coveredBottom = parseFloat(style.scrollPaddingBottom) || 0;
  const top = Math.max(box.top, coveredTop) - wrap.top;
  const bottom = Math.max(top, Math.min(box.bottom, window.innerHeight - coveredBottom) - wrap.top);
  return {
    x: at.rx * wrap.width,
    y: Math.min(Math.max(at.y, top), bottom),
    bounds: { left: box.left - wrap.left, top, right: box.right - wrap.left, bottom },
  };
}

function snap(freqHz, vfo) {
  if (!vfo.stepSnap || !Number.isFinite(vfo.stepHz) || vfo.stepHz <= 0) return Math.round(freqHz);
  return Math.round(freqHz / vfo.stepHz) * vfo.stepHz;
}

/**
 * Ask for a view centre (and, for a pinch, a width) on the next animation
 * frame (a swipe or an axis drag sends far more events than frames, and two
 * fingers move one at a time): the latest target wins.
 */
function queueViewCenter(pan, service, centerHz, widthHz = null) {
  pan.centerHz = centerHz;
  if (widthHz !== null) pan.widthHz = widthHz;
  if (pan.frame) return;
  pan.frame = requestAnimationFrame(() => {
    pan.frame = 0;
    const target = pan.centerHz;
    const width = pan.widthHz;
    pan.centerHz = null;
    pan.widthHz = null;
    // A pinch moves both at once: one view change, one sdrSettings.
    if (width !== null) service.setViewWindow(target ?? service.view.centerHz, width);
    else if (target !== null) service.setViewCenter(target);
  });
}

/** The view a queued pan or pinch is heading for, else the service's. */
function pendingView(pan, service) {
  const view = service.view;
  return { centerHz: pan.centerHz ?? view.centerHz, widthHz: pan.widthHz ?? view.widthHz };
}

/**
 * The dB window moved by `shift` dB, kept inside its rails without
 * squeezing it (a shift stops at the rail instead).
 */
function shiftDbRange(range, shift) {
  const up = Math.min(DB_TOP_MAX - range.top, DB_BOTTOM_MAX - range.bottom);
  const down = Math.max(DB_BOTTOM_MIN - range.bottom, DB_TOP_MIN - range.top);
  const by = Math.min(up, Math.max(down, shift));
  return { top: range.top + by, bottom: range.bottom + by };
}

/** The bandwidth `steps` presets away (sign = direction), one preset at a time. */
function bandwidthAfter(vfo, steps) {
  let hz = vfo.bandwidth;
  for (let i = 0; i < Math.abs(steps); i++) hz = stepBandwidth(vfo.mode, hz, Math.sign(steps));
  return hz;
}

const MINUS = '\u2212';

// 250500 -> "250.5 kHz", -650500 -> "−650.5 kHz" (M1→M2 has a direction).
function formatSignedHz(hz, fmt) {
  return hz < 0 ? MINUS + fmt.compactHz(-hz) : fmt.compactHz(hz);
}

const NO_LEVEL = '—';
const dbText = (value, fmt) => (value === null ? NO_LEVEL : fmt.signed(Math.round(value), 0));
const markerMhz = (m, fmt) => fmt.freqMhz(m.freqHz);

function verticalGradient(map) {
  const stops = COLOUR_MAP_STOPS[map] ?? COLOUR_MAP_STOPS.ionosphere;
  return `linear-gradient(0deg, ${stops.map(([pos, hex]) => `${hex} ${(pos * 100).toFixed(0)}%`).join(', ')})`;
}

/**
 * The spectrum screen: band strip, spectrum row
 * (dB axis, trace canvas + HTML overlays, dB sliders), frequency axis, zoom
 * scrollbar, split, waterfall row (time axis, canvas, colour scale). The
 * canvases are aria-hidden (the VFO field and the Signals list are their
 * alternatives); the markers, chips, scrollbar, split and sliders are real
 * controls. Pointer: click tunes, drag tunes, edges resize bandwidth,
 * Shift+click adds a VFO, armed clicks place markers/probes.
 *
 * The mouse and the pen on the waterfall row do what they do on the
 * spectrum row, except the edges (the waterfall draws none to drag): a
 * click tunes, a click on another VFO's passband activates it, Shift+click
 * adds a VFO, a drag tunes, a right-click opens the actions menu. Every row
 * maps through the view it was drawn in (the row metadata WaterfallCanvas
 * keeps), so after a pan or a zoom an old row tunes to the frequency it
 * shows; a target that has left the capture goes through requestVfo's
 * out-of-capture rule. Hovering the waterfall shows the row's frequency,
 * UTC time and age (aria-hidden like the spectrum's readout: the spectrum
 * group's keys and the Output lists are the text twins).
 *
 * Wheel, over the spectrum row and the waterfall: tune by
 * the step; Ctrl/⌘ the bandwidth presets (a trackpad pinch arrives as
 * Ctrl+wheel, so it never zooms the page here); Shift the passband shift; a
 * mostly sideways trackpad swipe pans. Over the frequency axis: zoom around
 * the pointer, drag pans. Double-click the dB axis: auto range once. Every
 * wheel listener is non-passive and always prevents the default (no page
 * scroll, no page zoom, no back-swipe). Each gesture has a twin: the canvas
 * overlay is a focusable group (←/→ tune, ↑/↓ bandwidth, Shift+←/→ pan;
 * each announced through `onAnnounce`), and the field, the Bandwidth select, the
 * Radio section's passband shift, the zoom buttons and scrollbar and the
 * Display section's dB range "Once" do the rest with one pointer.
 *
 * Touch (`pointerType === 'touch'` only; the mouse and the pen keep
 * all of the above), on the spectrum overlay and the waterfall row alike
 * (through the live view: a tap on an old row is a tap on today's view),
 * through the recogniser in src/sdr/touchGestures.js: a tap tunes the
 * active VFO to the snapped frequency (or places an armed marker), a drag
 * pans the view (it never tunes and never drags a passband), two fingers
 * pinch the view (clamped as the wheel is) or, moving up or down together,
 * shift the dB window, and a long press opens the actions menu at its
 * frequency (and tells `onLongPress({ freqHz, clientX, clientY })`). Both
 * rows take no browser touch action, so the page never scrolls or zooms
 * from them. The single-pointer twins: the tap itself, the zoom buttons
 * and scrollbar, the dB sliders and Display → dB range, the group's keys.
 *
 * The actions menu (SpectrumActions): a touch long press, a mouse or
 * pen right-click on either row, or the ContextMenu key / Shift+F10 on the
 * focused group (at the active VFO's frequency). It opens at the press,
 * inside the spectrum + waterfall box. A press on the screen that closes it
 * does only that: it neither tunes nor starts a gesture, and focus stays on
 * the group. A status change closes it.
 */
export default function SpectrumScreen({
  specCanvasRef,
  waterCanvasRef,
  frozen,
  stackRef,
  viewInfo,
  onAnnounce,
  onLongPress = NO_LONG_PRESS,
}) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrSpectrum');
  const tb = useTranslations('SdrBandPlan');
  // A recording's capture never moves: an edge marker only pans.
  const fileSession = useFileSession();
  const scan = useScanView();
  const scanning = scan.state !== 'idle' && scan.fromHz !== null;
  const { activeVfo, deviceInfo, service, settings, status, vfos } = useSdr();
  // The recording's start, when it names one (the ruler and the
  // hover read file time in a file session).
  const fileStart = fileSession ? fileStartMs(deviceInfo?.file) : null;
  // Every tune here is fire-and-forget (a click, a drag, a wheel notch, an
  // arrow): a refusal toasts once instead of rejecting unhandled.
  const guard = useTuneGuard();
  const tuneSafely = (vfoId, freqHz) => guard(() => service.tune(vfoId, freqHz), vfoId, freqHz);
  const frameRef = useRef(null);
  const screenRef = useRef(null);
  const wrapRef = useRef(null);
  const layerRef = useRef(null);
  const specRowRef = useRef(null);
  const waterRowRef = useRef(null);
  const freqAxisRef = useRef(null);
  const freqTrackRef = useRef(null);
  const zoomRowRef = useRef(null);
  const splitRef = useRef(null);
  const axisDragRef = useRef(null);
  const bandTrackRef = useRef(null);
  const waterWrapRef = useRef(null);
  // One entry per waterfall row drawn: when, and in which view.
  const [rowMeta] = useState(() => createRowMeta(ROW_META_START));
  // One accumulator per gesture: a remainder never leaks from one into
  // another (half a notch of tuning does not finish a bandwidth notch).
  // The axis locks keep a diagonal swipe on one gesture (tune or pan, zoom
  // or pan) for the whole burst.
  const [wheels] = useState(() => ({
    tune: createWheelAccumulator(),
    bandwidth: createWheelAccumulator(),
    shift: createWheelAccumulator(),
    zoom: createWheelAccumulator(),
    screenAxis: createAxisLock(),
    freqAxis: createAxisLock(),
  }));
  // Pans (a swipe, an axis drag) land once per animation frame: the latest
  // target centre waits here for the frame.
  const panRef = useRef({ centerHz: null, widthHz: null, frame: 0 });
  // The touch gesture in progress: the recogniser, its long-press timer,
  // the dB shift heading for the next frame (and the fraction of a dB not
  // yet applied), the time of the last touch sample (contextmenu). Made on
  // the first touch; only handlers and effects read it.
  const touchRef = useRef(null);
  const touchState = () => {
    touchRef.current ??= {
      rec: createTouchRecognizer(),
      timer: 0,
      db: null,
      dbCarry: 0,
      dbFrame: 0,
      lastAt: -Infinity,
    };
    return touchRef.current;
  };
  // The latest render's intent handler, for the long-press timer.
  const applyTouchRef = useRef(null);
  const coarse = useMediaQuery(COARSE_POINTER_QUERY);
  const descId = useId();
  const [hover, setHover] = useState(null);
  // The waterfall's hover readout (WaterHover): its handle, and the mapping
  // it reads each frame (this render's, set below).
  const waterHoverRef = useRef(null);
  const resolveWaterRef = useRef(null);
  // The phone: no dB rail beside the spectrum (it is "Level range…"
  // in More spectrum tools), the axes inside the canvases' start edge.
  const phone = useSdrPresentation() === 'phone';
  // The marker button that has focus, with the level its name froze at:
  // the level ticks at 2 Hz, and a focused element's name change is read
  // out again (NVDA's nameChange on the focus object), a live region in
  // effect. The visible text keeps ticking; the name follows on blur.
  const [focusedMarker, setFocusedMarker] = useState(null);
  const shownIdsRef = useRef([]);
  // The frame render reads (2 Hz snapshots for marker/probe values; the
  // ref stays render-pure for the canvases and hover).
  const [frame, setFrame] = useState(null);
  const dragRef = useRef(null);
  const lastTuneRef = useRef(0);
  // The actions menu: { key, freqHz, anchor } while open. A new opening is
  // a new key (a new element: it places itself and takes focus again).
  const [actions, setActions] = useState(null);
  const actionsKeyRef = useRef(0);
  // The pointerdown that closed the menu by landing on the screen: the
  // rows' own handlers let it pass (the native event, so a stale value can
  // never match a later press).
  const dismissRef = useRef(null);
  // The long press's lift guard (LIFT_GUARD_MS): { until, stop } while on.
  const liftGuardRef = useRef(null);
  // The session moved on (lost, stopped, reconnected): a menu from before
  // is about a spectrum that is not there any more. Adjusted during render;
  // the list hands focus back to the group as it goes (SpectrumActions).
  const [actionsStatus, setActionsStatus] = useState(status);
  if (actionsStatus !== status) {
    setActionsStatus(status);
    if (actions) setActions(null);
  }

  const view = settings.view;
  const loHz = view.centerHz - view.widthHz / 2;
  const hiHz = loHz + view.widthHz;
  const range = useDbRange();
  const inView = vfo => vfo.freqHz >= loHz && vfo.freqHz <= hiHz;

  useEffect(() => {
    const onFrame = next => {
      frameRef.current = next;
    };
    eventBus.on('sdrSpectrum', onFrame);
    const timer = setInterval(() => setFrame(frameRef.current), 500);
    return () => {
      eventBus.off('sdrSpectrum', onFrame);
      clearInterval(timer);
    };
  }, []);

  const xToFreq = clientX => {
    const rect = layerRef.current.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return loHz + ratio * view.widthHz;
  };

  // A drag's tune, at most one per DRAG_THROTTLE_MS; the promise of the one
  // it sent (null when it was throttled), so the lift can wait for it.
  const throttledTune = (vfoId, freqHz) => {
    const now = performance.now();
    if (now - lastTuneRef.current < DRAG_THROTTLE_MS) return null;
    lastTuneRef.current = now;
    return tuneSafely(vfoId, freqHz);
  };

  // The VFO whose passband is under clientX: an edge (±1) drags its width,
  // the body (0) picks it. A passband under PASSBAND_EDGE_MIN_PX on screen
  // has no draggable edges: its body reaches EDGE_PX past each side
  // instead, and `narrow` says the pointer is where an edge would be (the
  // tip says to zoom in).
  const vfoAt = (freqHz, clientX) => {
    const rect = layerRef.current.getBoundingClientRect();
    for (const vfo of vfos) {
      const x = freqToX(vfo.freqHz, loHz, hiHz, rect.width);
      const half = (vfo.bandwidth / view.widthHz) * rect.width / 2;
      const px = clientX - rect.left;
      if (2 * half < PASSBAND_EDGE_MIN_PX) {
        if (!inView(vfo) || Math.abs(px - x) > half + EDGE_PX) continue;
        return { vfo, edge: 0, narrow: Math.abs(px - x) >= half - EDGE_PX };
      }
      if (Math.abs(px - (x - half)) <= EDGE_PX) return { vfo, edge: -1 };
      if (Math.abs(px - (x + half)) <= EDGE_PX) return { vfo, edge: 1 };
      if (px >= x - half && px <= x + half && inView(vfo)) return { vfo, edge: 0 };
    }
    return null;
  };

  // --- The actions menu ----------------------------------------------

  // Open at (clientX, clientY): the anchor and the spectrum + waterfall box,
  // in px of the canvas wrap (the menu's containing block).
  const openActions = (freqHz, clientX, clientY) => {
    const wrap = wrapRef.current?.getBoundingClientRect();
    if (!wrap || !screenRef.current) return;
    // A press still held became this menu (a pen's press-and-hold on
    // Windows, a Ctrl+click on macOS: the context menu comes before the
    // lift): its lift tunes nothing.
    dragRef.current = null;
    actionsKeyRef.current += 1;
    // Where it was asked for, kept as a share of the canvas's width (the
    // frequency's place) and px down from its top, so a resize can anchor
    // it again (actionsAnchor).
    const at = { rx: wrap.width > 0 ? (clientX - wrap.left) / wrap.width : 0, y: clientY - wrap.top };
    setActions({ key: actionsKeyRef.current, freqHz, at, anchor: actionsAnchor(at, wrapRef.current, screenRef.current) });
  };

  // An open menu follows the layout: when the window turns or narrows, or
  // the spectrum changes size, it is anchored again inside the new box
  // (placed at 390 px, it pushed a 320 px page sideways). Focus
  // stays where it is.
  const actionsOpen = actions !== null;
  useEffect(() => {
    if (!actionsOpen) return undefined;
    const again = () => {
      // A resize can leave the open menu below the fold or under the
      // BottomBar (the phone sweep: 390 × 844 → 320 × 568 put "Tune here"
      // under it). With focus in it, it is scrolled into the page's
      // unobscured band first (scrollIntoView honours the scroll padding the
      // chrome sets), then anchored again in that band.
      const menu = wrapRef.current?.querySelector('[data-sdr-actions]');
      if (menu?.contains(document.activeElement)) menu.scrollIntoView({ block: 'nearest' });
      setActions(current => {
        if (!current) return current;
        const anchor = actionsAnchor(current.at, wrapRef.current, screenRef.current);
        return anchor ? { ...current, anchor } : current;
      });
    };
    window.addEventListener('resize', again);
    const resize = new ResizeObserver(again);
    if (screenRef.current) resize.observe(screenRef.current);
    return () => {
      window.removeEventListener('resize', again);
      resize.disconnect();
    };
  }, [actionsOpen]);

  const openActionsAtVfo = () => {
    const vfo = service.getActiveVfo();
    const rect = layerRef.current?.getBoundingClientRect();
    if (!vfo || !rect) return;
    const { centerHz, widthHz } = service.view;
    const ratio = Math.min(1, Math.max(0, (vfo.freqHz - (centerHz - widthHz / 2)) / widthHz));
    openActions(vfo.freqHz, rect.left + ratio * rect.width, rect.top + KEY_ACTIONS_INSET_PX);
  };

  const closeActions = ({ via, event } = {}) => {
    setActions(null);
    if (via !== 'outside' || !event) return;
    const layer = layerRef.current;
    const target = event.target;
    // On the screen itself (the canvas, not a marker or a chip on it): the
    // press only closes the menu. No mouse events follow it, so it moves
    // no focus; the group takes it, never <body>.
    if (target === layer || (target instanceof Node && waterRowRef.current?.contains(target))) {
      dismissRef.current = event;
      event.preventDefault();
      layer?.focus({ preventScroll: true });
      return;
    }
    // Elsewhere the press goes where it went; on blank space that is
    // <body>, and focus comes back to the group once the press has settled.
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!active || active === document.body) layerRef.current?.focus({ preventScroll: true });
    });
  };

  // --- Touch ---------------------------------------------------------
  // Everything here reads the service live, not this render: the long-press
  // timer fires from an older render, and two fingers move one at a time.

  // The frequency under clientX in the live view, or null outside the
  // canvas (the waterfall row's time axis and colour scale).
  const touchFreqAt = clientX => {
    const rect = layerRef.current?.getBoundingClientRect();
    if (!rect || !(rect.width > 0) || clientX < rect.left || clientX > rect.left + rect.width) return null;
    const { centerHz, widthHz } = service.view;
    return centerHz - widthHz / 2 + ((clientX - rect.left) / rect.width) * widthHz;
  };

  // The in-view VFO whose passband is under clientX (the nearest, when
  // passbands overlap), each hit across at least PASSBAND_TOUCH_MIN_PX.
  const touchPassbandAt = clientX => {
    const rect = layerRef.current?.getBoundingClientRect();
    if (!rect || !(rect.width > 0)) return null;
    const { centerHz, widthHz } = service.view;
    const lo = centerHz - widthHz / 2;
    let best = null;
    for (const vfo of service.vfos) {
      if (vfo.freqHz < lo || vfo.freqHz > lo + widthHz) continue;
      const x = rect.left + ((vfo.freqHz - lo) / widthHz) * rect.width;
      const reach = Math.max((vfo.bandwidth / widthHz) * rect.width, PASSBAND_TOUCH_MIN_PX) / 2;
      const distance = Math.abs(clientX - x);
      if (distance <= reach && (best === null || distance < best.distance)) best = { vfo, distance };
    }
    return best?.vfo ?? null;
  };

  // A tap acts at the lift (WCAG 2.5.2): the recogniser reports it only then.
  // On another VFO's passband it makes that VFO active, as a click does,
  // instead of dragging the active VFO onto it.
  const touchTap = ({ x }) => {
    const freqHz = touchFreqAt(x);
    const vfo = service.getActiveVfo();
    if (freqHz === null || !vfo) return;
    if (service.armed === 'marker') {
      service.addMarker({ type: 'marker', freqHz });
      return;
    }
    if (service.armed === 'power') {
      service.addMarker({ type: 'power', freqHz, bwHz: vfo.bandwidth });
      return;
    }
    const hit = touchPassbandAt(x);
    if (hit && hit.id !== vfo.id) {
      service.requestVfo(hit.id);
      return;
    }
    const target = snap(freqHz, vfo);
    guard(() => service.tune(vfo.id, target), vfo.id, target);
  };

  // The finger that opened the menu is still down: its lift must not press
  // the menu (nor move focus off it to whatever lies under the finger).
  // Capture on the document, so nothing under the finger sees them.
  const guardLift = (x, y) => {
    liftGuardRef.current?.stop();
    const guard = { until: Infinity, timer: 0 };
    const swallow = event => {
      if (performance.now() > guard.until) {
        guard.stop();
        return;
      }
      if (!(event.detail > 0) || Math.hypot(event.clientX - x, event.clientY - y) > LIFT_REACH_PX) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === 'click') guard.stop();
    };
    // A new press after the lift is the user's own: its events go through.
    const onPress = () => {
      if (guard.until !== Infinity) guard.stop();
    };
    guard.stop = () => {
      for (const type of LIFT_EVENTS) document.removeEventListener(type, swallow, true);
      document.removeEventListener('pointerdown', onPress, true);
      clearTimeout(guard.timer);
      if (liftGuardRef.current === guard) liftGuardRef.current = null;
    };
    for (const type of LIFT_EVENTS) document.addEventListener(type, swallow, true);
    document.addEventListener('pointerdown', onPress, true);
    // A lift that never comes (the browser took the touch over) ends it too.
    guard.timer = setTimeout(guard.stop, LIFT_HOLD_MAX_MS);
    liftGuardRef.current = guard;
  };
  // Every finger up (or cancelled): the lift's mouse events follow at once.
  const startLiftWindow = () => {
    const guard = liftGuardRef.current;
    if (!guard || guard.until !== Infinity || touchState().rec.size() > 0) return;
    guard.until = performance.now() + LIFT_GUARD_MS;
    clearTimeout(guard.timer);
    guard.timer = setTimeout(guard.stop, LIFT_GUARD_MS);
  };

  const touchLongPress = ({ x, y }) => {
    const freqHz = touchFreqAt(x);
    if (freqHz === null) return;
    const vfo = service.getActiveVfo();
    const hz = vfo ? snap(freqHz, vfo) : Math.round(freqHz);
    guardLift(x, y);
    openActions(hz, x, y);
    onLongPress({ freqHz: hz, clientX: x, clientY: y });
  };

  // The content follows the finger, as on the frequency axis.
  const touchPan = dx => {
    const width = layerRef.current?.getBoundingClientRect().width ?? 0;
    const pan = panRef.current;
    queueViewCenter(pan, service, panByPixels(pendingView(pan, service), dx, width));
  };

  // Clamped like the wheel on the axis: never narrower than
  // VIEW_MIN_WIDTH_HZ, never wider than the capture.
  const touchPinch = ({ anchorX, factor }) => {
    const rect = layerRef.current?.getBoundingClientRect();
    if (!rect || !(rect.width > 0)) return;
    const pan = panRef.current;
    const from = pendingView(pan, service);
    const widthHz = Math.min(service.captureWidthHz(), Math.max(VIEW_MIN_WIDTH_HZ, from.widthHz * factor));
    if (widthHz === from.widthHz) return;
    const ratio = Math.min(1, Math.max(0, (anchorX - rect.left) / rect.width));
    const anchorHz = from.centerHz - from.widthHz / 2 + ratio * from.widthHz;
    const next = zoomAround(from, anchorHz, widthHz / from.widthHz);
    queueViewCenter(pan, service, next.centerHz, next.widthHz);
  };

  // Two fingers down by dy px move the window so the trace follows them:
  // dy × (top − bottom) / the row's height, in whole dB (the remainder
  // waits for the next move). The first shift starts from the range on
  // screen (Auto's or Once's) and switches to Manual, as a dB handle does.
  // One update per frame, like the pans.
  const touchDbShift = dy => {
    const touch = touchState();
    const height = layerRef.current?.getBoundingClientRect().height ?? 0;
    if (!(height > 0)) return;
    const from = touch.db ?? service.effectiveDbRange();
    touch.dbCarry += (dy * (from.top - from.bottom)) / height;
    const whole = Math.round(touch.dbCarry);
    if (whole === 0) return;
    touch.dbCarry -= whole;
    touch.db = shiftDbRange(from, whole);
    if (touch.dbFrame) return;
    touch.dbFrame = requestAnimationFrame(() => {
      touch.dbFrame = 0;
      const target = touch.db;
      touch.db = null;
      if (!target) return;
      if (service.settings.dbMode !== 'manual') service.setDbMode('manual');
      // Each setter clamps against the other edge as stored: set first the
      // edge whose move cannot cross it.
      if (target.top >= service.settings.dbBottom + DB_RANGE_MIN_SPAN) {
        service.setDbTop(target.top);
        service.setDbBottom(target.bottom);
      } else {
        service.setDbBottom(target.bottom);
        service.setDbTop(target.top);
      }
    });
  };

  const applyTouch = intents => {
    const touch = touchState();
    for (const intent of intents) {
      if (intent.type === 'tap') touchTap(intent);
      else if (intent.type === 'longPress') touchLongPress(intent);
      else if (intent.type === 'pan') touchPan(intent.dx);
      else if (intent.type === 'pinch') touchPinch(intent);
      else if (intent.type === 'dbShift') touchDbShift(intent.dy);
    }
    // The long press needs a clock between samples: wake up at its deadline.
    clearTimeout(touch.timer);
    touch.timer = 0;
    const due = touch.rec.deadline();
    if (due === null) return;
    touch.timer = setTimeout(() => {
      touch.timer = 0;
      // A timer may fire a hair early against performance.now(); it was
      // set for the deadline, so the deadline has come.
      applyTouchRef.current?.(touch.rec.tick(Math.max(performance.now(), due)));
    }, Math.max(0, due - performance.now()));
  };

  useEffect(() => {
    applyTouchRef.current = applyTouch;
  });
  useEffect(() => () => {
    liftGuardRef.current?.stop();
    const touch = touchRef.current;
    if (!touch) return;
    clearTimeout(touch.timer);
    if (touch.dbFrame) cancelAnimationFrame(touch.dbFrame);
    touch.timer = 0;
    touch.dbFrame = 0;
    touch.db = null;
  }, []);

  const touchSample = event => {
    const t = sampleTime(event);
    touchState().lastAt = t;
    return { id: event.pointerId, x: event.clientX, y: event.clientY, t };
  };
  const onTouchDown = event => {
    const touch = touchState();
    // A new gesture (a primary touch always is one, see the recogniser):
    // no fraction of a dB left from the last one.
    if (event.isPrimary || touch.rec.size() === 0) touch.dbCarry = 0;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    applyTouch(touch.rec.down({ ...touchSample(event), primary: event.isPrimary === true }));
  };
  const onTouchMove = event => applyTouch(touchState().rec.move(touchSample(event)));
  const onTouchUp = event => {
    applyTouch(touchState().rec.up(touchSample(event)));
    startLiftWindow();
  };
  // The browser took the touch over: nothing is done.
  const onTouchCancel = event => {
    touchSample(event);
    applyTouch(touchState().rec.cancel(event.pointerId));
    startLiftWindow();
  };
  // The capture went without a lift (the element left, or someone released
  // it): the finger is gone for us. Only our own capture counts: a touch is
  // first captured by the element it landed on (the waterfall's canvas),
  // and that capture's loss, bubbling up when the row takes it over, is
  // not the end of anything.
  const onTouchCaptureLost = event => {
    if (event.target === event.currentTarget) onTouchCancel(event);
  };
  // A touch's contextmenu is the long press's, which the recogniser opens
  // the menu for: only the browser's own is stopped. A mouse or pen
  // right-click opens ours where it was; the keyboard's (pointerId −1, the
  // Pointer Events rule for non-pointer input) at the active VFO, as the
  // ContextMenu key does. Off the canvas columns (the waterfall's time axis
  // and colour scale) the browser keeps its menu. `freqAt(clientX)`: the
  // row's frequency map (the waterfall passes its row's view).
  const onScreenContextMenu = (event, freqAt = touchFreqAt) => {
    const touch = touchState();
    const touched = event.nativeEvent?.pointerType === 'touch'
      || touch.rec.size() > 0
      || performance.now() - touch.lastAt < TOUCH_CONTEXT_MENU_MS;
    if (touched) {
      event.preventDefault();
      return;
    }
    if (event.nativeEvent?.pointerId === -1) {
      event.preventDefault();
      openActionsAtVfo();
      return;
    }
    const freqHz = freqAt(event.clientX);
    if (freqHz === null) return;
    event.preventDefault();
    const vfo = service.getActiveVfo();
    openActions(vfo ? snap(freqHz, vfo) : Math.round(freqHz), event.clientX, event.clientY);
  };
  const isTouch = event => event.pointerType === 'touch';
  // The press that closed the menu (SpectrumActions' outside press) is
  // used up: nothing here acts on it.
  const dismissedBy = event => {
    if (!dismissRef.current || dismissRef.current !== event.nativeEvent) return false;
    dismissRef.current = null;
    return true;
  };

  // --- Mouse and pen (on the spectrum row and on the waterfall) -------

  // The waterfall canvas's box, and the view the row under clientY was
  // drawn in; below the drawn rows (nothing there yet) the live view.
  const waterViewAt = (clientY, rect) => {
    const row = rowMeta.rowAt(Math.min(rect.height - 1, Math.max(0, clientY - rect.top)));
    if (row) return { lo: row.centreHz - row.widthHz / 2, width: row.widthHz, row };
    const { centerHz, widthHz } = service.view;
    return { lo: centerHz - widthHz / 2, width: widthHz, row: null };
  };
  // The frequency under the pointer on the waterfall, through its row's
  // view; null off the canvas (the time axis, the colour scale) unless
  // `clamp` (a captured drag that left the canvas keeps to its edge).
  const waterPoint = (clientX, clientY, clamp = false) => {
    const rect = waterCanvasRef.current?.getBoundingClientRect();
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null;
    const px = clientX - rect.left;
    if (!clamp && (px < 0 || px > rect.width)) return null;
    const ratio = Math.min(1, Math.max(0, px / rect.width));
    const rowView = waterViewAt(clientY, rect);
    return { freqHz: rowView.lo + ratio * rowView.width, view: rowView, rect, px: ratio * rect.width };
  };
  // The VFO whose passband, in the row's view, is under the pointer (the
  // nearest; a narrow one is hit across 2 × EDGE_PX). Its body only: the
  // waterfall draws no edges to drag.
  const waterVfoAt = point => {
    const { lo, width } = point.view;
    let best = null;
    for (const vfo of vfos) {
      if (vfo.freqHz < lo || vfo.freqHz > lo + width) continue;
      const x = ((vfo.freqHz - lo) / width) * point.rect.width;
      const reach = Math.max(((vfo.bandwidth / width) * point.rect.width) / 2, EDGE_PX);
      const distance = Math.abs(point.px - x);
      if (distance <= reach && (best === null || distance < best.distance)) best = { vfo, distance };
    }
    return best ? { vfo: best.vfo, edge: 0 } : null;
  };

  // The mark within MARK_REACH_PX of the pointer on the waterfall,
  // through the row it was drawn on (the nearest), or null. Marks come
  // newest first, so their rows go down the canvas: the walk stops past the
  // pointer's reach and at the first mark whose row has left the canvas.
  const markNear = (point, clientY) => {
    const marks = getWaterfallMarks();
    if (marks.length === 0) return null;
    const py = clientY - point.rect.top;
    let best = null;
    const slack = (2 * 1000 * (settings.lowCpu ? 2 : 1)) / Math.max(1, settings.waterfallRows) + 50;
    for (const mark of marks) {
      let y = rowMeta.yOf(mark.startMs);
      if (y === null || y > py + MARK_REACH_PX + 1) break;
      let row = rowMeta.rowAt(y);
      if (!row || !(row.widthHz > 0)) continue;
      // Where WaterfallCanvas draws it: started while the waterfall stood
      // still, it is on the first row after the pause (none yet: nowhere).
      if (mark.startMs - row.atMs > slack) {
        if (y === 0) continue;
        y -= 1;
        row = rowMeta.rowAt(y);
      }
      if (y < py - MARK_REACH_PX || y > py + MARK_REACH_PX) continue;
      const x = ((mark.freqHz - (row.centreHz - row.widthHz / 2)) / row.widthHz) * point.rect.width;
      const distance = Math.hypot(x - point.px, y - py);
      if (distance <= MARK_REACH_PX && (best === null || distance < best.distance)) best = { mark, distance };
    }
    return best?.mark ?? null;
  };

  // A press at freqHz (either row): an armed placement, else a passband
  // (an edge resizes; a body makes its VFO active and drags it), else a
  // tune on the lift (Shift: a new VFO) or as the drag moves.
  const pressAt = (event, freqHz, hit, captureEl, surface, markHz = null) => {
    if (settings.armed === 'marker') {
      service.addMarker({ type: 'marker', freqHz });
      return;
    }
    if (settings.armed === 'power') {
      service.addMarker({ type: 'power', freqHz, bwHz: activeVfo.bandwidth });
      return;
    }
    captureEl?.setPointerCapture?.(event.pointerId);
    if (hit && hit.edge !== 0) {
      dragRef.current = { kind: 'edge', vfoId: hit.vfo.id, moved: true, surface };
    } else if (hit) {
      service.requestVfo(hit.vfo.id);
      dragRef.current = { kind: 'vfo', vfoId: hit.vfo.id, moved: false, startX: event.clientX, surface };
    } else {
      // `markHz`: the press was on a mark: its lift tunes to the mark.
      dragRef.current = { kind: 'tune', moved: false, startX: event.clientX, shift: event.shiftKey, surface, markHz };
    }
  };

  const dragTo = (drag, clientX, freqHz) => {
    if (Math.abs(clientX - drag.startX) > 4) drag.moved = true;
    if (drag.kind === 'edge') {
      const vfo = vfos.find(v => v.id === drag.vfoId);
      if (vfo) {
        const bw = Math.max(100, Math.round(2 * Math.abs(freqHz - vfo.freqHz)));
        service.setVfoBandwidth(vfo.id, bw);
      }
    } else if (drag.kind === 'vfo') {
      const vfo = vfos.find(v => v.id === drag.vfoId);
      if (vfo && drag.moved) drag.lastTune = throttledTune(vfo.id, snap(freqHz, vfo)) ?? drag.lastTune;
    } else if (drag.moved && !drag.shift) {
      drag.vfoId = activeVfo.id;
      drag.lastTune = throttledTune(activeVfo.id, snap(freqHz, activeVfo)) ?? drag.lastTune;
    }
  };

  // On the waterfall a row from before a recentre may lie outside today's
  // capture: once the VFO got there, it goes through requestVfo, which
  // recentres or asks (the outside-capture rule; also in free tuning, where
  // a tune never moves the capture).
  const followOutside = vfoId => {
    if (vfoId && !service.isVfoInCapture(vfoId)) service.requestVfo(vfoId);
  };

  // The lift of a press that did not move: tune there (Shift: add a VFO).
  // From the waterfall the target may lie outside today's capture (a row
  // from before a recentre): once tuned, an active VFO left outside goes
  // through requestVfo, which recentres or asks (the outside-capture rule).
  const releaseAt = (drag, freqHz) => {
    if (!drag || drag.kind === 'edge') return;
    if (drag.moved) {
      // A drag on the waterfall: after its last tune, the outside rule.
      if (drag.surface === 'water' && drag.vfoId) {
        Promise.resolve(drag.lastTune).then(() => followOutside(drag.vfoId));
      }
      return;
    }
    const target = snap(drag.markHz ?? freqHz, activeVfo);
    if (drag.kind === 'tune' && drag.shift) {
      const id = service.addVfo(target, activeVfo.mode);
      if (drag.surface === 'water') followOutside(id);
    } else if (drag.kind === 'tune') {
      const id = activeVfo.id;
      const tuned = tuneSafely(id, target);
      if (drag.surface === 'water') {
        tuned.then(ok => {
          if (ok) followOutside(id);
        });
      }
    }
  };

  const onPointerDown = event => {
    if (dismissedBy(event)) return;
    if (isTouch(event)) {
      onTouchDown(event);
      return;
    }
    if (event.button !== 0) return;
    // On a Mac, Ctrl+click is the right-click: the context menu that follows
    // opens the actions, and the press is nothing else (no tune, no VFO
    // picked, no drag). Elsewhere Ctrl+click is a click. `data-platform` is
    // the pre-paint script's (src/shell/appearance).
    if (MAC_CTRL_CLICK(event)) return;
    const freqHz = xToFreq(event.clientX);
    pressAt(event, freqHz, settings.armed ? null : vfoAt(freqHz, event.clientX), layerRef.current, 'spectrum');
  };

  const onPointerMove = event => {
    if (isTouch(event)) {
      onTouchMove(event);
      return;
    }
    const freqHz = xToFreq(event.clientX);
    const drag = dragRef.current;
    if (!drag) {
      const frame = frameRef.current;
      let db = null;
      if (frame) {
        const bin = Math.round(freqToBin(freqHz, frame.fftSize, frame.sampleRate, frame.centerHz));
        if (bin >= 0 && bin < frame.db.length) db = frame.db[bin] + settings.dbmOffset;
      }
      // Cursor affordance: edges resize, bodies grab, space tunes.
      const hit = vfoAt(freqHz, event.clientX);
      setHover({ x: event.clientX - layerRef.current.getBoundingClientRect().left, freqHz, db, narrow: Boolean(hit?.narrow) && !settings.armed });
      layerRef.current.style.cursor = settings.armed ? 'copy' : hit && hit.edge !== 0 ? 'ew-resize' : hit ? 'grab' : 'crosshair';
      return;
    }
    dragTo(drag, event.clientX, freqHz);
  };

  const onPointerUp = event => {
    if (isTouch(event)) {
      onTouchUp(event);
      return;
    }
    const drag = dragRef.current;
    dragRef.current = null;
    releaseAt(drag, xToFreq(event.clientX));
  };

  // The waterfall row: touch to the recogniser, the mouse and the pen
  // through the same press, drag and lift as the spectrum, each point
  // mapped through its row's view.
  const onWaterPointerDown = event => {
    if (dismissedBy(event)) return;
    if (isTouch(event)) {
      onTouchDown(event);
      return;
    }
    if (event.button !== 0 || MAC_CTRL_CLICK(event)) return;
    const point = waterPoint(event.clientX, event.clientY);
    if (!point) return;
    waterHoverRef.current?.leave();
    // A press on a mark tunes to the mark; it outranks a passband
    // under it, being the more particular thing pointed at.
    const mark = settings.armed ? null : markNear(point, event.clientY);
    const hit = settings.armed || mark ? null : waterVfoAt(point);
    pressAt(event, point.freqHz, hit, waterRowRef.current, 'water', mark?.freqHz ?? null);
  };

  // What the waterfall readout shows for a pointer at (clientX, clientY):
  // read by WaterHover once a frame, so it is always the latest render's
  // mapping (set after each render, below).
  const resolveWater = (clientX, clientY) => {
    const point = waterPoint(clientX, clientY);
    if (!point) return null;
    const atMs = point.view.row?.atMs ?? null;
    const y = clientY - point.rect.top;
    return {
      x: point.px,
      y,
      flipX: point.px > point.rect.width - WATER_TIP_ROOM_X,
      flipY: y > point.rect.height - WATER_TIP_ROOM_Y,
      freqHz: point.freqHz,
      atMs,
      ago: atMs === null ? null : Math.max(0, Math.round((Date.now() - atMs) / 1000)),
      fileMs: point.view.row?.fileMs ?? null,
      mark: markNear(point, clientY),
    };
  };
  useEffect(() => {
    resolveWaterRef.current = resolveWater;
  });

  const onWaterPointerMove = event => {
    if (isTouch(event)) {
      onTouchMove(event);
      return;
    }
    const drag = dragRef.current;
    if (drag) {
      const point = waterPoint(event.clientX, event.clientY, true);
      if (point) dragTo(drag, event.clientX, point.freqHz);
      return;
    }
    // The readout reads the point itself, once a frame (WaterHover); off the
    // canvas (the time axis, the colour scale) it shows nothing.
    if (!waterPoint(event.clientX, event.clientY)) {
      waterHoverRef.current?.leave();
      return;
    }
    waterHoverRef.current?.move(event.clientX, event.clientY);
    if (waterWrapRef.current) waterWrapRef.current.style.cursor = settings.armed ? 'copy' : 'crosshair';
  };

  const onWaterPointerUp = event => {
    if (isTouch(event)) {
      onTouchUp(event);
      return;
    }
    const drag = dragRef.current;
    dragRef.current = null;
    const point = drag?.surface === 'water' ? waterPoint(event.clientX, event.clientY, true) : null;
    if (point) releaseAt(drag, point.freqHz);
  };

  // A mouse or pen press the browser took over does nothing more.
  const onMouseCancel = () => {
    dragRef.current = null;
  };

  const dbAt = freqHz => {
    if (!frame) return null;
    const bin = Math.round(freqToBin(freqHz, frame.fftSize, frame.sampleRate, frame.centerHz));
    if (bin < 0 || bin >= frame.db.length) return null;
    return frame.db[bin] + settings.dbmOffset;
  };
  const powerAt = (freqHz, bwHz) => {
    if (!frame || !bwHz) return null;
    const binHz = frame.sampleRate / frame.fftSize;
    const cBin = freqToBin(freqHz, frame.fftSize, frame.sampleRate, frame.centerHz);
    const halfBins = bwHz / binHz / 2;
    return channelPowerDb(frame.db, cBin - halfBins, cBin + halfBins) + settings.dbmOffset;
  };

  // The wheel needs non-passive listeners (React's onWheel cannot
  // preventDefault). They read the service live, not the last render: a
  // fast wheel delivers several events between two renders.
  useEffect(() => {
    const pan = panRef.current;
    const panByWheel = (dxPx, widthPx) => {
      // Scrolling right shows what lies to the right: the view moves up.
      queueViewCenter(pan, service, panByPixels(pendingView(pan, service), -dxPx, widthPx));
    };

    const onScreenWheel = event => {
      // A control inside that handled the wheel itself keeps it, and the
      // actions menu is not the spectrum.
      const handled = event.defaultPrevented || Boolean(event.target?.closest?.('[data-sdr-actions]'));
      event.preventDefault();
      if (handled) return;
      const vfo = service.getActiveVfo();
      if (!vfo) return;
      if (event.ctrlKey || event.metaKey) {
        const steps = wheels.bandwidth.push(event);
        const next = steps ? bandwidthAfter(vfo, steps) : vfo.bandwidth;
        if (next !== vfo.bandwidth) service.setVfoBandwidth(vfo.id, next);
        return;
      }
      if (event.shiftKey) {
        const steps = wheels.shift.push(event);
        if (steps && passbandShiftApplies(vfo.mode)) {
          service.setVfoPassbandHz(vfo.id, vfo.passbandHz + steps * PASSBAND_WHEEL_STEP_HZ);
        }
        return;
      }
      if (wheels.screenAxis.axis(event) === 'x') {
        panByWheel(wheelPixels(event).x, layerRef.current?.getBoundingClientRect().width ?? 0);
        return;
      }
      const steps = wheels.tune.push(event);
      if (steps) {
        const target = snap(vfo.freqHz + steps * vfo.stepHz, vfo);
        guard(() => service.tune(vfo.id, target), vfo.id, target);
      }
    };

    const onAxisWheel = event => {
      event.preventDefault();
      const rect = freqTrackRef.current?.getBoundingClientRect();
      if (!rect) return;
      if (!event.ctrlKey && !event.metaKey && wheels.freqAxis.axis(event) === 'x') {
        panByWheel(wheelPixels(event).x, rect.width);
        return;
      }
      const steps = wheels.zoom.push(event);
      if (!steps) return;
      const view = { ...service.view };
      const widthHz = Math.min(service.captureWidthHz(), Math.max(VIEW_MIN_WIDTH_HZ, view.widthHz * 0.5 ** steps));
      if (widthHz === view.widthHz) return;
      const ratio = rect.width > 0 ? Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) : 0.5;
      const anchorHz = view.centerHz - view.widthHz / 2 + ratio * view.widthHz;
      const next = zoomAround(view, anchorHz, widthHz / view.widthHz);
      service.setViewWidth(next.widthHz);
      service.setViewCenter(next.centerHz);
    };

    const zones = [
      [specRowRef.current, onScreenWheel],
      [waterRowRef.current, onScreenWheel],
      [freqAxisRef.current, onAxisWheel],
      // The zoom bar (the capture overview) zooms as the axis above it
      // does; over the split, between the zoom bar and the waterfall, the
      // wheel tunes as it does on the waterfall.
      [zoomRowRef.current, onAxisWheel],
      [splitRef.current, onScreenWheel],
    ].filter(([el]) => el);
    for (const [el, fn] of zones) el.addEventListener('wheel', fn, { passive: false });
    return () => {
      for (const [el, fn] of zones) el.removeEventListener('wheel', fn);
      if (pan.frame) cancelAnimationFrame(pan.frame);
      pan.frame = 0;
      pan.centerHz = null;
      pan.widthHz = null;
    };
  }, [service, wheels, guard]);

  // Axis drag pans the view (pointer capture; the frame applies the last
  // position). The spectrum follows the pointer, measured from where the
  // drag began, so a clamped edge never drifts.
  const onAxisPointerDown = event => {
    if (event.button !== 0) return;
    const rect = freqTrackRef.current?.getBoundingClientRect();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.currentTarget.dataset.dragging = '';
    axisDragRef.current = {
      startX: event.clientX,
      centerHz: service.view.centerHz,
      widthHz: service.view.widthHz,
      trackPx: rect?.width ?? 0,
    };
  };
  const onAxisPointerMove = event => {
    const drag = axisDragRef.current;
    if (!drag) return;
    queueViewCenter(panRef.current, service, panByPixels(drag, event.clientX - drag.startX, drag.trackPx));
  };
  const onAxisPointerEnd = event => {
    axisDragRef.current = null;
    delete event.currentTarget.dataset.dragging;
  };

  // The focused spectrum's keys (the twins of the wheel and the axis drag).
  // Only on the group itself: a marker or chip inside keeps its own keys.
  const onOverlayKeyDown = event => {
    if (event.target !== event.currentTarget) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // The actions menu, at the active VFO (WCAG 2.1.1: the long press's and
    // the right-click's keyboard twin). Prevented, so the browser opens none.
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault();
      openActionsAtVfo();
      return;
    }
    const vfo = service.getActiveVfo();
    if (!vfo) return;
    const sign = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1 : -1;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      if (event.shiftKey) {
        const view = service.view;
        service.setViewCenter(view.centerHz + sign * view.widthHz / KEY_PAN_FRACTION);
        onAnnounce?.('view');
        return;
      }
      tuneSafely(vfo.id, snap(vfo.freqHz + sign * vfo.stepHz, vfo));
      onAnnounce?.('freq');
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const next = stepBandwidth(vfo.mode, vfo.bandwidth, sign);
      if (next !== vfo.bandwidth) service.setVfoBandwidth(vfo.id, next);
      onAnnounce?.('bw');
    }
  };

  // Tick steps follow the measured canvas box (ResizeObserver below).
  const [box, setBox] = useState({ w: 664, h: 200 });
  useEffect(() => {
    const layer = layerRef.current;
    if (!layer) return undefined;
    const resize = new ResizeObserver(entries => {
      const rect = entries[0]?.contentRect;
      if (rect) setBox({ w: Math.max(1, rect.width), h: Math.max(1, rect.height) });
    });
    resize.observe(layer);
    return () => resize.disconnect();
  }, []);
  // The share of the two rows the spectrum really has, for the split's
  // value text: a row held at its floor (a short window, a phone's 308 px
  // stack) draws another split than the one asked for. Null until measured.
  const [drawnPct, setDrawnPct] = useState(null);
  useEffect(() => {
    const spec = specRowRef.current;
    const water = waterRowRef.current;
    if (!spec || !water) return undefined;
    const resize = new ResizeObserver(() => {
      const a = spec.getBoundingClientRect().height;
      const b = water.getBoundingClientRect().height;
      setDrawnPct(a > 0 && b > 0 ? Math.round((100 * a) / (a + b)) : null);
    });
    resize.observe(spec);
    resize.observe(water);
    return () => resize.disconnect();
  }, []);
  // The ticks are spaced by the widest label as drawn (in full
  // screen at 1440 a label pushed in from the edge covered the next one):
  // measured from a hidden probe in the axis's own font, again when the
  // text's length or the fonts change; none closer than half a label to
  // either end, so no label is ever pushed inward.
  const probeText = [loHz, hiHz].map(f => fmt.freqMhz(Math.max(0, f), 2)).reduce((a, b) => (b.length > a.length ? b : a));
  const probeRef = useRef(null);
  const [labelPx, setLabelPx] = useState(0);
  useLayoutEffect(() => {
    const measure = () => {
      const width = probeRef.current?.getBoundingClientRect().width ?? 0;
      setLabelPx(prev => (Math.abs(prev - width) < 0.5 ? prev : width));
    };
    measure();
    let live = true;
    document.fonts?.ready?.then(() => { if (live) measure(); });
    return () => { live = false; };
  }, [probeText.length]);
  const { ticks: fTicks } = freqTicks(loHz, hiHz, box.w, 54, { labelPx, edgePx: labelPx / 2 });
  const { ticks: dTicks } = dbTicks(range.top, range.bottom, box.h);
  const bandSegs = settings.bandPlan ? segmentsInView(settings.region, loHz, hiHz) : [];
  // A segment narrower than its label + BAND_LABEL_PAD_PX hides the label.
  // Measured after layout, written straight to the DOM (React
  // does not own the attribute): a cut "SSB & C…" or "R…" said nothing.
  // Measured at once when the segments, the zoom, the width or the language
  // change (a label's fit changes with them); a pan only clips the end
  // segments, so it measures at most once an animation frame (before,
  // every pan frame measured, forcing a layout each time).
  const bandKey = bandSegs.map(seg => `${seg.fromHz}-${seg.toHz}`).join(' ');
  const bandFitRef = useRef(0);
  const fitBandLabels = () => {
    const track = bandTrackRef.current;
    if (!track) return;
    for (const seg of track.querySelectorAll('[data-band-seg]')) {
      const label = seg.querySelector('[data-band-label]');
      const tight = !label || label.getBoundingClientRect().width + BAND_LABEL_PAD_PX > seg.getBoundingClientRect().width;
      seg.toggleAttribute('data-tight', tight);
    }
  };
  useLayoutEffect(fitBandLabels, [bandKey, view.widthHz, box.w, tb]);
  useEffect(() => {
    if (bandFitRef.current) return;
    bandFitRef.current = requestAnimationFrame(() => {
      bandFitRef.current = 0;
      // It reads the DOM only: the frame's layout is the one to judge.
      fitBandLabels();
    });
  }, [loHz]);
  useEffect(() => () => {
    if (bandFitRef.current) cancelAnimationFrame(bandFitRef.current);
    bandFitRef.current = 0;
  }, []);
  const visibleBookmarks = settings.bookmarksOnSpectrum
    ? settings.bookmarks.filter(b => b.kind !== 'scene' && b.showOnSpectrum !== false && b.freqHz >= loHz && b.freqHz <= hiHz)
    : [];
  const offLeft = vfos.filter(v => v.freqHz < loHz);
  const offRight = vfos.filter(v => v.freqHz > hiHz);
  // An edge marker: inside the capture it pans the view to its VFO,
  // outside it asks for the VFO ("Re-centre here": requestVfo recentres or
  // asks first). A recording has nothing to re-centre: it only pans.
  const showVfo = vfo => {
    if (fileSession || service.isVfoInCapture(vfo.id)) service.setViewCenter(vfo.freqHz);
    else service.requestVfo(vfo.id);
  };
  const edgeName = vfo => t('edge.show', { id: vfo.id, freq: `${fmt.freqMhz(vfo.freqHz)} MHz` });
  // The top marker of each edge sits in the flags' row: its box (estimated
  // as the flags' are: about 7 px a character, plus the chevron and the
  // padding) keeps the flags off it.
  const edgeWidth = vfo => `${vfo.id} ${fmt.freqMhz(vfo.freqHz)}`.length * 7 + 26;
  const edgeBoxes = [];
  if (offLeft.length > 0) edgeBoxes.push({ left: 0, right: 4 + edgeWidth(offLeft[0]) + 2 });
  if (offRight.length > 0) edgeBoxes.push({ left: box.w - 4 - edgeWidth(offRight[0]) - 2, right: box.w });
  const shownMarkers = settings.showMarkers ? settings.markers.filter(m => m.freqHz >= loHz && m.freqHz <= hiHz) : [];
  // M1, M2…: the place among the frequency markers, in placement order
  // (session state; a removed marker renumbers the rest). Power probes have
  // no number.
  const markerNumbers = new Map();
  for (const m of settings.markers) if (m.type === 'marker') markerNumbers.set(m.id, markerNumbers.size + 1);
  const [m1, m2] = settings.markers.filter(m => m.type === 'marker');
  // A solo silences every other VFO; a muted VFO is silent whatever the solo.
  const soloAny = vfos.some(v => v.solo);
  const silenced = vfo => vfo.muted || (soloAny && !vfo.solo);
  // The flag's bookmark name: the matching bookmark's first part ("2 m calling").
  const bookmarkShort = vfo => {
    const bm = service.matchingBookmark(vfo.freqHz, vfo.stepHz);
    return bm ? bm.name.split('·')[0].trim() : null;
  };
  // M1→M2: the frequency and level differences. It ticks
  // with the 2 Hz frame snapshot, so it is plain text, never a live region;
  // the markers' own names carry their values.
  // A focused marker that goes away (deleted, or out of the view) must not
  // drop focus to <body>: the next marker takes it, else the one before,
  // else the spectrum group itself. Focusing either updates focusedMarker
  // through its own focus handler.
  const shownKey = shownMarkers.map(m => m.id).join(' ');
  useLayoutEffect(() => {
    const previous = shownIdsRef.current;
    const ids = shownKey === '' ? [] : shownKey.split(' ');
    shownIdsRef.current = ids;
    if (!focusedMarker || ids.includes(focusedMarker.id)) return;
    const at = previous.indexOf(focusedMarker.id);
    const next = previous.slice(at + 1).find(id => ids.includes(id))
      ?? previous.slice(0, Math.max(0, at)).reverse().find(id => ids.includes(id));
    const layer = layerRef.current;
    const target = next ? layer?.querySelector(`[data-marker-id="${next}"]`) : null;
    (target ?? layer)?.focus();
  }, [shownKey, focusedMarker]);

  let delta = null;
  if (settings.showMarkers && m2) {
    const a = dbAt(m1.freqHz);
    const b = dbAt(m2.freqHz);
    delta = {
      freq: t('markers.deltaFreq', { freq: formatSignedHz(m2.freqHz - m1.freqHz, fmt) }),
      levels: t('markers.deltaDb', {
        a: dbText(a, fmt),
        b: dbText(b, fmt),
        d: a === null || b === null ? NO_LEVEL : fmt.plus(Math.round(b) - Math.round(a), 0),
      }),
    };
  }

  return (
    <div ref={screenRef} className={S.screen}>
      {settings.bandPlan && (
        <div className={S.bandStrip} aria-hidden="true">
          <span className={S.gutter} />
          <span ref={bandTrackRef} className={S.bandTrack}>
            {bandSegs.map(seg => {
              const left = Math.max(0, freqToX(seg.fromHz, loHz, hiHz, 100));
              const right = Math.min(100, freqToX(seg.toHz, loHz, hiHz, 100));
              const label = bandLabel(tb, seg);
              // The name is the segment's tip whether or not the label fits
              // (measured below; the band plan list says it too).
              return (
                <span
                  key={`${seg.fromHz}`}
                  className={S.band}
                  style={{ left: `${left}%`, width: `${Math.max(0, right - left)}%` }}
                  title={label}
                  data-band-seg=""
                >
                  <span className={S.bandLabel} data-band-label="">{label}</span>
                </span>
              );
            })}
          </span>
          <span className={S.rail} />
        </div>
      )}
      {/* The airports the Aviation body lists: its own store and
          renders, nothing while there are none. */}
      <AirportLabels loHz={loHz} hiHz={hiHz} widthPx={box.w} />

      <div ref={specRowRef} className={S.specRow} style={{ flexGrow: settings.spectrumHeightPct }}>
        <div
          className={S.dbAxis}
          aria-hidden="true"
          data-testid="sdr-db-axis"
          title={t('axis.dbHint')}
          onDoubleClick={() => service.setDbMode('once')}
        >
          {dTicks.map(v => (
            <span key={v} className={S.dbTick} style={{ bottom: `${((v - range.bottom) / (range.top - range.bottom)) * 100}%` }}>
              {fmt.signed(v, 0)}
            </span>
          ))}
        </div>
        <div ref={wrapRef} className={S.canvasWrap} id="sdr-spectrum-canvas">
          <canvas ref={specCanvasRef} className={S.canvas} aria-hidden="true" />
          <SpectrumCanvas canvasRef={specCanvasRef} frozen={frozen} />
          <div
            ref={layerRef}
            className={S.overlay}
            data-testid="sdr-spectrum-overlay"
            role="group"
            tabIndex={0}
            aria-label={t('display.label')}
            aria-describedby={`${descId}-alt ${descId}-keys${coarse ? ` ${descId}-touch` : ''}${scanning ? ` ${descId}-scan` : ''}`}
            onKeyDown={onOverlayKeyDown}
            onFocus={event => {
              // The group itself took focus: no marker is focused any more.
              if (event.target === event.currentTarget) setFocusedMarker(null);
            }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={event => (isTouch(event) ? onTouchCancel(event) : onMouseCancel())}
            onLostPointerCapture={event => isTouch(event) && onTouchCaptureLost(event)}
            onContextMenu={event => onScreenContextMenu(event)}
            onPointerLeave={() => setHover(null)}
          >
            {scan.state !== 'idle' && scan.fromHz !== null && scan.stepHz !== null && (() => {
              const left = Math.max(0, freqToX(scan.fromHz, loHz, hiHz, 100));
              const right = Math.min(100, freqToX(scan.toHz, loHz, hiHz, 100));
              return right > left ? (
                <span
                  className={S.scanRange}
                  aria-hidden="true"
                  data-testid="sdr-scan-range"
                  style={{ left: `${left}%`, width: `${right - left}%` }}
                />
              ) : null;
            })()}
            {scan.state === 'holding' && scan.holdFreqHz !== null && scan.holdFreqHz >= loHz && scan.holdFreqHz <= hiHz && (
              <span
                className={S.scanFlag}
                aria-hidden="true"
                data-testid="sdr-scan-flag"
                style={{ left: `${freqToX(scan.holdFreqHz, loHz, hiHz, 100)}%` }}
              >
                {t('scan.holding', { freq: fmt.freqMhz(scan.holdFreqHz) })}
              </span>
            )}
            {scan.hops && scan.state === 'sweeping' && (
              <span className={S.scanSweeping} aria-hidden="true">
                {t('scan.sweeping', { from: fmt.freqMhz(scan.fromHz), to: fmt.freqMhz(scan.toHz) })}
              </span>
            )}
            {settings.armed && (
              <span className={S.armedHint} aria-hidden="true">
                {t(settings.armed === 'marker' ? 'markers.armed' : 'power.armed')}
              </span>
            )}
            {vfos.filter(inView).map(vfo => {
              const left = freqToX(vfo.freqHz - vfo.bandwidth / 2, loHz, hiHz, 100);
              const right = freqToX(vfo.freqHz + vfo.bandwidth / 2, loHz, hiHz, 100);
              return (
                <span
                  key={vfo.id}
                  className={S.passband + (vfo.id === activeVfo.id ? ` ${S.passActive}` : '')}
                  style={{
                    left: `${left}%`,
                    width: `${Math.max(0.4, right - left)}%`,
                    ['--vfo-color']: `var(${vfoColourToken(vfo.id)})`,
                  }}
                  aria-hidden="true"
                >
                  <span className={S.passWash} />
                </span>
              );
            })}
            <VfoFlags
              vfos={vfos}
              activeId={activeVfo.id}
              loHz={loHz}
              hiHz={hiHz}
              widthPx={box.w}
              service={service}
              bookmarkName={bookmarkShort}
              silenced={silenced}
              edgeBoxes={edgeBoxes}
            />
            {activeVfo && (
              <SquelchLine
                vfo={activeVfo}
                loHz={loHz}
                hiHz={hiHz}
                range={range}
                dbmOffset={settings.dbmOffset}
                widthPx={box.w}
                layerRef={layerRef}
                service={service}
              />
            )}
            {visibleBookmarks.map(bm => (
              <span
                key={bm.id}
                className={S.bookmark}
                style={{ left: `${freqToX(bm.freqHz, loHz, hiHz, 100)}%` }}
                aria-hidden="true"
              >
                <BookmarkIcon className={S.bookmarkIcon} aria-hidden="true" />
                <span className={S.bookmarkName}>{bm.name}</span>
              </span>
            ))}
            {shownMarkers.map(m => {
              const power = m.type === 'power';
              const value = power ? powerAt(m.freqHz, m.bwHz) : dbAt(m.freqHz);
              const n = markerNumbers.get(m.id);
              const db = dbText(value, fmt);
              // The name repeats the visible frequency and level (Label in
              // Name), with the level frozen while focused; no level, no ", — dBFS".
              const nameDb = focusedMarker?.id === m.id ? focusedMarker.db : db;
              const freq = markerMhz(m, fmt);
              const name = power
                ? t(nameDb === NO_LEVEL ? 'power.deleteNoLevel' : 'power.delete', { freq, db: nameDb })
                : t(nameDb === NO_LEVEL ? 'markers.deleteNamedNoLevel' : 'markers.deleteNamed', { n, freq, db: nameDb });
              return (
                <button
                  key={m.id}
                  type="button"
                  className={S.marker + (power ? ` ${S.markerPower}` : '')}
                  style={{ left: `${freqToX(m.freqHz, loHz, hiHz, 100)}%` }}
                  title={t('markers.delete')}
                  aria-label={name}
                  data-marker-id={m.id}
                  onFocus={() => setFocusedMarker({ id: m.id, db })}
                  onBlur={() => setFocusedMarker(f => (f?.id === m.id ? null : f))}
                  onClick={event => {
                    event.stopPropagation();
                    service.removeMarker(m.id);
                  }}
                  onPointerDown={event => event.stopPropagation()}
                >
                  {power ? t('power.value', { db }) : t('markers.value', { n, freq, db })}
                </button>
              );
            })}
            {delta && (
              <span className={S.delta} data-testid="sdr-marker-delta">
                <span>{delta.freq}</span>
                <span>{delta.levels}</span>
              </span>
            )}
            {offLeft.map((vfo, i) => (
              <button
                key={vfo.id}
                type="button"
                className={S.offScreen + ` ${S.offLeft}`}
                style={{ ['--vfo-color']: `var(${vfoColourToken(vfo.id)})`, ['--edge-row']: i }}
                onClick={() => showVfo(vfo)}
                onPointerDown={event => event.stopPropagation()}
              >
                {/* Named by a read twin, never an aria-label in another word
                    order than the shown text (label in name, SC 2.5.3). */}
                <VisuallyHidden>{edgeName(vfo)}</VisuallyHidden>
                <ChevronLeft aria-hidden="true" /><span aria-hidden="true">{vfo.id} {fmt.freqMhz(vfo.freqHz)}</span>
              </button>
            ))}
            {offRight.map((vfo, i) => (
              <button
                key={vfo.id}
                type="button"
                className={S.offScreen + ` ${S.offRight}`}
                style={{ ['--vfo-color']: `var(${vfoColourToken(vfo.id)})`, ['--edge-row']: i }}
                onClick={() => showVfo(vfo)}
                onPointerDown={event => event.stopPropagation()}
              >
                <VisuallyHidden>{edgeName(vfo)}</VisuallyHidden>
                <span aria-hidden="true">{fmt.freqMhz(vfo.freqHz)} {vfo.id}</span><ChevronRight aria-hidden="true" />
              </button>
            ))}
            {hover && (
              <span className={S.hoverLine} style={{ left: hover.x }} aria-hidden="true" />
            )}
          </div>
          {/* After the group in the DOM: Shift+Tab from its first item goes
              back to the spectrum, Tab past its last to the dB sliders. */}
          <SpectrumActions
            key={actions?.key}
            open={actions !== null}
            freqHz={actions?.freqHz}
            anchor={actions?.anchor}
            returnFocusRef={layerRef}
            onClose={closeActions}
            onAnnounce={onAnnounce}
          />
          {hover && (
            <span className={S.tooltip} style={{ left: hover.x }} aria-hidden="true">
              <span className={S.tooltipFreq}>{t('tooltip.freq', { freq: formatFreqGrouped(Math.round(hover.freqHz)) })}</span>
              <span className={S.tooltipDb}>
                {t('tooltip.db', { db: hover.db === null ? '—' : fmt.signed(Math.round(hover.db), 0) })}
              </span>
              {hover.narrow && <span className={S.tooltipDb}>{t('edge.zoomIn')}</span>}
            </span>
          )}
        </div>
        {!phone && (
          <div className={S.dbRail} data-testid="sdr-db-rail">
            <DbRange />
          </div>
        )}
      </div>

      <div
        ref={freqAxisRef}
        className={S.freqAxis}
        aria-hidden="true"
        title={t('axis.freqHint')}
        onPointerDown={onAxisPointerDown}
        onPointerMove={onAxisPointerMove}
        onPointerUp={onAxisPointerEnd}
        onPointerCancel={onAxisPointerEnd}
        onLostPointerCapture={onAxisPointerEnd}
      >
        <span className={S.gutter} />
        <span ref={probeRef} className={`${S.freqTick} ${S.tickProbe}`} aria-hidden="true">{probeText}</span>
        <span ref={freqTrackRef} className={S.freqTrack} data-testid="sdr-freq-axis">
          {fTicks.map(f => {
            // Centred on its tick, but never past either end of the canvas
            // (a phone's axis has no rail after it, and a label centred
            // on the last tick stuck out of the screen): the CSS clamps the
            // shift by the room on each side.
            const x = freqToX(f, loHz, hiHz, box.w);
            return (
              <span
                key={f}
                className={S.freqTick}
                style={{ left: `${freqToX(f, loHz, hiHz, 100)}%`, ['--x']: `${x}px`, ['--room']: `${box.w - x}px` }}
              >
                {fmt.freqMhz(f, 2)}
              </span>
            );
          })}
        </span>
        <span className={S.rail} />
      </div>

      <div ref={zoomRowRef} className={S.zoomRow}>
        <span className={S.gutter} />
        <ZoomScrollbar viewInfo={viewInfo} />
        <span className={S.rail} />
      </div>

      <SpectrumSplit ref={splitRef} stackRef={stackRef} drawnPct={drawnPct} />

      <div
        ref={waterRowRef}
        className={S.waterRow}
        data-testid="sdr-waterfall-row"
        style={{ flexGrow: 100 - settings.spectrumHeightPct }}
        onPointerDown={onWaterPointerDown}
        onPointerMove={onWaterPointerMove}
        onPointerUp={onWaterPointerUp}
        onPointerCancel={event => (isTouch(event) ? onTouchCancel(event) : onMouseCancel())}
        onLostPointerCapture={event => isTouch(event) && onTouchCaptureLost(event)}
        onPointerLeave={() => waterHoverRef.current?.leave()}
        onContextMenu={event => onScreenContextMenu(event, x => waterPoint(x, event.clientY)?.freqHz ?? null)}
      >
        <TimeAxis rowMeta={rowMeta} rowsPerSec={settings.waterfallRows} show={settings.timestamps} file={fileSession} fileStart={fileStart} />
        <div ref={waterWrapRef} className={`${S.canvasWrap} ${S.waterCanvas}`}>
          <canvas ref={waterCanvasRef} className={S.canvas} aria-hidden="true" />
          <WaterfallCanvas canvasRef={waterCanvasRef} frozen={frozen} rowMeta={rowMeta} />
          {/* Where each VFO is tuned: a line through the whole
              waterfall at its frequency in the live view, in its colour,
              the active one wider. Drawing only (aria-hidden, no pointer):
              a press goes on to the row and tunes. */}
          <span className={S.waterLines} aria-hidden="true">
            {vfos.filter(inView).map(vfo => (
              <span
                key={vfo.id}
                className={S.waterVfo}
                style={{
                  left: `${freqToX(vfo.freqHz, loHz, hiHz, 100)}%`,
                  ['--vfo-color']: `var(${vfoColourToken(vfo.id)})`,
                }}
                data-active={vfo.id === activeVfo.id ? 'true' : undefined}
                data-testid={`sdr-waterfall-vfo-${vfo.id}`}
              />
            ))}
          </span>
          <WaterHover handleRef={waterHoverRef} resolveRef={resolveWaterRef} file={fileSession} fileStart={fileStart} />
        </div>
        <div className={S.colourScale} aria-hidden="true">
          <span className={S.colourBar} style={{ background: verticalGradient(settings.colourMap) }} />
        </div>
      </div>
      <VisuallyHidden id={`${descId}-alt`}>{t('altNote')}</VisuallyHidden>
      <VisuallyHidden id={`${descId}-keys`}>{t('display.keys')}</VisuallyHidden>
      {coarse && <VisuallyHidden id={`${descId}-touch`}>{t('touchKeys')}</VisuallyHidden>}
      {/* Static text that changes only on a transition (start, hold, release, stop). */}
      {scanning && (
        <VisuallyHidden id={`${descId}-scan`}>
          {scan.state === 'holding' && scan.holdFreqHz !== null
            ? t('scan.describedHolding', { from: fmt.freqMhz(scan.fromHz), to: fmt.freqMhz(scan.toHz), freq: fmt.freqMhz(scan.holdFreqHz) })
            : t('scan.described', { from: fmt.freqMhz(scan.fromHz), to: fmt.freqMhz(scan.toHz) })}
        </VisuallyHidden>
      )}
    </div>
  );
}
