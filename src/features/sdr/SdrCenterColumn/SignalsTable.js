'use client';

// App code (not a port).

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { formatFreqGrouped } from '@/functions/sdrFormat';
import { segmentAt } from '@/sdr/bandplan';
import { VFO_MODE_LABELS } from '@/sdr/tuning';
import { nextIndex } from '@/ui/rovingFocus';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import cx from '@/ui/cx';
import { useSdr } from '../SdrProvider/SdrProvider';
import { showOnce } from '../failureToast';
import { useTuneGuard } from '../tuneFailure';
import { bandLabel } from './BandPlanList';
import { useSdrFormat } from '../useSdrFormat';
import S from './SignalsTable.module.scss';

const COLUMNS = ['freq', 'level', 'width', 'bookmark', 'band'];
const TOAST_MS = 6000;

/** The one in `items` closest to `freqHz` (by `at(item)`) within `tolHz`, else null. */
function closest(items, freqHz, tolHz, at) {
  let best = null;
  let bestGap = Infinity;
  for (const item of items) {
    const gap = Math.abs(at(item) - freqHz);
    if (gap <= tolHz && gap < bestGap) {
      best = item;
      bestGap = gap;
    }
  }
  return best;
}

/**
 * The signals as a grid:
 * one tab stop (the current row), up/down/Home/End between rows, Enter or a
 * click tunes the active VFO, B saves the row as a bookmark. Focus in the
 * grid is reported through `onFocusWithin` so the list can hold the rows
 * still (WCAG 2.2.2). Keys read the event's own document (this grid also
 * lives in the PiP window), never `document`.
 *
 * Focus never ends on <body>: a focused row whose signal is gone when the
 * rows move again hands focus to the nearest row by frequency, else to the
 * grid itself.
 */
export default function SignalsTable({ signals, onFocusWithin, captionId, introId }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrSpectrum');
  const tb = useTranslations('SdrBandPlan');
  const { activeVfo, vfos, service, settings } = useSdr();
  const { toast: { showToast } } = useDeviceControlContext();
  const guard = useTuneGuard();
  const gridRef = useRef(null);
  const scrollRef = useRef(null);
  const headRef = useRef(null);
  const [cursorKey, setCursorKey] = useState(null);
  // The row that has (or last had) focus, for the rescue when it vanishes.
  const focusedRef = useRef(null);

  const bookmarks = (settings.bookmarks ?? []).filter(b => b.kind !== 'scene');
  const stepHz = activeVfo?.stepHz ?? 0;
  const region = settings.region;

  const cursor = signals.some(s => s.key === cursorKey) ? cursorKey : signals[0]?.key;

  const rowsOf = grid => [...grid.querySelectorAll('tr[data-signal-hz]')];

  useLayoutEffect(() => {
    const grid = gridRef.current;
    const was = focusedRef.current;
    if (!grid || !was || signals.some(s => s.key === was.key)) return;
    const active = grid.ownerDocument.activeElement;
    // Focus went somewhere else on purpose: leave it there.
    if (active && active !== grid.ownerDocument.body && !grid.contains(active)) {
      focusedRef.current = null;
      return;
    }
    const near = closest(signals, was.freqHz, Infinity, s => s.freqHz);
    focusedRef.current = null;
    if (near) {
      setCursorKey(near.key);
      grid.querySelector(`tr[data-key="${CSS.escape(near.key)}"]`)?.focus();
    } else {
      grid.focus();
    }
  }, [signals]);

  // The header may wrap to two lines (pl, de, it): the scroller's
  // scroll-padding follows its real height, so a row scrolled into view by
  // focus never ends up under the sticky header (WCAG 2.4.11).
  useLayoutEffect(() => {
    const head = headRef.current;
    const box = scrollRef.current;
    if (!head || !box) return undefined;
    const apply = () => box.style.setProperty('--signals-head', `${head.offsetHeight}px`);
    apply();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(apply);
    observer.observe(head);
    return () => observer.disconnect();
  }, []);

  const tuneTo = useCallback(freqHz => {
    guard(() => service.tune(activeVfo.id, freqHz), activeVfo.id, freqHz);
  }, [guard, service, activeVfo]);

  const saveBookmark = useCallback(freqHz => {
    const name = `${fmt.freqMhz(freqHz)} ${VFO_MODE_LABELS[activeVfo.mode]}`;
    const entry = service.addBookmark({ freqHz, mode: activeVfo.mode, bandwidthHz: null, name });
    if (entry) showToast(t('signals.saved', { name }), 'info', TOAST_MS, null, { live: 'polite' });
    else showOnce(showToast, 'signals:save', t('signals.saveFailed'));
  }, [service, activeVfo, showToast, t, fmt]);

  const onKeyDown = event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const row = event.target.closest?.('tr[data-signal-hz]');
    if (!row || !event.currentTarget.contains(row)) return;
    const freqHz = Number(row.getAttribute('data-signal-hz'));
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      tuneTo(freqHz);
      return;
    }
    if (event.key === 'b' || event.key === 'B') {
      // Handled here: the workspace's window B must not add a second one.
      event.preventDefault();
      if (!event.repeat) saveBookmark(freqHz);
      return;
    }
    const all = rowsOf(event.currentTarget);
    const at = all.indexOf(row);
    const to = nextIndex(event.key, at, all.map(() => true), 'vertical');
    if (to === null || event.shiftKey) return;
    event.preventDefault();
    // A grid does not wrap (APG): the arrows stop at the first and last row.
    const wrapped = (event.key === 'ArrowDown' && to < at) || (event.key === 'ArrowUp' && to > at);
    if (!wrapped) all[to]?.focus();
  };

  const onFocus = event => {
    const row = event.target.closest?.('tr[data-signal-hz]');
    // Only a row holding focus pauses the list: focus rescued to the grid
    // itself must not keep it still for good.
    onFocusWithin(!!row);
    if (!row) return;
    const key = row.getAttribute('data-key');
    focusedRef.current = { key, freqHz: Number(row.getAttribute('data-signal-hz')) };
    setCursorKey(key);
  };

  const onBlur = event => {
    const grid = event.currentTarget;
    if (event.relatedTarget && grid.contains(event.relatedTarget)) return;
    onFocusWithin(false);
    // A window that lost focus blurs its element but keeps it active: keep
    // the row for the rescue then. Focus that went elsewhere clears it.
    if (event.relatedTarget || grid.ownerDocument.hasFocus()) focusedRef.current = null;
  };

  return (
    <div className={S.scroll} ref={scrollRef}>
      <table
        ref={gridRef}
        role="grid"
        className={S.grid}
        tabIndex={-1}
        aria-labelledby={captionId}
        aria-describedby={introId}
        aria-rowcount={Math.max(signals.length, 1) + 1}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onBlur={onBlur}
      >
        <thead ref={headRef}>
          <tr role="row" aria-rowindex={1}>
            {COLUMNS.map(col => (
              <th key={col} role="columnheader" scope="col" className={cx(S.head, S[col])}>{t(`signals.col.${col}`)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {signals.length === 0 && (
            <tr role="row" aria-rowindex={2}>
              <td role="gridcell" colSpan={COLUMNS.length} className={S.empty}>{t('signals.empty')}</td>
            </tr>
          )}
          {signals.map((sig, index) => {
            // A VFO "sits on" the signal inside half its own bandwidth. The
            // tuned row is the ACTIVE VFO's; another VFO there is only named.
            const sits = v => Math.abs(v.freqHz - sig.freqHz) <= (v.bandwidth ?? 0) / 2;
            const tuned = !!activeVfo && sits(activeVfo);
            const onVfo = tuned
              ? activeVfo
              : vfos.filter(sits).sort((x, y) => Math.abs(x.freqHz - sig.freqHz) - Math.abs(y.freqHz - sig.freqHz))[0] ?? null;
            const mark = closest(bookmarks, sig.freqHz, Math.max(stepHz / 2, sig.widthHz / 2), b => b.freqHz);
            const bookmarkText = mark ? mark.name : (onVfo ? null : t('signals.none'));
            const vfoText = onVfo ? (mark ? t('signals.vfoSuffix', { id: onVfo.id }) : t('signals.onVfo', { id: onVfo.id })) : null;
            const segment = segmentAt(region, sig.freqHz);
            const band = segment ? bandLabel(tb, segment) : t('signals.none');
            return (
              <tr
                key={sig.key}
                role="row"
                aria-rowindex={index + 2}
                tabIndex={sig.key === cursor ? 0 : -1}
                data-signal-hz={sig.freqHz}
                data-key={sig.key}
                data-tuned={tuned ? '' : undefined}
                aria-current={tuned ? 'true' : undefined}
                className={cx(S.row, tuned && S.tuned)}
                onClick={() => tuneTo(sig.freqHz)}
              >
                {/* The ten-digit readout is shown, its locale-MHz twin is read:
                    the cell is named by its content, never an aria-label the
                    shown digits are missing from (label in name, SC 2.5.3). */}
                <td role="gridcell" className={cx(S.cell, S.freq)}>
                  <span aria-hidden="true">{formatFreqGrouped(sig.freqHz)}</span>
                  <VisuallyHidden>{t('signals.tune', { freq: `${fmt.freqMhz(sig.freqHz)} MHz` })}</VisuallyHidden>
                </td>
                <td role="gridcell" className={cx(S.cell, S.level)}>{t('signals.level', { db: fmt.signed(Math.round(sig.db), 0) })}</td>
                <td role="gridcell" className={cx(S.cell, S.width)}>{t('signals.width', { w: fmt.number(sig.widthHz / 1000, 1) })}</td>
                <td role="gridcell" className={cx(S.cell, S.bookmark)}>
                  <span className={S.bm}>
                    {bookmarkText !== null && <span className={S.bmName}>{bookmarkText}</span>}
                    {bookmarkText !== null && vfoText !== null && ' '}
                    {vfoText !== null && <span className={S.bmVfo}>{vfoText}</span>}
                  </span>
                </td>
                <td role="gridcell" className={cx(S.cell, S.band)}>{band}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
