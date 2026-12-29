// Ported from dbdexter-dev/meteor_decode (MIT licence) diffcode/diffcode.c, diffcode/diffcode.h @e7ca456.
// Copyright © 2021 dbdexter-dev
// Modified by Grzegorz Zając for ATS Mini Controller (2026): rewritten in JavaScript as a factory (the previous pair kept per decoder, not in statics); the integer square root (math/int.c, not ported) is Math.sqrt rounded down; writes to a separate output.
//
// Differential decoding of the soft stream: each value times the same
// component of the pair before it, sign kept, magnitude back to the soft
// scale by a square root. The frame decoder runs it next to the plain
// stream and lets the correlator say which one carries the ASM.

const signSqrt = x => (x > 0 ? Math.floor(Math.sqrt(x)) : -Math.floor(Math.sqrt(-x)));

/** @returns {{ decode(src: Int8Array, from: number, n: number, out: Int8Array, outAt: number): void, reset(): void }} */
export function createDiffDecoder() {
  let prevFirst = 0;
  let prevSecond = 0;
  return {
    /** `n` values (whole pairs; an odd last value is copied through). */
    decode(src, from, n, out, outAt) {
      let k = 0;
      for (; k + 1 < n; k += 2) {
        const first = src[from + k];
        const second = src[from + k + 1];
        out[outAt + k] = signSqrt(first * prevFirst);
        out[outAt + k + 1] = signSqrt(-second * prevSecond);
        prevFirst = first;
        prevSecond = second;
      }
      if (k < n) out[outAt + k] = src[from + k];
    },
    reset() {
      prevFirst = 0;
      prevSecond = 0;
    },
  };
}
