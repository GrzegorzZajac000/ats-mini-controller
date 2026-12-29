// App code (not a port).
// Follows: M. Visvalingam and J. D. Whyatt, "Line generalisation by repeated
// elimination of points", The Cartographic Journal 30 (1), 1993.
//
// Pure, no imports: scripts/build-map-data.mjs runs it under plain Node to
// simplify the Natural Earth lines before they are committed.

/** Twice the triangle area is enough to rank; halve once at the end. */
function triangleArea(a, b, c, geographic) {
  if (geographic) {
    const k = Math.cos((b[1] * Math.PI) / 180);
    return Math.abs((a[0] - c[0]) * k * (b[1] - a[1]) - (a[0] - b[0]) * k * (c[1] - a[1])) / 2;
  }
  return Math.abs((a[0] - c[0]) * (b[1] - a[1]) - (a[0] - b[0]) * (c[1] - a[1])) / 2;
}

// A binary min-heap of point indices keyed by area, ties broken by index, so
// the elimination order (and therefore the output) is deterministic.
function createHeap(areas) {
  const heap = [];
  const pos = new Int32Array(areas.length).fill(-1);
  const less = (i, j) => areas[heap[i]] < areas[heap[j]] || (areas[heap[i]] === areas[heap[j]] && heap[i] < heap[j]);
  const swap = (i, j) => {
    const t = heap[i];
    heap[i] = heap[j];
    heap[j] = t;
    pos[heap[i]] = i;
    pos[heap[j]] = j;
  };
  const up = i => {
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!less(i, p)) break;
      swap(i, p);
      i = p;
    }
  };
  const down = i => {
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < heap.length && less(l, m)) m = l;
      if (r < heap.length && less(r, m)) m = r;
      if (m === i) return;
      swap(i, m);
      i = m;
    }
  };
  return {
    get size() { return heap.length; },
    push(index) {
      heap.push(index);
      pos[index] = heap.length - 1;
      up(heap.length - 1);
    },
    pop() {
      const top = heap[0];
      const last = heap.pop();
      pos[top] = -1;
      if (heap.length) {
        heap[0] = last;
        pos[last] = 0;
        down(0);
      }
      return top;
    },
    update(index) {
      const i = pos[index];
      if (i < 0) return;
      up(i);
      down(pos[index]);
    },
  };
}

/**
 * The effective area of every point: the area at which Visvalingam–Whyatt
 * eliminates it, made monotone (a point never goes before one already gone).
 * Endpoints of an open line, a ring's first point and the last points that
 * keep a ring a triangle are Infinity: they are never removed.
 *
 * @param {number[][]} points [[x, y], …]; a closed ring repeats its first point last
 * @param {{ closed?: boolean, geographic?: boolean }} [options]
 *   geographic: x is longitude, y latitude, and x is weighted by cos(latitude)
 * @returns {Float64Array} one area per input point (the closing duplicate copies the first)
 */
export function effectiveAreas(points, { closed = false, geographic = false } = {}) {
  const total = points.length;
  const n = closed ? total - 1 : total; // distinct points
  const out = new Float64Array(total).fill(Infinity);
  const minKept = closed ? 3 : 2;
  if (n <= minKept) return out;
  const prev = new Int32Array(n);
  const next = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    prev[i] = i - 1;
    next[i] = i + 1;
  }
  if (closed) {
    prev[0] = n - 1;
    next[n - 1] = 0;
  } else {
    next[n - 1] = -1;
  }
  const areas = new Float64Array(n).fill(Infinity);
  const heap = createHeap(areas);
  // A ring keeps its first point (so it stays closed on it), a line both ends.
  const removable = i => i > 0 && (closed || i < n - 1);
  for (let i = 0; i < n; i++) {
    if (!removable(i)) continue;
    areas[i] = triangleArea(points[prev[i]], points[i], points[next[i]], geographic);
    heap.push(i);
  }
  let alive = n;
  let floor = 0;
  while (heap.size && alive > minKept) {
    const i = heap.pop();
    // Monotone: an elimination later than another never has a smaller area.
    const area = Math.max(areas[i], floor);
    floor = area;
    out[i] = area;
    alive--;
    const p = prev[i];
    const q = next[i];
    if (p >= 0) next[p] = q;
    if (q >= 0) prev[q] = p;
    for (const j of [p, q]) {
      if (j < 0 || !removable(j)) continue;
      areas[j] = triangleArea(points[prev[j]], points[j], points[next[j]], geographic);
      heap.update(j);
    }
  }
  if (closed) out[total - 1] = out[0];
  return out;
}

/**
 * Keep the points whose effective area is at least `tolerance`. A larger
 * tolerance keeps a subset of a smaller one's points.
 *
 * @param {number[][]} points
 * @param {number} tolerance area in the points' units squared (0 keeps all)
 * @param {{ closed?: boolean, geographic?: boolean }} [options]
 * @returns {number[][]} the kept points, in order (the same arrays, not copies)
 */
export function simplify(points, tolerance, options = {}) {
  if (!(tolerance > 0)) return points.slice();
  const areas = effectiveAreas(points, options);
  const kept = [];
  for (let i = 0; i < points.length; i++) if (areas[i] >= tolerance) kept.push(points[i]);
  return kept;
}
