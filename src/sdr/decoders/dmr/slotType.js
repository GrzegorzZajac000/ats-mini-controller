// Clean-room implementation of DMR Tier II/III signalling decoding, written
// from a specification built on ETSI TS 102 361-1/-2/-4
// and textbooks. No GPL/LGPL decoder source was consulted.
// Field positions, Slot Type and
// EMB: Golay(20,8) up to 3 corrected bits, QR(16,7,6) up to 2.
import { GOLAY_20_8, QR_16_7, bitsToInt } from './codes.js';

/** The Slot Type word: bits 98…107 then 156…165 (CC(3..0) DT(3..0) Golay(11..0)). */
export function slotTypeWord(bits) {
  return (bitsToInt(bits, 98, 10) << 10) | bitsToInt(bits, 156, 10);
}

/** → { ok, cc, dt, errors }; ok is false on a detected error (more than 3 bits). */
export function decodeSlotType(bits) {
  const r = GOLAY_20_8.decode(slotTypeWord(bits));
  if (!r.ok) return { ok: false, cc: null, dt: null, errors: 4 };
  return { ok: true, cc: r.data >> 4, dt: r.data & 15, errors: r.corrected };
}

/** The EMB word: bits 108…115 then 148…155 (CC(3..0) PI LCSS(1..0) QR(8..0)). */
export function embWord(bits) {
  return (bitsToInt(bits, 108, 8) << 8) | bitsToInt(bits, 148, 8);
}

/** → { ok, cc, pi, lcss, errors }; ok is false past 2 corrected bits. */
export function decodeEmb(bits) {
  const r = QR_16_7.decode(embWord(bits));
  if (!r.ok) return { ok: false, cc: null, pi: null, lcss: null, errors: 3 };
  return { ok: true, cc: r.data >> 3, pi: (r.data >> 2) & 1, lcss: r.data & 3, errors: r.corrected };
}
