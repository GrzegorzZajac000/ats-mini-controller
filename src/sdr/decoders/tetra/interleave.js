// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// The
// (K,a) block interleavers for the receiver path, soft-safe: the PHY hands
// Viterbi soft values (Int8Array, positive = bit 1) while the code tables in
// tetra/codes.js hold the hard-bit maps. Both directions run through the one
// map b4(k) = b3(i) with k = 1 + ((a·i) mod K), i = 1 … K.
import { INTERLEAVERS } from './codes.js';

function shapeOf(bits, { k, a }) {
  if (!Number.isInteger(k) || !Number.isInteger(a) || bits.length !== k) {
    throw new Error('tetra interleave: bits must hold exactly K entries');
  }
}

/**
 * Type-3 to type-4 over any array-like (hard bits or soft values).
 * @returns {Uint8Array|Int8Array} matching the input kind.
 */
export function interleaveSoft(bits3, { k, a }) {
  shapeOf(bits3, { k, a });
  const out = bits3 instanceof Int8Array ? new Int8Array(k) : new Uint8Array(k);
  for (let j = 0; j < k; j++) out[(a * (j + 1)) % k] = bits3[j];
  return out;
}

/** Type-4 to type-3, the inverse map, over any array-like. */
export function deinterleaveSoft(bits4, { k, a }) {
  shapeOf(bits4, { k, a });
  const out = bits4 instanceof Int8Array ? new Int8Array(k) : new Uint8Array(k);
  for (let j = 0; j < k; j++) out[j] = bits4[(a * (j + 1)) % k];
  return out;
}

/** Channel name → its (K, a) map (bsch, schHd, schF). */
export function interleaverFor(channel) {
  const map = INTERLEAVERS[channel];
  if (!map) throw new Error(`tetra interleave: unknown channel ${channel}`);
  return map;
}
