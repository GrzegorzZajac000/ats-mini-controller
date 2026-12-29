// App code (not a port).
// Follows: textbook line codes (Couch, "Digital and Analog Communication
// Systems", ch. 3: PWM, PPM, Manchester / bi-phase-L) and one-dimensional
// clustering of interval widths by ratio.
// The ISM pulse analyser: a pulse
// train's width histogram (short / long / gap), a coding guess and the bit
// string, which is LIVE ONLY (exports.js never writes a `bits` field).
// Generic: no protocol knowledge here; protocols read the result.

/** Two groups of widths whose means differ by less than this ratio are one cluster. */
export const CLUSTER_RATIO = 1.35;
/** Manchester's long interval is twice the short one, within this range. */
export const MANCHESTER_RATIO = Object.freeze([1.6, 2.4]);
const MAX_CLUSTERS = 4;

const meanOf = (xs, a, b) => {
  let sum = 0;
  for (let i = a; i < b; i++) sum += xs[i];
  return sum / (b - a);
};

/**
 * Widths grouped into clusters: [{ meanUs, count }] ascending. Split
 * recursively where the between-group variance of the log widths is
 * largest (Otsu's rule, in one dimension), while the two halves' means
 * differ by more than CLUSTER_RATIO: a stray width in between (noise,
 * jitter) does not join two clusters, as a nearest-neighbour chain would.
 */
export function clusterWidths(values) {
  const sorted = values.filter(v => v > 0).sort((a, b) => a - b);
  const logs = sorted.map(v => Math.log(v));
  const out = [];
  const split = (a, b, depth) => {
    const n = b - a;
    if (n === 0) return;
    let best = -1;
    let bestScore = 0;
    if (n >= 2 && depth < MAX_CLUSTERS - 1) {
      let left = 0;
      let total = 0;
      for (let i = a; i < b; i++) total += logs[i];
      for (let i = a + 1; i < b; i++) {
        left += logs[i - 1];
        const k = i - a;
        const d = left / k - (total - left) / (n - k);
        const score = k * (n - k) * d * d;
        if (score > bestScore) {
          bestScore = score;
          best = i;
        }
      }
    }
    if (best > 0 && meanOf(sorted, best, b) > meanOf(sorted, a, best) * CLUSTER_RATIO) {
      split(a, best, depth + 1);
      split(best, b, depth + 1);
    } else out.push({ meanUs: meanOf(sorted, a, b), count: n });
  };
  split(0, sorted.length, 0);
  return out;
}

/** The clusters that carry the code (≥ 2 members and ≥ 5 % of the widths). */
function main(clusters, n) {
  return clusters.filter(c => c.count >= 2 && c.count >= 0.05 * n);
}

const mid = (a, b) => Math.sqrt(a * b);

/** Bi-phase from the interval sequence, T the half-bit: a high-then-low pair is 1, low-then-high 0. */
function manchesterBits(marks, spaces, T) {
  const halves = [];
  for (let i = 0; i < marks.length; i++) {
    for (const [d, level] of [[marks[i], 1], [spaces[i], 0]]) {
      if (d === undefined) continue;
      const k = Math.round(d / T);
      // A width that is neither T nor 2T (a sync gap) stops the data; a
      // space's first half-bit is still a low half (the idle hides it).
      if (k < 1 || k > 2) {
        if (level === 0 && k > 2) halves.push(0);
        return bestPairs(halves);
      }
      for (let j = 0; j < k; j++) halves.push(level);
    }
  }
  // The train's last low half-bit is part of the silence after it.
  if (halves.at(-1) === 1) halves.push(0);
  return bestPairs(halves);
}

function bestPairs(halves) {
  let best = '';
  let bestBad = Infinity;
  for (const offset of [0, 1]) {
    let bits = '';
    let bad = 0;
    for (let i = offset; i + 1 < halves.length; i += 2) {
      if (halves[i] === halves[i + 1]) bad += 1;
      else bits += halves[i] ? '1' : '0';
    }
    if (bad < bestBad) {
      best = bits;
      bestBad = bad;
    }
  }
  return best;
}

/**
 * @param {{ atMs: number, modulation: 'ook'|'fsk', marks: number[], spaces: number[], gapUs: number }} train
 * @returns {{ atMs: number, modulation: string, coding: 'pwm'|'ppm'|'manchester'|'unknown',
 *   shortUs: number, longUs: number, gapUs: number, pulses: number, marks: number[], spaces: number[], bits: string }}
 */
export function analyseTrain(train) {
  const { marks, spaces } = train;
  const n = marks.length + spaces.length;
  const mC = main(clusterWidths(marks), marks.length);
  const sC = main(clusterWidths(spaces), spaces.length);
  const allC = main(clusterWidths([...marks, ...spaces]), n);
  const periods = clusterWidths(spaces.map((s, i) => marks[i] + s));
  let coding = 'unknown';
  let shortUs = allC[0]?.meanUs ?? 0;
  let longUs = allC.at(-1)?.meanUs ?? 0;
  let bits = '';
  const ratio = allC.length === 2 ? allC[1].meanUs / allC[0].meanUs : 0;
  // Bi-phase: marks AND spaces both take T and 2T.
  const manchester = allC.length === 2 && mC.length === 2 && sC.length === 2 && ratio >= MANCHESTER_RATIO[0] && ratio <= MANCHESTER_RATIO[1];
  const steadyPeriod = periods.length > 0 && Math.max(...periods.map(p => p.count)) >= 0.8 * spaces.length;
  if (mC.length === 2 && (steadyPeriod || !manchester)) {
    coding = 'pwm';
    [shortUs, longUs] = [mC[0].meanUs, mC[1].meanUs];
    const cut = mid(shortUs, longUs);
    bits = marks.map(m => (m > cut ? '1' : '0')).join('');
  } else if (mC.length === 1 && sC.length >= 2) {
    coding = 'ppm';
    [shortUs, longUs] = [sC[0].meanUs, sC[1].meanUs];
    const cut = mid(shortUs, longUs);
    // A space beyond 1.5 × long is a sync gap, not a bit.
    bits = spaces.filter(s => s < longUs * 1.5).map(s => (s > cut ? '1' : '0')).join('');
  } else if (manchester) {
    coding = 'manchester';
    [shortUs, longUs] = [allC[0].meanUs, allC[1].meanUs];
    bits = manchesterBits(marks, spaces, shortUs);
  }
  return {
    atMs: train.atMs,
    modulation: train.modulation,
    coding,
    shortUs: Math.round(shortUs),
    longUs: Math.round(longUs),
    gapUs: Math.round(train.gapUs ?? 0),
    pulses: marks.length,
    marks,
    spaces,
    bits,
  };
}
