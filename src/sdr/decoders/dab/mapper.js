// Ported from williamyang98/DAB-Radio (MIT licence) src/ofdm/dab_mapper_ref.cpp.
// Copyright (c) 2022 William Yang
// Modified by Grzegorz Zając for ATS Mini Controller (2026): C++ to JS, mode I only, the map returned as an Int32Array.
// ETSI EN 300 401 §14.6.1, frequency interleaving: Π(0) = 0,
// Π(i) = (13 Π(i − 1) + K − 1) mod N with K = N/4 (mode I: N = 2048, 511);
// the values in [N/2 − 768, N/2 + 768] other than N/2, in order, give the
// carrier of each QPSK symbol.

import { MODE_I } from './prs.js';

/**
 * QPSK symbol n → the index of its data carrier (0..1535: carriers −768..−1
 * then 1..768).
 * @returns {Int32Array}
 */
export function carrierMap() {
  const N = MODE_I.fft;
  const K = N / 4;
  const nbCarriers = MODE_I.carriers;
  const map = new Int32Array(nbCarriers);
  const dc = N / 2;
  const start = dc - nbCarriers / 2;
  const end = dc + nbCarriers / 2;
  let pi = 0;
  let j = 0;
  for (let i = 0; i < N; i++) {
    if (i > 0) pi = (13 * pi + K - 1) % N;
    if (pi < start || pi > end || pi === dc) continue;
    // −F ≤ f < 0, then 0 < f ≤ F (one less: the DC bin is not a carrier).
    map[j++] = pi < dc ? pi - start : pi - start - 1;
  }
  return map;
}
