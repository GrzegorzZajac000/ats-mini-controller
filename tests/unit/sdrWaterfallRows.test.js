/* Contract: the waterfall's row metadata. One entry per drawn row,
 * newest first: y px down the canvas is the row drawn y rows ago, so a
 * click on an old row maps through the view THAT row was drawn in, and a
 * wall time maps back to the row that shows it (the waterfall marks). The ring
 * is as tall as the canvas: a resize keeps the newest rows, nothing more. */
import { describe, expect, it } from 'vitest';
import { createRowMeta } from '@/sdr/display/waterfallRows';
import { timeTicks } from '@/sdr/spectrumView';

// 25 rows a second: one row every 40 ms of wall time.
const T0 = Date.UTC(2026, 9, 16, 12, 10, 0);
// A live row has no file time (null); a recording's rows carry it.
const row = (i, extra = {}) => ({ atMs: T0 + i * 40, centreHz: 145_500_000, widthHz: 600_000, captureHz: 145_400_000, rateHz: 2_400_000, fileMs: null, ...extra });
// push() takes the five numbers, not an object (one row drawn = no allocation).
const pushRow = (meta, r) => meta.push(r.atMs, r.centreHz, r.widthHz, r.captureHz, r.rateHz);

function filled(capacity, count, extra) {
  const meta = createRowMeta(capacity);
  for (let i = 0; i < count; i++) pushRow(meta, row(i, extra));
  return meta;
}

describe('createRowMeta', () => {
  it('rowAt(y) is the row drawn y rows ago; nothing before the first row or past the last', () => {
    const meta = filled(200, 50);
    expect(meta.size()).toBe(50);
    expect(meta.rowAt(0)).toEqual(row(49));
    expect(meta.rowAt(10)).toEqual(row(39));
    expect(meta.rowAt(49)).toEqual(row(0));
    expect(meta.rowAt(50)).toBeNull();
    expect(meta.rowAt(-1)).toBeNull();
    // A pointer between two device pixels is on the row it is over.
    expect(meta.rowAt(10.7)).toEqual(row(39));
  });

  it('yOf(atMs) inverts rowAt: the newest row drawn at or before the time', () => {
    const meta = filled(200, 50);
    for (const y of [0, 1, 17, 49]) expect(meta.yOf(meta.rowAt(y).atMs)).toBe(y);
    // Between two rows: the older one shows it.
    expect(meta.yOf(meta.rowAt(17).atMs + 20)).toBe(17);
    // Newer than the newest row: the top row; older than the oldest kept row: gone.
    expect(meta.yOf(T0 + 10_000)).toBe(0);
    expect(meta.yOf(T0 - 1)).toBeNull();
    expect(createRowMeta(10).yOf(T0)).toBeNull();
  });

  it('capacity bounds memory: the oldest rows fall off the bottom', () => {
    const meta = filled(100, 1000);
    expect(meta.size()).toBe(100);
    expect(meta.rowAt(0)).toEqual(row(999));
    expect(meta.rowAt(99)).toEqual(row(900));
    expect(meta.rowAt(100)).toBeNull();
    expect(meta.yOf(row(899).atMs)).toBeNull();
  });

  it('a resize keeps the newest rows (the canvas keeps its top rows) and grows without inventing any', () => {
    const meta = filled(200, 150);
    meta.resize(60);
    expect(meta.size()).toBe(60);
    expect(meta.rowAt(0)).toEqual(row(149));
    expect(meta.rowAt(59)).toEqual(row(90));
    expect(meta.rowAt(60)).toBeNull();
    // Taller again: the rows cut off are not back (the canvas lost them too).
    meta.resize(300);
    expect(meta.size()).toBe(60);
    pushRow(meta, row(150));
    expect(meta.rowAt(0)).toEqual(row(150));
    expect(meta.rowAt(60)).toEqual(row(90));
    expect(meta.capacity()).toBe(300);
  });

  it('rowAt(y, out) fills and returns the caller\'s object (the marks pass reads rows every frame)', () => {
    const meta = filled(50, 10, { centreHz: 145_600_000 });
    const out = { atMs: 0, centreHz: 0, widthHz: 0, captureHz: 0, rateHz: 0 };
    expect(meta.rowAt(3, out)).toBe(out);
    expect(out).toEqual(row(6, { centreHz: 145_600_000 }));
    expect(meta.rowAt(10, out)).toBeNull();
  });

  it('a recording\'s row carries the file time it shows (the ruler and the hover read it); a live row has none', () => {
    const meta = createRowMeta(100);
    const FILE0 = Date.UTC(2026, 9, 24, 12, 10, 42);
    for (let i = 0; i < 30; i++) {
      const r = row(i);
      // At 2× the file time runs twice as fast as the wall clock.
      meta.push(r.atMs, r.centreHz, r.widthHz, r.captureHz, r.rateHz, FILE0 + i * 80);
    }
    expect(meta.rowAt(0)).toEqual(row(29, { fileMs: FILE0 + 29 * 80 }));
    expect(meta.rowAt(29).fileMs).toBe(FILE0);
    // yOf stays on the wall clock (the marks are placed by it).
    expect(meta.yOf(row(10).atMs)).toBe(19);
    // A resize keeps each kept row's file time.
    meta.resize(10);
    expect(meta.rowAt(9).fileMs).toBe(FILE0 + 20 * 80);
    // A live row pushed after it (five numbers) has no file time, and a
    // reused `out` does not keep the previous row's.
    pushRow(meta, row(30));
    const out = {};
    meta.rowAt(1, out);
    expect(out.fileMs).toBe(FILE0 + 29 * 80);
    meta.rowAt(0, out);
    expect(out.fileMs).toBeNull();
  });

  it('clear() forgets every row', () => {
    const meta = filled(20, 5);
    meta.clear();
    expect(meta.size()).toBe(0);
    expect(meta.rowAt(0)).toBeNull();
  });
});

describe('timeTicks edge margin (the clock ruler)', () => {
  it('drops the ticks closer than edgePx to either edge, so no label is cut at the top', () => {
    const plain = timeTicks(25, 296, 96);
    expect(plain.ticks[0]).toEqual({ y: 0, seconds: 0 });
    const ruler = timeTicks(25, 296, 96, { edgePx: 12 });
    expect(ruler.stepSec).toBe(plain.stepSec);
    expect(ruler.ticks.length).toBeGreaterThan(0);
    for (const tick of ruler.ticks) {
      expect(tick.y).toBeGreaterThanOrEqual(12);
      expect(tick.y).toBeLessThanOrEqual(296 - 12);
    }
    expect(ruler.ticks).toEqual(plain.ticks.filter(t => t.y >= 12 && t.y <= 284));
  });
});
