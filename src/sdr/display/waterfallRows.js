// App code (not a port).
//
// The waterfall's row metadata: one entry per row the canvas drew,
// newest first, so the row y CSS px down the canvas is the row drawn y rows
// ago. Each entry says when the row was drawn (wall clock, for the UTC time
// ruler and the hover readout) and the view it was drawn in, so a click on
// an old row after a pan or a zoom maps through THAT row's view, not
// today's. The ring is exactly as tall as the canvas (`resize`): a row the
// canvas no longer shows is gone here too, and a canvas that grows back
// shows black where no entry claims a row.
//
// Each entry is six numbers, pushed by WaterfallCanvas for every row it
// draws: `push(atMs, centreHz, widthHz, captureHz, rateHz, fileMs)`, the
// wall time, the view (centre and width) the row was drawn in, the capture
// it came from (centre and sample rate, for the marks), and, with a
// recording as the source, the time IN the recording its frame showed
// (the frame's `fileMs`; NaN or absent on a live source,
// read back as null), which the ruler and the hover readout show. They live in
// preallocated typed arrays (one per field), so drawing a row allocates
// nothing; `rowAt(y, out)` fills the caller's object for the same reason
// (the marks pass reads rows every frame). Pure: no DOM, no clock.

/**
 * A ring of `capacity` rows. `push(atMs, centreHz, widthHz, captureHz,
 * rateHz, fileMs?)` adds the newest row; `rowAt(y, out?)` is the row y px
 * down (0 = the newest) as `{ atMs, centreHz, widthHz, captureHz, rateHz,
 * fileMs }` (`fileMs` null for a live row) (into
 * `out` when given), or null; `yOf(atMs)` is the row that shows the wall
 * time `atMs` (the newest drawn at or before it), or null once that row has
 * left the canvas; `resize(n)` keeps the newest min(size, n) rows; `clear()`
 * forgets them all.
 */
export function createRowMeta(capacity) {
  let cap = Math.max(1, Math.floor(capacity) || 1);
  let at = new Float64Array(cap);
  let centre = new Float64Array(cap);
  let width = new Float64Array(cap);
  let capture = new Float64Array(cap);
  let rate = new Float64Array(cap);
  let file = new Float64Array(cap);
  // Index of the newest entry, and how many entries are held.
  let head = -1;
  let count = 0;

  const slot = y => (head - y + cap * 2) % cap;

  return {
    push(atMs, centreHz, widthHz, captureHz, rateHz, fileMs = Number.NaN) {
      head = (head + 1) % cap;
      at[head] = atMs;
      centre[head] = centreHz;
      width[head] = widthHz;
      capture[head] = captureHz;
      rate[head] = rateHz;
      file[head] = Number.isFinite(fileMs) ? fileMs : Number.NaN;
      if (count < cap) count += 1;
    },
    rowAt(y, out = null) {
      const row = Math.floor(y);
      if (!Number.isFinite(row) || row < 0 || row >= count) return null;
      const i = slot(row);
      const target = out ?? {};
      target.atMs = at[i];
      target.centreHz = centre[i];
      target.widthHz = width[i];
      target.captureHz = capture[i];
      target.rateHz = rate[i];
      target.fileMs = Number.isNaN(file[i]) ? null : file[i];
      return target;
    },
    yOf(atMs) {
      if (count === 0 || !Number.isFinite(atMs)) return null;
      if (atMs < at[slot(count - 1)]) return null;
      // Times fall as y grows: the smallest y drawn at or before atMs.
      let lo = 0;
      let hi = count - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (at[slot(mid)] <= atMs) hi = mid;
        else lo = mid + 1;
      }
      return lo;
    },
    resize(next) {
      const size = Math.max(1, Math.floor(next) || 1);
      if (size === cap) return;
      const kept = Math.min(count, size);
      const fields = [at, centre, width, capture, rate, file].map(() => new Float64Array(size));
      // Oldest kept first, so the newest lands last (at the new head).
      for (let k = 0; k < kept; k++) {
        const i = slot(kept - 1 - k);
        fields[0][k] = at[i];
        fields[1][k] = centre[i];
        fields[2][k] = width[i];
        fields[3][k] = capture[i];
        fields[4][k] = rate[i];
        fields[5][k] = file[i];
      }
      [at, centre, width, capture, rate, file] = fields;
      cap = size;
      count = kept;
      head = kept - 1;
    },
    clear() {
      head = -1;
      count = 0;
    },
    size: () => count,
    capacity: () => cap,
  };
}
