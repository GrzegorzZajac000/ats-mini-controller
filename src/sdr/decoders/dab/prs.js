// Ported from williamyang98/DAB-Radio (MIT licence) src/ofdm/dab_prs_ref.cpp, src/ofdm/dab_ofdm_params_ref.cpp, src/ofdm/ofdm_params.h.
// Copyright (c) 2022 William Yang
// Modified by Grzegorz Zając for ATS Mini Controller (2026): C++ to JS, transmission mode I only, the reference as two Float32Arrays.
// ETSI EN 300 401 §14.3.2 (Tables 23 and 24): the phase reference symbol,
// φ_k = π/2 · (h_{i, k − k'} + n), in FFT bin order (bin (N + k) mod N, DC
// and the bins outside ±768 empty); and the mode I parameters at 2.048 MS/s.

/** Mode I at 2.048 MS/s (samples): FFT, guard, symbol, null, symbols per frame (the PRS included), carriers. */
export const MODE_I = Object.freeze({
  fft: 2048,
  guard: 504,
  symbol: 2552,
  nullLen: 2656,
  symbols: 76,
  carriers: 1536,
  frame: 196_608,
});

// Table 23, mode I: [k_min, k_max, i, n].
const PRS_PARAMS_MODE_I = [
  [-768, -737, 0, 1], [-736, -705, 1, 2], [-704, -673, 2, 0], [-672, -641, 3, 1],
  [-640, -609, 0, 3], [-608, -577, 1, 2], [-576, -545, 2, 2], [-544, -513, 3, 3],
  [-512, -481, 0, 2], [-480, -449, 1, 1], [-448, -417, 2, 2], [-416, -385, 3, 3],
  [-384, -353, 0, 1], [-352, -321, 1, 2], [-320, -289, 2, 3], [-288, -257, 3, 3],
  [-256, -225, 0, 2], [-224, -193, 1, 2], [-192, -161, 2, 2], [-160, -129, 3, 1],
  [-128, -97, 0, 1], [-96, -65, 1, 3], [-64, -33, 2, 1], [-32, -1, 3, 2],
  [1, 32, 0, 3], [33, 64, 3, 1], [65, 96, 2, 1], [97, 128, 1, 1],
  [129, 160, 0, 2], [161, 192, 3, 2], [193, 224, 2, 1], [225, 256, 1, 0],
  [257, 288, 0, 2], [289, 320, 3, 2], [321, 352, 2, 3], [353, 384, 1, 3],
  [385, 416, 0, 0], [417, 448, 3, 2], [449, 480, 2, 1], [481, 512, 1, 3],
  [513, 544, 0, 3], [545, 576, 3, 3], [577, 608, 2, 3], [609, 640, 1, 0],
  [641, 672, 0, 3], [673, 704, 3, 0], [705, 736, 2, 1], [737, 768, 1, 1],
];

// Table 24: h_{i,j}.
const H_TABLE = [
  [0, 2, 0, 0, 0, 0, 1, 1, 2, 0, 0, 0, 2, 2, 1, 1, 0, 2, 0, 0, 0, 0, 1, 1, 2, 0, 0, 0, 2, 2, 1, 1],
  [0, 3, 2, 3, 0, 1, 3, 0, 2, 1, 2, 3, 2, 3, 3, 0, 0, 3, 2, 3, 0, 1, 3, 0, 2, 1, 2, 3, 2, 3, 3, 0],
  [0, 0, 0, 2, 0, 2, 1, 3, 2, 2, 0, 2, 2, 0, 1, 3, 0, 0, 0, 2, 0, 2, 1, 3, 2, 2, 0, 2, 2, 0, 1, 3],
  [0, 1, 2, 1, 0, 3, 3, 2, 2, 3, 2, 1, 2, 1, 3, 2, 0, 1, 2, 1, 0, 3, 3, 2, 2, 3, 2, 1, 2, 1, 3, 2],
];

/** The PRS in FFT bin order, mode I. @returns {{ re: Float32Array, im: Float32Array }} */
export function prsReference() {
  const n = MODE_I.fft;
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  for (const [kMin, kMax, i, nn] of PRS_PARAMS_MODE_I) {
    for (let k = kMin; k <= kMax; k++) {
      const phi = (Math.PI / 2) * (H_TABLE[i][k - kMin] + nn);
      const bin = (n + k) % n;
      // Exact quarter turns (cos/sin of multiples of π/2 round to ±1, 0).
      re[bin] = Math.round(Math.cos(phi));
      im[bin] = Math.round(Math.sin(phi));
    }
  }
  return { re, im };
}
