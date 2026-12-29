'use client';

// App code (not a port).

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { SQUELCH_DBFS_MAX, SQUELCH_DBFS_MIN, SQUELCH_SNR_MAX_DB, VFO_MODE_LABELS, vfoColourToken } from '@/sdr/tuning';
import { freqToX } from '@/sdr/spectrumView';
import { getService } from '@/sdr/sdrStore';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { useSettingGuard } from '../settingFailure';
import { useSdrFormat } from '../useSdrFormat';
import S from './VfoFlags.module.scss';

// A flag's width, estimated from its text (label-small, 12 px): about 7 px
// a character, plus its padding, border and squelch dot. Estimated, not
// measured: the collapse rule then needs no layout pass, renders once and
// holds in a test as in a browser. Generous, so two flags that would touch
// collapse.
const FLAG_CHAR_PX = 7;
const FLAG_CHROME_PX = 22;
const LETTER_CHROME_PX = 12;
// No flag is smaller than this either way (WCAG 2.5.8, the CSS's min size).
const FLAG_MIN_PX = 24;
// No flag is wider than this (the CSS's max-width): a long bookmark name
// ends in an ellipsis instead of taking the whole row.
const FLAG_MAX_PX = 240;
// Room left between two flags (and a flag and an edge marker).
const FLAG_GAP_PX = 4;
// The squelch line is at least this wide on screen (a narrow passband's
// line is still a target) and its hit area this tall (WCAG 2.5.8).
const SQL_MIN_PX = 24;

/** "12.5k", "200k", "2.7k", "500Hz": the flag's short width. */
export function shortWidth(hz, fmt) {
  return fmt.compactHz(hz).replace(' kHz', 'k').replace(' MHz', 'M').replace(' Hz', 'Hz');
}

/**
 * " · REC" while the VFO is in the running file (an audio capture records
 * the speakers' mix, so every audible VFO; an IQ capture every VFO, muted
 * or not). Its own component: the recordings list changes on every
 * progress tick, and only these suffixes re-render for it.
 */
export function RecSuffix({ label, audible }) {
  const { iq, audio } = useRecKinds();
  return iq || (audio && audible) ? ` · ${label}` : null;
}

// What kinds of capture run ('iq|audio' as two booleans in a string): a
// state, not the progress, so the flags render on a start or a stop, never
// on a recording's tick (their widths count " · REC").
function subscribeRecordings(onChange) {
  eventBus.on('sdrRecordings', onChange);
  eventBus.on('sdrSettings', onChange);
  return () => {
    eventBus.off('sdrRecordings', onChange);
    eventBus.off('sdrSettings', onChange);
  };
}
function recKinds() {
  const active = (getService()?.recordings ?? []).filter(rec => rec.status === 'active');
  return `${active.some(rec => rec.kind === 'iq')}|${active.some(rec => rec.kind !== 'iq')}`;
}
function useRecKinds() {
  const key = useSyncExternalStore(subscribeRecordings, recKinds, () => 'false|false');
  const [iq, audio] = key.split('|');
  return { iq: iq === 'true', audio: audio === 'true' };
}

// The VFOs whose squelch is open, from the 10 Hz levels, as one string
// ("A C"): a state, not a level, so it changes (and renders) on a
// transition only. A VFO outside the capture is silent: closed.
function openIds(levels) {
  if (!levels) return '';
  return Object.keys(levels)
    .filter(id => levels[id]?.open === true && levels[id]?.outside !== true)
    .sort()
    .join(' ');
}

function useOpenSquelch() {
  const [open, setOpen] = useState(() => openIds(getService()?.lastLevels));
  useEffect(() => {
    const onLevels = levels => {
      const next = openIds(levels);
      setOpen(prev => (prev === next ? prev : next));
    };
    eventBus.on('sdrLevels', onLevels);
    return () => eventBus.off('sdrLevels', onLevels);
  }, []);
  return open;
}

/**
 * The VFO flags on the spectrum: at the top of the spectrum row,
 * at each VFO's passband start, "A · NFM 12.5k" with a squelch dot (filled =
 * open, a ring = closed, none = off: the name says so) in the VFO's colour beside the
 * letter (never the colour alone), then the matching bookmark's short name,
 * " · REC" and "(muted)" as the passband label said them. Each is a button
 * in the spectrum group named "VFO B, NFM, 12.5 kHz, squelch closed": the
 * name changes on a squelch transition (the dot's state), never on a level
 * tick, and the levels render nothing else here. Pressing it activates its
 * VFO (as a click on its passband does). Flags that would overlap
 * collapse to the letter (the name stays whole); the active flag is placed
 * first, drawn last and never collapses.
 */
export default function VfoFlags({ vfos, activeId, loHz, hiHz, widthPx, service, bookmarkName, silenced, edgeBoxes = [] }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrSpectrum');
  // The estimates against the font as drawn: the active flag (never
  // collapsed) is measured after layout, and the ratio of its natural width
  // to its estimate scales every estimate (a tablet's font ran wider than 7
  // px a character; jsdom measures nothing and keeps 1).
  const [scale, setScale] = useState(1);
  const activeRef = useRef(null);
  const open = useOpenSquelch().split(' ');
  const rec = useRecKinds();
  // The words a flag may end with, as they are measured.
  const recWord = ` · ${t('passband.rec')}`;
  const mutedWord = ` (${t('passband.muted')})`;
  const shown = vfos.filter(vfo => vfo.freqHz >= loHz && vfo.freqHz <= hiHz);

  // Place the active flag first, then the rest left to right: a flag whose
  // whole box would touch one placed already is a letter.
  const items = shown.map(vfo => {
    const short = bookmarkName(vfo);
    const quiet = silenced(vfo);
    const recording = rec.iq || (rec.audio && !quiet);
    const text = `${vfo.id} · ${VFO_MODE_LABELS[vfo.mode] ?? vfo.mode} ${shortWidth(vfo.bandwidth, fmt)}${short ? ` · ${short}` : ''}${recording ? recWord : ''}${quiet ? mutedWord : ''}`;
    return {
      vfo,
      short,
      // Anchored at the passband's start edge.
      x: freqToX(vfo.freqHz - vfo.bandwidth / 2, loHz, hiHz, widthPx),
      natural: text.length * FLAG_CHAR_PX + FLAG_CHROME_PX,
      full: Math.min(FLAG_MAX_PX, Math.max(FLAG_MIN_PX, (text.length * FLAG_CHAR_PX + FLAG_CHROME_PX) * scale)),
      letter: Math.max(FLAG_MIN_PX, (vfo.id.length * FLAG_CHAR_PX + LETTER_CHROME_PX) * scale),
    };
  });
  const activeNatural = items.find(item => item.vfo.id === activeId)?.natural ?? 0;
  useLayoutEffect(() => {
    const el = activeRef.current;
    // Its content's own width, uncut by the max-width (scrollWidth).
    const drawn = el?.scrollWidth ?? 0;
    if (!(drawn > 0) || !(activeNatural > 0)) return;
    const next = Math.max(1, drawn / activeNatural);
    if (Math.abs(next - scale) > 0.03) setScale(next);
  }, [activeNatural, scale]);
  // The edge markers share the first row: a flag never lies under one.
  // Two rows: a letter that finds no room in the first (a long active flag
  // in a narrow column, the edge marker on the other side) takes the second,
  // never a place under another flag, where its press would be the other's
  // and axe finds it obscured (the tablet sweep at 834 px).
  const rows = [edgeBoxes.map(box => ({ left: box.left, right: box.right + FLAG_GAP_PX })), []];
  const boxOf = (item, w) => {
    const left = Math.min(Math.max(0, item.x), Math.max(0, widthPx - w));
    return { left, right: left + w };
  };
  const hitsIn = (row, box) => row.find(other => box.left < other.right + FLAG_GAP_PX && box.right + FLAG_GAP_PX > other.left);
  // The box in `row` nearest to `start`: stepped past whatever it lands on,
  // to the right while the canvas has room, else to the left; null when
  // nothing in the row is free.
  const fit = (row, start, w) => {
    let box = start;
    for (let tries = 0; tries <= row.length; tries += 1) {
      const blocking = hitsIn(row, box);
      if (!blocking) return box;
      const right = blocking.right + FLAG_GAP_PX;
      const left = blocking.left - FLAG_GAP_PX - w;
      if (right + w <= widthPx && (tries === 0 || box.left <= right)) box = { left: right, right: right + w };
      else if (left >= 0) box = { left, right: left + w };
      else return null;
    }
    return hitsIn(row, box) ? null : box;
  };
  const order = [...items].sort((a, b) => (a.vfo.id === activeId ? -1 : b.vfo.id === activeId ? 1 : a.x - b.x));
  const layout = new Map();
  for (const item of order) {
    const active = item.vfo.id === activeId;
    let full = boxOf(item, item.full);
    // The active flag is placed first, against the edge markers only: it
    // steps off one rather than lie under it.
    if (active) full = fit(rows[0], full, item.full) ?? full;
    const clash = !active && Boolean(hitsIn(rows[0], full));
    let box = full;
    let row = 0;
    if (clash) {
      const letter = boxOf(item, item.letter);
      box = fit(rows[0], letter, item.letter);
      if (!box) {
        row = 1;
        box = fit(rows[1], letter, item.letter) ?? letter;
      }
    }
    rows[row].push(box);
    layout.set(item.vfo.id, { left: box.left, collapsed: clash, row });
  }

  return (
    <>
      {items
        .sort((a, b) => (a.vfo.id === activeId ? 1 : b.vfo.id === activeId ? -1 : 0))
        .map(({ vfo, short }) => {
          const { left, collapsed, row } = layout.get(vfo.id);
          const state = vfo.squelchEnabled === false ? 'off' : open.includes(vfo.id) ? 'open' : 'closed';
          const name = t('flag.name', {
            id: vfo.id,
            mode: VFO_MODE_LABELS[vfo.mode] ?? vfo.mode,
            bw: fmt.compactHz(vfo.bandwidth),
            state: t(`flag.${state}`),
          });
          const quiet = silenced(vfo);
          // Named by a read twin of the shown text: the shown "12.5k" and the
          // dots are not words, and an aria-label left out the bookmark name,
          // REC and "muted" the flag shows (label in name, SC 2.5.3).
          const spoken = [
            name,
            short,
            (rec.iq || (rec.audio && !quiet)) && t('passband.rec'),
            quiet && t('passband.muted'),
          ].filter(Boolean).join(', ');
          return (
            <button
              key={vfo.id}
              type="button"
              className={S.flag + (vfo.id === activeId ? ` ${S.active}` : '')}
              style={{ left, ['--vfo-color']: `var(${vfoColourToken(vfo.id)})` }}
              aria-current={vfo.id === activeId ? 'true' : undefined}
              data-collapsed={collapsed ? '' : undefined}
              data-row={row}
              ref={vfo.id === activeId ? activeRef : undefined}
              data-testid={`sdr-vfo-flag-${vfo.id}`}
              onPointerDown={event => event.stopPropagation()}
              onClick={event => {
                event.stopPropagation();
                service.requestVfo(vfo.id);
              }}
            >
              {state !== 'off' && <span className={S.dot} data-squelch={state} aria-hidden="true" />}
              <VisuallyHidden>{spoken}</VisuallyHidden>
              <span className={S.text} data-testid={`sdr-passband-label-${vfo.id}`} aria-hidden="true">
                {vfo.id}
                <span className={S.details}>
                  {` · ${VFO_MODE_LABELS[vfo.mode] ?? vfo.mode} ${shortWidth(vfo.bandwidth, fmt)}`}
                  {short ? ` · ${short}` : ''}
                  <RecSuffix label={t('passband.rec')} audible={!quiet} />
                  {quiet ? ` (${t('passband.muted')})` : ''}
                </span>
              </span>
            </button>
          );
        })}
    </>
  );
}

// The floor under an SNR squelch (the VFO's own noise, from the 10 Hz
// levels), in whole dB: the line moves when the floor moves by a dB, not on
// every tick.
function useFloorDb(vfoId, enabled) {
  const [floor, setFloor] = useState(() => {
    const level = getService()?.lastLevels?.[vfoId];
    return Number.isFinite(level?.floor) ? Math.round(level.floor) : null;
  });
  useEffect(() => {
    if (!enabled) return undefined;
    const onLevels = levels => {
      const level = levels?.[vfoId];
      if (!level || level.sweeping) return;
      const next = Number.isFinite(level.floor) ? Math.round(level.floor) : null;
      setFloor(prev => (prev === next ? prev : next));
    };
    eventBus.on('sdrLevels', onLevels);
    return () => eventBus.off('sdrLevels', onLevels);
  }, [vfoId, enabled]);
  return floor;
}

/**
 * The squelch line across the active VFO's passband at its
 * threshold: "Open on: level" at `squelchDbfs`, "Open on: SNR" at the
 * channel's noise floor plus `squelchSnrDb`, on the display's dB scale (the
 * dBm offset included), labelled "SQL −62" / "SQL SNR +8". A vertical mouse
 * or pen drag moves it in whole dB (1 dB a step, the field's own unit) and
 * writes the threshold through the setting guard; touch leaves it alone (a
 * touch on the spectrum pans and taps). It is a drawing with a pointer
 * handle, `aria-hidden` like the passbands: its keyboard and single-pointer
 * twin is the VFO bar's Squelch field. Nothing shows with the squelch off,
 * the VFO out of view or the threshold off the scale.
 */
export function SquelchLine({ vfo, loHz, hiHz, range, dbmOffset, widthPx, layerRef, service }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrSpectrum');
  const guard = useSettingGuard();
  const snr = vfo.squelchOpenOn === 'snr';
  const enabled = vfo.squelchEnabled !== false && vfo.freqHz >= loHz && vfo.freqHz <= hiHz;
  const floor = useFloorDb(vfo.id, enabled && snr);
  const dragRef = useRef(null);
  if (!enabled) return null;
  const thresholdDb = snr ? (floor === null ? null : floor + vfo.squelchSnrDb) : vfo.squelchDbfs;
  if (!Number.isFinite(thresholdDb)) return null;
  const span = range.top - range.bottom;
  const topPct = span > 0 ? ((range.top - (thresholdDb + dbmOffset)) / span) * 100 : -1;
  if (!(topPct >= 0 && topPct <= 100)) return null;
  let left = freqToX(vfo.freqHz - vfo.bandwidth / 2, loHz, hiHz, widthPx);
  let right = freqToX(vfo.freqHz + vfo.bandwidth / 2, loHz, hiHz, widthPx);
  if (right - left < SQL_MIN_PX) {
    const mid = (left + right) / 2;
    left = mid - SQL_MIN_PX / 2;
    right = mid + SQL_MIN_PX / 2;
  }
  const label = t('sql.line', { v: snr ? t('sql.snr', { v: `+${vfo.squelchSnrDb}` }) : fmt.signed(vfo.squelchDbfs, 0) });

  const write = value => {
    const id = vfo.id;
    guard('squelch', () => (snr ? service.setVfoSquelchSnrDb(id, value) : service.setVfoSquelchDb(id, value)), t('sql.failed'));
  };

  const onPointerDown = event => {
    // A touch (and a right-click) is the spectrum's: it bubbles on to the
    // group's handlers (a tap tunes, a long press opens the actions).
    if (event.pointerType === 'touch' || event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const height = layerRef.current?.getBoundingClientRect().height ?? 0;
    dragRef.current = {
      startY: event.clientY,
      start: snr ? vfo.squelchSnrDb : vfo.squelchDbfs,
      last: snr ? vfo.squelchSnrDb : vfo.squelchDbfs,
      dbPerPx: height > 0 ? span / height : 0,
    };
  };
  const onPointerMove = event => {
    const drag = dragRef.current;
    if (!drag) return;
    event.stopPropagation();
    // Up raises the threshold: the scale's top is the screen's top.
    const moved = (drag.startY - event.clientY) * drag.dbPerPx;
    const [min, max] = snr ? [0, SQUELCH_SNR_MAX_DB] : [SQUELCH_DBFS_MIN, SQUELCH_DBFS_MAX];
    const value = Math.min(max, Math.max(min, Math.round(drag.start + moved)));
    if (value === drag.last) return;
    drag.last = value;
    write(value);
  };
  const onPointerEnd = event => {
    if (!dragRef.current) return;
    event.stopPropagation();
    dragRef.current = null;
  };

  return (
    <span
      className={S.sqlLine}
      style={{ top: `${topPct}%`, left, width: right - left, ['--vfo-color']: `var(${vfoColourToken(vfo.id)})` }}
      aria-hidden="true"
      data-testid="sdr-squelch-line"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onLostPointerCapture={onPointerEnd}
    >
      <span className={S.sqlLabel}>{label}</span>
    </span>
  );
}
