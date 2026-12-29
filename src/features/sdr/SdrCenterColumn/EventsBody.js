'use client';

// App code (not a port).

import { Trash2 } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { formatFreqGrouped } from '@/functions/sdrFormat';
import Button from '@/ui/Button/Button';
import { nextIndex } from '@/ui/rovingFocus';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import cx from '@/ui/cx';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useTuneGuard } from '../tuneFailure';
import { clearWaterfallMarks, setMarksPaused, useWaterfallMarks } from '../waterfallMarks';
import { useSdrFormat } from '../useSdrFormat';
import { filePosition, useFileSession } from '../sdrFile';
import S from './EventsBody.module.scss';

const COLUMNS = ['time', 'freq', 'width', 'dur', 'source'];

/** 12:10:42 (UTC, 24 h) for a wall time in ms. */
const utcClock = atMs => new Date(atMs).toISOString().slice(11, 19);

// A mark on a recording's clock: its place in the file, and its
// UTC time when the file names its start.
const onFile = mark => mark.fileMs !== null && mark.fileMs !== undefined;

/**
 * The Events tab: the waterfall's marks as text, the canvas's
 * twin (WCAG 1.1.1). A grid like Signals in view (one tab stop on the
 * current row, ↑/↓/Home/End between rows, no wrap; Enter, Space or a click
 * tunes the active VFO to the event, snapped to its step, and says
 * `radio:tuneStarted`; an event outside today's capture then goes through
 * requestVfo's out-of-capture rule). Columns: Time (UTC), Frequency, Width,
 * Duration, Source. The list grows by itself, so it holds still while a
 * row has focus (2.2.2; the tab count holds with it), and "Clear" empties
 * it, focus staying on the grid (never <body>). Keys read the event's own
 * document: this body also lives in the PiP window.
 */
export default function EventsBody() {
  const t = useTranslations('SdrOutput');
  const fmt = useSdrFormat();
  const ts = useTranslations('SdrSpectrum');
  const { activeVfo, service } = useSdr();
  const guard = useTuneGuard();
  const live = useWaterfallMarks();
  const [held, setHeld] = useState(null);
  const [cursorId, setCursorId] = useState(null);
  const gridRef = useRef(null);
  const uid = useId();
  const captionId = `${uid}-caption`;
  const introId = `${uid}-intro`;
  const marks = held ?? live;
  // A recording's marks are timed in the file: so is the column.
  const fileSession = useFileSession();
  const cursor = marks.some(mark => mark.id === cursorId) ? cursorId : marks[0]?.id;

  useEffect(() => {
    setMarksPaused(held !== null);
    return () => setMarksPaused(false);
  }, [held]);

  // A row that had focus is gone (the ring dropped it while the list was
  // not held): focus goes to the grid, never <body>.
  const focusedRef = useRef(null);
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid || !focusedRef.current || marks.some(mark => mark.id === focusedRef.current)) return;
    focusedRef.current = null;
    const active = grid.ownerDocument.activeElement;
    if (!active || active === grid.ownerDocument.body) grid.focus();
  }, [marks]);

  const tuneTo = freqHz => {
    const vfo = activeVfo;
    if (!vfo) return;
    const target = vfo.stepSnap && vfo.stepHz > 0 ? Math.round(freqHz / vfo.stepHz) * vfo.stepHz : Math.round(freqHz);
    guard(() => service.tune(vfo.id, target), vfo.id, target).then(ok => {
      if (ok && !service.isVfoInCapture(vfo.id)) service.requestVfo(vfo.id);
    });
    eventBus.emit('radio:tuneStarted', { freqHz: target });
  };

  const onKeyDown = event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const row = event.target.closest?.('tr[data-mark-id]');
    if (!row || !event.currentTarget.contains(row)) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      tuneTo(Number(row.getAttribute('data-freq-hz')));
      return;
    }
    const all = [...event.currentTarget.querySelectorAll('tr[data-mark-id]')];
    const at = all.indexOf(row);
    const to = nextIndex(event.key, at, all.map(() => true), 'vertical');
    if (to === null || event.shiftKey) return;
    event.preventDefault();
    // A grid does not wrap (APG): the arrows stop at the first and last row.
    const wrapped = (event.key === 'ArrowDown' && to < at) || (event.key === 'ArrowUp' && to > at);
    if (!wrapped) all[to]?.focus();
  };

  const onFocus = event => {
    const row = event.target.closest?.('tr[data-mark-id]');
    if (!row) {
      // Focus rescued to the grid itself must not hold the list for good.
      setHeld(null);
      return;
    }
    // Held from the first row focused: the list it was focused in.
    setHeld(prev => prev ?? live);
    focusedRef.current = row.getAttribute('data-mark-id');
    setCursorId(focusedRef.current);
  };

  const onBlur = event => {
    if (event.relatedTarget && event.currentTarget.contains(event.relatedTarget)) return;
    setHeld(null);
    if (event.relatedTarget || event.currentTarget.ownerDocument.hasFocus()) focusedRef.current = null;
  };

  const clear = () => {
    clearWaterfallMarks();
    setHeld(null);
    focusedRef.current = null;
    setCursorId(null);
    gridRef.current?.focus();
  };

  const duration = mark => {
    if (mark.source === 'hit') return t('events.none');
    if (mark.endMs === null) return t('events.open');
    // A file mark lasts what the file says, whatever the playing speed.
    const ms = onFile(mark) && mark.fileEndMs !== null ? mark.fileEndMs - mark.fileMs : mark.endMs - mark.startMs;
    return t('events.dur', { s: fmt.number(ms / 1000, 1) });
  };
  const time = mark => {
    if (!onFile(mark)) return utcClock(mark.startMs);
    const pos = filePosition((mark.fileMs - (mark.fileStartMs ?? 0)) / 1000);
    return mark.fileStartMs === null ? pos : t('events.fileTime', { pos, utc: utcClock(mark.fileMs) });
  };

  return (
    <div className={S.events} data-testid="sdr-events">
      <div className={S.top}>
        <p id={introId} className={S.intro}>{t('events.intro')}</p>
        <Button variant="ghost" size="sm" icon={Trash2} onClick={clear}>{t('events.clear')}</Button>
      </div>
      <VisuallyHidden id={captionId}>{t('tabs.events')}</VisuallyHidden>
      <div className={S.scroll}>
        <table
          ref={gridRef}
          role="grid"
          className={S.grid}
          tabIndex={-1}
          aria-labelledby={captionId}
          aria-describedby={introId}
          aria-rowcount={Math.max(marks.length, 1) + 1}
          onKeyDown={onKeyDown}
          onFocus={onFocus}
          onBlur={onBlur}
        >
          <thead>
            <tr role="row" aria-rowindex={1}>
              {COLUMNS.map(col => (
                <th key={col} role="columnheader" scope="col" className={cx(S.head, S[col])}>
                  {t(`events.col.${col === 'time' && fileSession ? 'timeFile' : col}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {marks.length === 0 && (
              <tr role="row" aria-rowindex={2}>
                <td role="gridcell" colSpan={COLUMNS.length} className={S.empty}>{t('events.empty')}</td>
              </tr>
            )}
            {marks.map((mark, index) => (
              <tr
                key={mark.id}
                role="row"
                aria-rowindex={index + 2}
                tabIndex={mark.id === cursor ? 0 : -1}
                data-mark-id={mark.id}
                data-freq-hz={mark.freqHz}
                className={S.row}
                onClick={() => tuneTo(mark.freqHz)}
              >
                <td role="gridcell" className={cx(S.cell, S.time, onFile(mark) && S.timeFile)}>{time(mark)}</td>
                {/* Shown digits, read twin (label in name, SC 2.5.3). */}
                <td role="gridcell" className={cx(S.cell, S.freq)}>
                  <span aria-hidden="true">{formatFreqGrouped(mark.freqHz)}</span>
                  <VisuallyHidden>{t('events.tune', { freq: fmt.freqMhz(mark.freqHz) })}</VisuallyHidden>
                </td>
                <td role="gridcell" className={cx(S.cell, S.width)}>
                  {Number.isFinite(mark.widthHz) ? t('events.width', { w: fmt.number(mark.widthHz / 1000, 1) }) : t('events.none')}
                </td>
                <td role="gridcell" className={cx(S.cell, S.dur)}>{duration(mark)}</td>
                <td role="gridcell" className={cx(S.cell, S.source)}>{ts(`mark.${mark.source}`, { id: mark.vfoId ?? '' })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* Below the grid, its line always reserved (Signals' lesson: a note
          above the rows moved them under the pointer). */}
      <p className={S.note}>{held ? t('events.paused') : ''}</p>
    </div>
  );
}
