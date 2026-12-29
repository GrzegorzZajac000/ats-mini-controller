// FT8 (174,91) LDPC encoder + belief-propagation decoder, ported from
// kgoba/ft8_lib ft8/encode.c and ft8/ldpc.c (MIT licence).
// Pure functions — no browser deps.

import {
  FTX_LDPC_N, FTX_LDPC_M, FTX_LDPC_K_BYTES,
  LDPC_GENERATOR, LDPC_NM, LDPC_MN, LDPC_NUM_ROWS,
} from './constants.js';

/** @param {number} x @returns {number} 1 if an odd number of bits set */
function parity8(x) {
  x ^= x >> 4;
  x ^= x >> 2;
  x ^= x >> 1;
  return x & 1;
}

/**
 * Encode a 91-bit message (12 bytes, MSB first) into a 174-bit codeword.
 * @param {Uint8Array} message 12 bytes holding 91 bits
 * @returns {Uint8Array} 22 bytes holding 174 bits (message + 83 parity)
 */
export function encode174(message) {
  const codeword = new Uint8Array(22);
  codeword.set(message.subarray(0, FTX_LDPC_K_BYTES), 0);

  let colMask = 0x80 >> (91 % 8); // first parity bit position
  let colIdx = FTX_LDPC_K_BYTES - 1;
  for (let i = 0; i < FTX_LDPC_M; i++) {
    let nsum = 0;
    for (let j = 0; j < FTX_LDPC_K_BYTES; j++) {
      nsum ^= parity8(message[j] & LDPC_GENERATOR[i * FTX_LDPC_K_BYTES + j]);
    }
    if (nsum & 1) codeword[colIdx] |= colMask;
    colMask >>= 1;
    if (colMask === 0) {
      colMask = 0x80;
      colIdx++;
    }
  }
  return codeword;
}

/**
 * Count failed parity checks of a hard-decision codeword.
 * @param {Uint8Array} codeword 174 bits as 0/1 bytes
 * @returns {number} Number of failed checks (0 = valid codeword)
 */
export function ldpcCheck(codeword) {
  let errors = 0;
  for (let m = 0; m < FTX_LDPC_M; m++) {
    let x = 0;
    const rows = LDPC_NUM_ROWS[m];
    for (let i = 0; i < rows; i++) {
      x ^= codeword[LDPC_NM[m * 7 + i] - 1];
    }
    if (x !== 0) errors++;
  }
  return errors;
}

function fastTanh(x) {
  if (x < -4.97) return -1;
  if (x > 4.97) return 1;
  const x2 = x * x;
  const a = x * (945 + x2 * (105 + x2));
  const b = 945 + x2 * (420 + x2 * 15);
  return a / b;
}

function fastAtanh(x) {
  const x2 = x * x;
  const a = x * (945 + x2 * (-735 + x2 * 64));
  const b = 945 + x2 * (-1050 + x2 * 225);
  return a / b;
}

/**
 * Soft-decision belief-propagation LDPC decoder.
 * @param {Float32Array} codeword 174 log-likelihoods log(p(1)/p(0))
 * @param {number} maxIters Iteration cap
 * @returns {{plain: Uint8Array, errors: number}} Hard bits and remaining parity errors (0 = success)
 */
export function bpDecode(codeword, maxIters) {
  const tov = new Float32Array(FTX_LDPC_N * 3);
  const toc = new Float32Array(FTX_LDPC_M * 7);
  const plain = new Uint8Array(FTX_LDPC_N);
  let minErrors = FTX_LDPC_M;
  const best = new Uint8Array(FTX_LDPC_N);

  for (let iter = 0; iter < maxIters; iter++) {
    let plainSum = 0;
    for (let n = 0; n < FTX_LDPC_N; n++) {
      const v = codeword[n] + tov[n * 3] + tov[n * 3 + 1] + tov[n * 3 + 2];
      plain[n] = v > 0 ? 1 : 0;
      plainSum += plain[n];
    }
    if (plainSum === 0) break; // converged to the all-zero word (invalid)

    const errors = ldpcCheck(plain);
    if (errors < minErrors) {
      minErrors = errors;
      best.set(plain);
      if (errors === 0) break;
    }

    // bit -> check messages
    for (let m = 0; m < FTX_LDPC_M; m++) {
      const rows = LDPC_NUM_ROWS[m];
      for (let nIdx = 0; nIdx < rows; nIdx++) {
        const n = LDPC_NM[m * 7 + nIdx] - 1;
        let Tnm = codeword[n];
        for (let mIdx = 0; mIdx < 3; mIdx++) {
          if (LDPC_MN[n * 3 + mIdx] - 1 !== m) Tnm += tov[n * 3 + mIdx];
        }
        toc[m * 7 + nIdx] = fastTanh(-Tnm / 2);
      }
    }

    // check -> bit messages
    for (let n = 0; n < FTX_LDPC_N; n++) {
      for (let mIdx = 0; mIdx < 3; mIdx++) {
        const m = LDPC_MN[n * 3 + mIdx] - 1;
        let Tmn = 1;
        const rows = LDPC_NUM_ROWS[m];
        for (let nIdx = 0; nIdx < rows; nIdx++) {
          if (LDPC_NM[m * 7 + nIdx] - 1 !== n) Tmn *= toc[m * 7 + nIdx];
        }
        tov[n * 3 + mIdx] = -2 * fastAtanh(Tmn);
      }
    }
  }

  return { plain: best, errors: minErrors };
}
