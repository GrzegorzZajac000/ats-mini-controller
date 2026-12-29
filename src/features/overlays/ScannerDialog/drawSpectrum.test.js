import { describe, expect, it } from 'vitest';
import { drawSpectrum, indexToX, markerAt, strengthOf, xToIndex } from './drawSpectrum';

// A 2D context that records what was drawn.
function recorder() {
  const calls = [];
  const ctx = new Proxy({}, {
    get(target, key) {
      if (key === 'calls') return calls;
      if (key === 'measureText') return text => ({ width: text.length * 6 });
      if (key in target) return target[key];
      return (...args) => calls.push([key, target.fillStyle, ...args]);
    },
    set(target, key, value) {
      target[key] = value;
      return true;
    },
  });
  return ctx;
}

const COLORS = {
  strong: 'S', medium: 'M', weak: 'W', current: 'C', grid: 'G', baseline: 'B', chip: 'P', chipBorder: 'Q', text: 'T',
  markers: { eibi: 'E', pota: 'O', dxc: 'D', psk: 'K' },
};
const data = rssis => rssis.map((rssi, i) => ({ frequency: 9400000 + i * 5000, rssi }));

describe('drawSpectrum', () => {
  it('bands a reading as strong, medium or weak against the meter maximum', () => {
    expect(strengthOf(50, 60)).toBe('strong');
    expect(strengthOf(20, 60)).toBe('medium');
    expect(strengthOf(5, 60)).toBe('weak');
    expect(strengthOf(-3, 60)).toBe('weak');
  });

  it('maps grid points to bar centres and back', () => {
    expect(indexToX(0, 10, 100)).toBe(5);
    expect(xToIndex(5, 10, 100)).toBe(0);
    expect(xToIndex(99, 10, 100)).toBe(9);
    expect(xToIndex(-4, 10, 100)).toBe(0);
    expect(xToIndex(400, 10, 100)).toBe(9);
  });

  it('draws one bar per measured point, the current one in the foreground colour', () => {
    const ctx = recorder();
    drawSpectrum(ctx, { width: 300, height: 200, data: data([50, null, 20, 5]), current: 2, markers: [], colors: COLORS, rssiMax: 60, font: '12px x' });
    const bars = ctx.calls.filter(([op, fill, , , w]) => op === 'fillRect' && w < 300).map(([, fill]) => fill);
    expect(bars).toEqual(['S', 'C', 'W']);
  });

  it('labels stations as chips it can hit-test, and keeps a line for one that fits no row', () => {
    const ctx = recorder();
    const markers = [0, 0.1, 0.2, 0.3].map((idxF, i) => ({ idxF, kind: 'eibi', label: `Station ${i}`, freqHz: 9400000 + i }));
    const hits = drawSpectrum(ctx, { width: 300, height: 200, data: data([10, 10, 10, 10]), current: -1, markers, colors: COLORS, rssiMax: 60, font: '12px x' });
    expect(hits.boxes).toHaveLength(3);
    expect(hits.lines).toHaveLength(4);
    const chip = hits.boxes[1];
    expect(markerAt(hits, (chip.x1 + chip.x2) / 2, (chip.y1 + chip.y2) / 2)).toBe(markers[1]);
    // Near the fourth marker's line but on no chip: the line wins.
    expect(markerAt(hits, hits.lines[3].x + 3, 190)).toBe(markers[3]);
    expect(markerAt(hits, 290, 190)).toBeNull();
  });
});
