'use client';

import { useEffect, useRef, useState, useCallback } from 'react';

/**
 * Cumulative top-offset for every item plus a trailing total height.
 * Pure and side-effect-free so it can be reasoned about / tested in isolation.
 * `itemHeight` is either a constant number or `(item, index) => number`.
 * Heights must be deterministic (no DOM measuring) so offsets are exact.
 */
export function computeOffsets(items, itemHeight) {
  const offsets = new Array(items.length + 1);
  offsets[0] = 0;
  const fn = typeof itemHeight === 'function';
  for (let i = 0; i < items.length; i++) {
    const h = fn ? itemHeight(items[i], i) : itemHeight;
    offsets[i + 1] = offsets[i] + h;
  }
  return offsets;
}

/**
 * Minimal windowed list — renders only items in the viewport plus an overscan
 * band. Supports either a uniform row height (a number) or per-item heights
 * (a function), positioning rows by computed prefix-sum offsets.
 */
export default function VirtualList({
  items,
  itemHeight,
  overscan = 6,
  className,
  renderItem,
  // Optional stable identity: `(item, index) => key`. Without it, rows are
  // keyed by index, which means an insertion or deletion re-points every
  // following DOM node at a NEIGHBOURING item — harmless for read-only lists,
  // but for a list with per-row buttons a focused button then silently
  // belongs to a different item (the logbook passes `entry => entry.id` for
  // exactly this reason). Index keys remain the default so the existing
  // consumers (EibiTab, SpotsTab) keep their behaviour unchanged.
  itemKey,
  // Opt-in list semantics. When `role="list"` is set, each windowed row gets
  // role="listitem" plus aria-setsize/aria-posinset so a screen reader hears
  // the true position ("3 of 812") even though most rows aren't in the DOM.
  role,
  'aria-label': ariaLabel,
}) {
  const scrollRef = useRef(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setViewportHeight(el.clientHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const onScroll = useCallback(e => {
    setScrollTop(e.currentTarget.scrollTop);
  }, []);

  const total = items.length;
  // Deterministic heights → cheap to recompute every render; this also picks up
  // a card growing/shrinking when it expands (the height fn closes over that).
  const offsets = computeOffsets(items, itemHeight);
  const totalHeight = offsets[total];

  // First item whose bottom edge is past the top of the viewport.
  let startIndex = total;
  {
    let lo = 0;
    let hi = total - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (offsets[mid + 1] > scrollTop) {
        startIndex = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
  }
  startIndex = Math.max(0, startIndex - overscan);

  // Walk forward until past the bottom edge, then pad by overscan.
  const bottom = scrollTop + viewportHeight;
  let endIndex = startIndex;
  while (endIndex < total && offsets[endIndex] < bottom) endIndex++;
  endIndex = Math.min(total, endIndex + overscan);

  const asList = role === 'list';
  const visible = [];
  for (let i = startIndex; i < endIndex; i++) {
    const top = offsets[i];
    const height = offsets[i + 1] - offsets[i];
    visible.push(
      <div
        key={itemKey ? itemKey(items[i], i) : i}
        role={asList ? 'listitem' : undefined}
        aria-setsize={asList ? total : undefined}
        aria-posinset={asList ? i + 1 : undefined}
        style={{ position: 'absolute', top, left: 0, right: 0, height, boxSizing: 'border-box' }}
      >
        {renderItem(items[i], i)}
      </div>
    );
  }

  return (
    <div ref={scrollRef} className={className} onScroll={onScroll} role={role} aria-label={ariaLabel} style={{ overflowY: 'auto', position: 'relative' }}>
      <div style={{ height: totalHeight, position: 'relative', width: '100%' }}>
        {visible}
      </div>
    </div>
  );
}
