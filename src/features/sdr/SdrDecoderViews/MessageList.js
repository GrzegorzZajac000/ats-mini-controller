'use client';

// App code (not a port).

import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import cx from '@/ui/cx';
import { useSdrFormat } from '../useSdrFormat';
import { PauseNote, PauseToggle, usePausedWhileFocused } from './usePausedWhileFocused';
import { messageParts, utcClock } from './viewFormat';
import S from './MessageList.module.scss';

/** At most this many messages are shown; older ones are counted, not kept. */
export const MESSAGE_CAP = 500;
// Fixed row heights (px), mirrored in MessageList.module.scss: windowing
// needs them exact. Two lines a row: time and frequency, then the text.
export const ROW_PX = 48;
export const ROW_PX_TOUCH = 56;
const HEAD_PX = 32;
const OVERSCAN = 4;
const FALLBACK_ROWS = 10;
const NONE = Object.freeze([]);

const COARSE = '(pointer: coarse)';
function subscribeCoarse(listener) {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const query = window.matchMedia(COARSE);
  query.addEventListener?.('change', listener);
  return () => query.removeEventListener?.('change', listener);
}
const coarseNow = () => (typeof window !== 'undefined' && !!window.matchMedia?.(COARSE)?.matches);

const MessageRow = memo(function MessageRow({ row, index, top, current, fmt, tRoot, encryptedText, none }) {
  const { text, meta } = row.encrypted ? { text: '', meta: '' } : messageParts(row, tRoot);
  const freq = Number.isFinite(row.freqHz) ? `${fmt.freqMhzExact(row.freqHz)} MHz` : none;
  return (
    <div
      role="row"
      aria-rowindex={index + 2}
      data-key={row.key}
      tabIndex={current ? 0 : -1}
      className={S.row}
      style={{ top }}
    >
      <span role="gridcell" className={S.time}>{Number.isFinite(row.atMs) ? utcClock(row.atMs) : none}</span>
      <span role="gridcell" className={S.freq}>{freq}</span>
      {/* An encrypted payload is never shown, only that it is encrypted. */}
      {row.encrypted
        ? <span role="gridcell" className={cx(S.text, S.encrypted)}>{encryptedText}</span>
        : (
          <span role="gridcell" className={S.text} title={meta ? `${meta} · ${text}` : text}>
            {meta ? <span className={S.meta}>{meta}</span> : null}
            <span className={S.message}>{text}</span>
          </span>
        )}
    </div>
  );
});

// The rows in the window plus the cursor row (kept mounted wherever it is,
// so focus never drops to <body> when the window scrolls past it). The only
// body that formats, so the render-count tests count it.
const ListBody = memo(function ListBody({ shown, first, last, cursorKey, rowPx }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrDecoderViews');
  const tRoot = useTranslations();
  const encryptedText = t('list.encrypted');
  const none = t('none');
  const cursorIndex = shown.findIndex(r => r.key === cursorKey);
  const out = [];
  const push = i => out.push(
    <MessageRow
      key={shown[i].key}
      row={shown[i]}
      index={i}
      top={i * rowPx}
      current={i === cursorIndex}
      fmt={fmt}
      tRoot={tRoot}
      encryptedText={encryptedText}
      none={none}
    />,
  );
  if (cursorIndex >= 0 && cursorIndex < first) push(cursorIndex);
  for (let i = first; i < last; i++) push(i);
  if (cursorIndex >= last) push(cursorIndex);
  return out;
});

/**
 * Decoded messages, newest first: a windowed grid with a
 * fixed row height, one tab stop on the current row (↑/↓, Page Up/Down,
 * Home/End, no wrap), at most MESSAGE_CAP rows with the rest counted. It
 * grows by itself, so it holds still while focus is inside and with the
 * Pause toggle (2.2.2); the note sits below it. Never a live region: the
 * messages are read by moving through them. A focused row that leaves
 * hands focus to the nearest row, else the grid, never <body>.
 *
 * Props: `rows` (DecoderRow[], newest LAST as the decoder appends them),
 * `dropped` (rows the decoder already dropped), `labelledBy` (the id of
 * the visible name), `onActivate?(row)` (Enter or a click on a row).
 */
export default function MessageList({ rows, dropped = 0, labelledBy, onActivate }) {
  const t = useTranslations('SdrDecoderViews');
  const uid = useId();
  const keysId = `${uid}-keys`;
  const rootRef = useRef(null);
  const scrollRef = useRef(null);
  const gridRef = useRef(null);
  const { held, inside, toggle, frozen } = usePausedWhileFocused(rootRef, rows);
  const all = frozen(rows) ?? NONE;
  const shown = useMemo(() => all.slice(-MESSAGE_CAP).reverse(), [all]);
  const over = Math.max(0, all.length - MESSAGE_CAP) + (Number.isFinite(dropped) ? dropped : 0);
  const coarse = useSyncExternalStore(subscribeCoarse, coarseNow, () => false);
  const rowPx = coarse ? ROW_PX_TOUCH : ROW_PX;

  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(0);
  useEffect(() => {
    const box = scrollRef.current;
    if (!box) return undefined;
    const measure = () => setViewport(box.clientHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  const height = viewport > 0 ? viewport : FALLBACK_ROWS * rowPx + HEAD_PX;
  const first = Math.max(0, Math.floor(Math.max(0, scrollTop - HEAD_PX) / rowPx) - OVERSCAN);
  const last = Math.min(shown.length, Math.ceil((scrollTop + height) / rowPx) + OVERSCAN);

  const [cursorKey, setCursorKey] = useState(null);
  const cursor = shown.some(r => r.key === cursorKey) ? cursorKey : shown[0]?.key ?? null;
  // The row that has (or last had) focus, for the rescue when it leaves.
  const focusedRef = useRef(null);
  const pendingFocus = useRef(null);

  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    if (pendingFocus.current) {
      const key = pendingFocus.current;
      pendingFocus.current = null;
      const row = grid.querySelector(`[data-key="${CSS.escape(key)}"]`);
      row?.focus();
      row?.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    const was = focusedRef.current;
    if (!was || shown.some(r => r.key === was.key)) return;
    focusedRef.current = null;
    const active = grid.ownerDocument.activeElement;
    // Focus went somewhere else on purpose: leave it there.
    if (active && active !== grid.ownerDocument.body && !grid.contains(active)) return;
    const near = shown[Math.max(0, Math.min(was.index, shown.length - 1))];
    if (!near) {
      grid.focus();
      return;
    }
    setCursorKey(near.key);
    const el = grid.querySelector(`[data-key="${CSS.escape(near.key)}"]`);
    // Not rendered (outside the window): the next render keeps the cursor row.
    if (el) el.focus();
    else pendingFocus.current = near.key;
  }, [shown, cursor]);

  const moveTo = useCallback(index => {
    const row = shown[index];
    if (!row) return;
    setCursorKey(row.key);
    pendingFocus.current = row.key;
    // Bring the window there, so the rows round it render too.
    const box = scrollRef.current;
    if (box) {
      const top = index * rowPx;
      const bottom = top + rowPx + HEAD_PX;
      if (top < box.scrollTop) box.scrollTop = top;
      else if (bottom > box.scrollTop + height) box.scrollTop = bottom - height;
      setScrollTop(box.scrollTop);
    }
  }, [shown, rowPx, height]);

  const onKeyDown = event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const row = event.target.closest?.('[role="row"][data-key]');
    if (!row || !event.currentTarget.contains(row)) return;
    const at = shown.findIndex(r => r.key === row.getAttribute('data-key'));
    if (at < 0) return;
    if (event.key === 'Enter' || event.key === ' ') {
      if (!onActivate) return;
      event.preventDefault();
      onActivate(shown[at]);
      return;
    }
    const page = Math.max(1, Math.floor((height - HEAD_PX) / rowPx));
    const to = {
      ArrowDown: at + 1, ArrowUp: at - 1, PageDown: at + page, PageUp: at - page, Home: 0, End: shown.length - 1,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    // A grid does not wrap (APG): the arrows stop at the ends.
    moveTo(Math.max(0, Math.min(shown.length - 1, to)));
  };

  const onFocus = event => {
    const row = event.target.closest?.('[role="row"][data-key]');
    if (!row) return;
    const key = row.getAttribute('data-key');
    focusedRef.current = { key, index: shown.findIndex(r => r.key === key) };
    if (key !== cursorKey) setCursorKey(key);
  };

  const onClick = event => {
    const row = event.target.closest?.('[role="row"][data-key]');
    if (!row || !onActivate) return;
    const found = shown.find(r => r.key === row.getAttribute('data-key'));
    if (found) onActivate(found);
  };

  return (
    <div className={S.root}>
      <div className={S.top}>
        <p id={keysId} className={S.keys}>{t('list.keys')}</p>
        <PauseToggle held={held} onToggle={toggle} />
      </div>
      <div ref={rootRef} className={S.frame}>
        <div
          ref={scrollRef}
          className={S.scroll}
          style={{ '--msg-row': `${rowPx}px`, '--msg-head': `${HEAD_PX}px` }}
          onScroll={event => setScrollTop(event.currentTarget.scrollTop)}
        >
          <div
            ref={gridRef}
            role="grid"
            tabIndex={-1}
            aria-labelledby={labelledBy}
            aria-describedby={keysId}
            aria-rowcount={shown.length + 1}
            aria-colcount={3}
            className={S.grid}
            onKeyDown={onKeyDown}
            onFocus={onFocus}
            onClick={onClick}
          >
            <div role="rowgroup" className={S.headGroup}>
              <div role="row" aria-rowindex={1} className={S.headRow}>
                <span role="columnheader" className={S.head}>{t('columns.time')}</span>
                <span role="columnheader" className={S.head}>{t('columns.frequency')}</span>
                <span role="columnheader" className={S.head}>{t('columns.text')}</span>
              </div>
            </div>
            <div role="rowgroup" className={S.body} style={{ height: Math.max(1, shown.length) * rowPx }}>
              {shown.length === 0
                ? (
                  <div role="row" aria-rowindex={2} className={S.emptyRow}>
                    <span role="gridcell" className={S.empty}>{t('list.empty')}</span>
                  </div>
                )
                : <ListBody shown={shown} first={first} last={last} cursorKey={cursor} rowPx={rowPx} />}
            </div>
          </div>
        </div>
      </div>
      <PauseNote held={held} inside={inside} className={S.note} />
      {over > 0 ? <p className={S.note}>{t('list.dropped', { count: over })}</p> : null}
    </div>
  );
}
