// App code, written for ATS Mini Controller (2026).
//
// The software IF gain loop of an R8xx stick in Auto.
// In Auto the tuner's own AGC drives the LNA and the mixer from its RF
// detectors, but the IF VGA after them stays at a fixed code: R12 VGA_MODE 0
// (gain from VGA_CODE, R12[3:0]), code 11 = +26.5 dB (R820T2 register
// description p.8: code 0 = −12 dB, 15 = +40.5 dB, 3.5 dB a step). In a DVB
// receiver the demodulator closes that loop at its ADC (datasheet p.21,
// VAGC); in SDR mode nobody does, so next to a strong FM station 66–76 % of
// the samples sit on an ADC rail (measured 2026-10-24). This closes the
// loop in software from the stream's own statistics: a pure state machine,
// one update per 100 ms window of { clippedFraction, peak }, which returns
// the code to write or null. Counting is in windows (stream time), never
// wall time. No level compensation: dBFS follows the ADC, as in other SDR
// apps.

/** One decision per this much stream time. */
export const IF_AGC_WINDOW_MS = 100;
/**
 * The ceiling and the start: Auto's own fixed code (setAutoGain writes 11).
 * The loop only takes gain away,
 * never adds more than Auto had.
 */
export const IF_AGC_MAX_CODE = 11;
export const IF_AGC_MIN_CODE = 0;
/** Share of the window on a rail that is one step down: 0.1 % (a prototype of the loop held 0 % clipping with it at every frequency surveyed). */
export const IF_AGC_CLIP_DOWN = 0.001;
/** Share that is two steps down: 5 % (measured: 66–76 % at code 11 by RMF FM, where two steps a window reach a safe code in well under a second). */
export const IF_AGC_CLIP_DOWN_2 = 0.05;
/** A peak this close to full scale is a step down even with nothing on a rail (one byte from it: |254 − 127.5| / 127.5). */
export const IF_AGC_PEAK_DOWN = 0.99;
/**
 * A window whose peak stays below this is calm: one 3.5 dB step up
 * (×1.5) still leaves the peak under 0.53, far from the rails (the
 * prototype: 0 % clipping at every frequency with this threshold).
 */
export const IF_AGC_PEAK_UP = 0.35;
/** Calm windows in a row before one step up (1 s). */
export const IF_AGC_UP_WINDOWS = 10;
/**
 * After a down step, no up step for this many windows (10 s). The
 * prototype toggled 10 ↔ 11 about once a second on quiet 145 MHz: at 11
 * a rare noise spike reached the rail, at 10 the noise was calm. With this
 * hold-off steady noise moves the code at most once each way per 10 s.
 */
export const IF_AGC_DOWN_HOLD_WINDOWS = 100;
/**
 * After a retune: for this many windows (2.4 s) the climb needs only
 * IF_AGC_FAST_UP_WINDOWS calm windows a step, so a stick that left a strong
 * station gets its sensitivity back in ~2.2 s instead of 11 s (0 → 11). The
 * first down step ends the fast phase.
 */
export const IF_AGC_FAST_WINDOWS = 24;
export const IF_AGC_FAST_UP_WINDOWS = 2;

const clampCode = code => Math.max(IF_AGC_MIN_CODE, Math.min(IF_AGC_MAX_CODE, Math.round(code)));

/**
 * @param {{ startCode?: number }} [options]
 * @returns {{
 *   code: number, held: boolean,
 *   update(stats: { clippedFraction: number, peak: number }): number | null,
 *   retuned(): void, reset(code?: number): void,
 *   hold(reason?: string): void, release(reason?: string): void,
 * }}
 */
export function createIfAgc({ startCode = IF_AGC_MAX_CODE } = {}) {
  const holds = new Set();
  let code = clampCode(startCode);
  let calm = 0;
  let sinceDown = Infinity;
  let fastLeft = 0;

  const agc = {
    get code() {
      return code;
    },
    get held() {
      return holds.size > 0;
    },

    /** One window's statistics; the new code to write, or null for no change. */
    update(stats) {
      if (holds.size > 0) return null;
      const clipped = stats?.clippedFraction;
      const peak = stats?.peak;
      if (!Number.isFinite(clipped) || !Number.isFinite(peak)) return null;
      sinceDown++;
      if (fastLeft > 0) fastLeft--;
      if (clipped > IF_AGC_CLIP_DOWN || peak >= IF_AGC_PEAK_DOWN) {
        calm = 0;
        sinceDown = 0;
        fastLeft = 0;
        const next = clampCode(code - (clipped > IF_AGC_CLIP_DOWN_2 ? 2 : 1));
        if (next === code) return null;
        code = next;
        return code;
      }
      if (peak >= IF_AGC_PEAK_UP) {
        calm = 0;
        return null;
      }
      calm++;
      const fast = fastLeft > 0;
      const need = fast ? IF_AGC_FAST_UP_WINDOWS : IF_AGC_UP_WINDOWS;
      if (code >= IF_AGC_MAX_CODE || calm < need) return null;
      if (!fast && sinceDown < IF_AGC_DOWN_HOLD_WINDOWS) return null;
      calm = 0;
      code++;
      return code;
    },

    /** The stick moved: a fresh signal, so the old hold-off goes and the climb is fast for a while. */
    retuned() {
      calm = 0;
      sinceDown = Infinity;
      fastLeft = IF_AGC_FAST_WINDOWS;
    },

    /** Back to a code (Auto's 11 by default) with every count cleared; holds stay. */
    reset(next = IF_AGC_MAX_CODE) {
      code = clampCode(next);
      calm = 0;
      sinceDown = Infinity;
      fastLeft = 0;
    },

    /** Freeze the code until every reason is released (a hopping scan, the filter measurement, the USB test). */
    hold(reason = 'hold') {
      holds.add(reason);
    },

    release(reason = 'hold') {
      if (!holds.delete(reason) || holds.size > 0) return;
      // The windows seen while held say nothing about the next ones.
      calm = 0;
    },
  };
  return agc;
}
