// App code (not a port).
// A streaming sliding-correlation search for fixed sync words (the classic
// frame-synchronisation detector: Massey, "Optimum frame synchronization",
// IEEE Trans. Comm. 1972; Proakis, "Digital Communications", ch. 6.8):
// every position whose Hamming distance to a pattern is <= maxErrors is a
// hit. Protocol-free: the caller owns the patterns and the tolerance.
//
// Conventions:
// - Symbols are small integers; a position disagrees with a pattern when
//   the stream symbol differs from the pattern symbol (so a ternary stream
//   {+1, 0, −1} against ±1 patterns counts every 0 as an error).
// - push(symbols) consumes the next symbols of the stream and returns the
//   hits completed by them, ordered by position then pattern index:
//   { index, pos, errors }; `pos` is the absolute stream index of the
//   pattern's first symbol (0 = the first symbol after construction or the
//   last reset()).
// - A pattern that spans two pushes is found once, in the push that
//   completes it.

/**
 * @param {{ patterns: Int8Array[], maxErrors: number }} options
 * @returns {{ push(symbols: ArrayLike<number>): { index: number, pos: number, errors: number }[], reset(): void }}
 */
export function createSyncSearch({ patterns, maxErrors } = {}) {
  if (!Array.isArray(patterns) || patterns.length === 0) throw new Error('syncSearch: patterns must be a non-empty array');
  if (!Number.isInteger(maxErrors) || maxErrors < 0) throw new Error('syncSearch: maxErrors must be a non-negative integer');
  const pats = patterns.map(p => {
    if (!(p instanceof Int8Array) || p.length < 2) throw new Error('syncSearch: a pattern is an Int8Array of at least two symbols');
    return Int8Array.from(p);
  });
  const longest = Math.max(...pats.map(p => p.length));
  /** The last (longest − 1) symbols and the absolute index of the first one. */
  let tail = new Int8Array(0);
  let tailPos = 0;
  /** Per pattern: the first absolute start not yet tested. */
  const next = new Array(pats.length).fill(0);

  return {
    push(symbols) {
      const have = tail.length + symbols.length;
      const buf = new Int8Array(have);
      buf.set(tail);
      for (let i = 0; i < symbols.length; i++) buf[tail.length + i] = symbols[i];
      const end = tailPos + have;
      const hits = [];
      for (let index = 0; index < pats.length; index++) {
        const p = pats[index];
        const last = end - p.length; // the last absolute start that fits
        for (let start = Math.max(next[index], tailPos); start <= last; start++) {
          const at = start - tailPos;
          let errors = 0;
          for (let j = 0; j < p.length; j++) {
            if (buf[at + j] !== p[j] && ++errors > maxErrors) break;
          }
          if (errors <= maxErrors) hits.push({ index, pos: start, errors });
        }
        if (last + 1 > next[index]) next[index] = last + 1;
      }
      const keep = Math.min(have, longest - 1);
      tail = buf.slice(have - keep);
      tailPos = end - keep;
      return hits.length > 1 ? hits.sort((x, y) => x.pos - y.pos || x.index - y.index) : hits;
    },
    reset() {
      tail = new Int8Array(0);
      tailPos = 0;
      next.fill(0);
    },
  };
}
