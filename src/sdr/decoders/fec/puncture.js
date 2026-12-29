// App code (not a port).
// Depuncturing for a punctured convolutional code (Cain, Clark & Geist,
// IEEE Trans. IT-25, 1979; Lin & Costello ch. 12): the receiver re-inserts "no information" at the
// positions the transmitter deleted. Protocol-free.
//
// Conventions: the mother code emits
// `motherN` bits a step; position j of the mother output stream (0-based,
// step-major, polynomial order) is kept when pattern[j mod period] is
// truthy (or keep(j mod period) is). The result is an Int8Array with the
// received soft values at the kept positions and 0 at the punctured ones,
// the convention of fec/viterbi.js (positive = 1, negative = 0, 0 = none).

/**
 * @param {ArrayLike<number>} soft received values for the kept positions, in order
 * @param {{ motherN: number, period: number, pattern?: ArrayLike<number>, keep?: (j: number) => boolean, length?: number }} options
 *   `length`: the mother bit count wanted (a multiple of motherN); default
 *   the smallest whole number of trellis steps holding all the input.
 * @returns {Int8Array}
 */
export function depuncture(soft, { motherN, period, pattern, keep, length } = {}) {
  if (!Number.isInteger(motherN) || motherN < 1) throw new Error('depuncture: motherN must be a positive integer');
  if (!Number.isInteger(period) || period < 1) throw new Error('depuncture: period must be a positive integer');
  let kept;
  if (pattern) {
    if (pattern.length !== period) throw new Error('depuncture: pattern must have `period` entries');
    kept = Array.from({ length: period }, (_, j) => !!pattern[j]);
  } else if (typeof keep === 'function') kept = Array.from({ length: period }, (_, j) => !!keep(j));
  else throw new Error('depuncture: give a pattern or keep(j)');
  const perPeriod = kept.filter(Boolean).length;
  if (perPeriod === 0) throw new Error('depuncture: the pattern keeps nothing');
  // Smallest whole number of steps that holds the input.
  let total = length;
  if (total === undefined) {
    total = 0;
    let have = 0;
    while (have < soft.length) {
      if (kept[total % period]) have++;
      total++;
    }
    total = Math.ceil(total / motherN) * motherN;
  } else if (!Number.isInteger(total) || total < 0 || total % motherN !== 0) throw new Error('depuncture: length must be a multiple of motherN');
  const out = new Int8Array(total);
  let at = 0;
  for (let j = 0; j < total; j++) {
    if (!kept[j % period]) continue;
    if (at >= soft.length) break;
    out[j] = soft[at++];
  }
  if (at < soft.length) throw new Error('depuncture: the input is longer than length holds');
  return out;
}
