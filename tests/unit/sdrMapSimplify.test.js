// App code (not a port).
import { describe, expect, it } from 'vitest';
import { effectiveAreas, simplify } from '@/sdr/decoders/mapSimplify.js';

// A wiggly open line and a wiggly closed ring, built deterministically.
function wiggle(n, { closed = false } = {}) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const r = 10 + Math.sin(t * 7) * 1.5 + Math.cos(t * 13) * 0.4;
    pts.push(closed ? [Math.cos(t) * r, Math.sin(t) * r] : [i * 0.5, Math.sin(i * 0.9) * 3 + Math.cos(i * 0.37)]);
  }
  if (closed) pts.push(pts[0].slice());
  return pts;
}
const key = p => `${p[0]},${p[1]}`;
const isSubset = (small, big) => {
  const set = new Set(big.map(key));
  return small.every(p => set.has(key(p)));
};
const isOrderedSubsequence = (small, big) => {
  let j = 0;
  for (const p of big) if (j < small.length && key(p) === key(small[j])) j++;
  return j === small.length;
};

describe('mapSimplify (Visvalingam–Whyatt)', () => {
  it('keeps both endpoints of an open line at any tolerance', () => {
    const line = wiggle(200);
    for (const tol of [0, 0.01, 1, 1e9]) {
      const out = simplify(line, tol);
      expect(out[0]).toEqual(line[0]);
      expect(out.at(-1)).toEqual(line.at(-1));
    }
    expect(simplify(line, 1e9)).toEqual([line[0], line.at(-1)]);
  });

  it('keeps a ring closed and with at least 4 points', () => {
    const ring = wiggle(300, { closed: true });
    for (const tol of [0, 0.05, 1, 100, 1e12]) {
      const out = simplify(ring, tol, { closed: true });
      expect(out[0]).toEqual(out.at(-1));
      expect(out.length).toBeGreaterThanOrEqual(4);
      expect(new Set(out.slice(0, -1).map(key)).size).toBe(out.length - 1);
    }
    expect(simplify(ring, 1e12, { closed: true })).toHaveLength(4);
  });

  it('drops a collinear point first and keeps the corners', () => {
    const line = [[0, 0], [1, 0], [2, 0], [2, 2]];
    expect(simplify(line, 1e-12)).toEqual([[0, 0], [2, 0], [2, 2]]);
  });

  it('reduces monotonically as the tolerance grows, each result inside the last', () => {
    for (const [pts, opts] of [[wiggle(500), {}], [wiggle(500, { closed: true }), { closed: true }]]) {
      let prev = simplify(pts, 0, opts);
      expect(prev).toHaveLength(pts.length);
      for (const tol of [0.001, 0.01, 0.05, 0.2, 1, 5, 50]) {
        const out = simplify(pts, tol, opts);
        expect(out.length).toBeLessThanOrEqual(prev.length);
        expect(isSubset(out, prev)).toBe(true);
        expect(isOrderedSubsequence(out, pts)).toBe(true);
        prev = out;
      }
      expect(prev.length).toBeLessThan(pts.length / 5);
    }
  });

  it('effective areas never fall below an earlier elimination (monotone)', () => {
    const line = wiggle(120);
    const areas = effectiveAreas(line);
    expect(areas[0]).toBe(Infinity);
    expect(areas.at(-1)).toBe(Infinity);
    // A point removed later never has a smaller area than one removed earlier:
    // sorting by area gives an elimination order that the threshold respects.
    for (const tol of [0.01, 0.3, 2]) {
      const kept = simplify(line, tol);
      const keptAreas = line.map((p, i) => areas[i]).filter(a => a >= tol);
      expect(kept).toHaveLength(keptAreas.length);
    }
  });

  it('is deterministic, ties included', () => {
    const square = [];
    for (let i = 0; i < 64; i++) {
      const t = (i / 64) * Math.PI * 2;
      square.push([Math.round(Math.cos(t) * 1000) / 100, Math.round(Math.sin(t) * 1000) / 100]);
    }
    square.push(square[0].slice());
    const a = simplify(square, 0.5, { closed: true });
    const b = simplify(square.map(p => p.slice()), 0.5, { closed: true });
    expect(a).toEqual(b);
    expect(simplify(wiggle(400), 0.1)).toEqual(simplify(wiggle(400), 0.1));
  });

  it('weights longitude by cos(latitude) when asked (geographic)', () => {
    // The same wiggle at the equator and at 70° N: in degrees the northern one
    // is as large, on the ground it is about a third as wide.
    const at = lat => [[0, lat], [0.5, lat + 0.01], [1, lat]];
    const equator = effectiveAreas(at(0), { geographic: true })[1];
    const north = effectiveAreas(at(70), { geographic: true })[1];
    expect(north / equator).toBeCloseTo(Math.cos((70 * Math.PI) / 180), 2);
  });
});
