import { describe, expect, it } from 'vitest';
import { formatRate } from '@/functions/sdrFormat';
import { fitKey, ringLabelCollides } from './map/MapCanvas';
import { destination, fitBounds } from './map/mapProjection';

describe('map initial view', () => {
  it('the key changes when the receiver or the first point arrives, not when points move', () => {
    const rx = { lat: 52, lon: 21 };
    expect(fitKey(null, [])).not.toBe(fitKey(rx, []));
    expect(fitKey(rx, [])).not.toBe(fitKey(rx, [{ lat: 1, lon: 2 }]));
    expect(fitKey(rx, [{ lat: 1, lon: 2 }])).toBe(fitKey(rx, [{ lat: 3, lon: 4 }, { lat: 5, lon: 6 }]));
  });

  it('receiver plus its widest ring fits far tighter than the world', () => {
    const rx = { lat: 52, lon: 21 };
    const pts = [rx, ...[0, 90, 180, 270].map(b => destination(rx, b, 200))];
    const world = fitBounds([], { width: 900, height: 500, margin: 28 });
    const fit = fitBounds(pts, { width: 900, height: 500, margin: 28 });
    expect(fit.pxPerDeg).toBeGreaterThan(world.pxPerDeg * 10);
  });

  it('a ring label on the receiver label is dropped; a distant one stays', () => {
    const rx = { x: 400, y: 200 };
    expect(ringLabelCollides({ x: 400, y: 192 }, rx)).toBe(true);
    expect(ringLabelCollides({ x: 400, y: 100 }, rx)).toBe(false);
    expect(ringLabelCollides({ x: 700, y: 192 }, rx)).toBe(false);
  });
});

describe('sample rate text', () => {
  it('has at most one decimal under 100 kS/s and none above', () => {
    expect(formatRate(266666.67)).toBe('267 kS/s');
    expect(formatRate(72727.27)).toBe('72.7 kS/s');
    expect(formatRate(72727.27, 'de')).toBe('72,7 kS/s');
    expect(formatRate(2400000)).toBe('2.4 MS/s');
  });
});
