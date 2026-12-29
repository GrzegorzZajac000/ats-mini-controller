// Clean-room implementation of the R8xx IF-filter control, written from a
// specification built on the Rafael Micro R820T2 Register Description, the
// R820T datasheet and the Realtek RTL2832U datasheet. No GPL/LGPL driver
// source was consulted.
//
// "Measure tuner filter": the run that finds each filter setting's passband
// on this stick (spec section 6). The tuner's LO stays put, its gain is
// fixed and high, the AGCs are off; the RTL2832U's digital IF moves across
// 0.1 to 11.1 MHz of analog IF while the tuner's own noise, shaped by the
// filter, is measured in a narrow window around baseband DC at each step.
// The filter sits at a fixed analog IF, so what the sweep traces is the IF
// chain at the demod IF: plateau and -3 dB edges per filter code, then the
// configurations the UI will use are verified one by one.
//
// It talks only to the port the device builds (RTL2832U.measureTunerFilter,
// which also prepares the stick and restores it); this module never sees
// the USB layer. It loads on its own, through that method's import(), only
// when a run starts.
//
// Relative imports with an explicit `.js` extension (src/sdr/errors.js).

import { RadioErrorType } from '../errors.js';
import {
  COARSE_STEP_HZ,
  FFT_LEN,
  FINE_STEP_HZ,
  FRAMES,
  GRID_END_HZ,
  GRID_START_HZ,
  analyseCurve,
  bandPower,
  coarseGrid,
  fineGrid,
  runningMedian3,
  shouldStopEarly,
} from '../dsp/filter-response.js';
import {
  DEFAULT_FILT_BW,
  DEFAULT_IF_HZ,
  FILTER_ALGO_VERSION,
  FILTER_TABLE_VERSION,
  MAX_VERIFICATIONS,
  MIN_WIDTH_HZ,
  defaultCodes,
  predictConfigs,
  sanitizeFilterTable,
  widthAllowance,
  widthOf,
} from '../tuner/r8xx-filter.js';
import { MAX_SAMPLE_RATE_HIGH } from '../usb/constants.js';

// --- Tunables (spec section 8) ------------------------------------------------
// Measured on a real R820T stick (0bda:2838, calCode 5, antenna on), 2026-10-14:
// a step takes 31.5 ms (IF bytes +
// FIFO reset 21 ms, the read 10.4 ms, bandPower 0.7 ms) and a whole run
// 346 s, about 6 minutes (lpf 167 s, hpf 52 s, verify 118 s); no
// clipping, floor 25.5 dB under the default plateau, range 19.5-27 dB;
// low-pass edges repeat to 43 kHz (median, three runs).
// The run's sample rate, and the step: one bulk read of 8192 discarded +
// 16384 measured samples after the IF bytes and a FIFO reset (equal
// curves with and without the reset, or with other discards, allow less).
export const MEAS_SAMPLE_RATE = 2_400_000;
export const DISCARD_SAMPLES = 8192;
export const MEAS_SAMPLES = FFT_LEN * FRAMES;
export const STEP_READ_SAMPLES = DISCARD_SAMPLES + MEAS_SAMPLES;
export const RESET_FIFO_EACH_STEP = true;
// After an LO change: 10 ms of samples (the PLL locks within 5 ms, R820T
// datasheet Table 1-2). Settle times are sample counts, never timers.
// Every count here is a multiple of 256 samples (512 bytes, one USB
// packet): 24,064 rather than 24,000, whose 48,000 bytes halted a real
// stick's bulk endpoint (RtlCom now rounds any read up, but the counts
// the run chooses need no rounding).
export const LO_SETTLE_SAMPLES = 24_064;
// A step with more clipped bytes than this is retried.
export const STEP_CLIP_MAX = 1e-3;
// Level: start at LNA 13, mixer 12, VGA 7; accept an rms of 0.07 to
// 0.14 with at most 1e-4 of the bytes clipped; the VGA moves 3.5 dB a step
// (R820T2 Register Description, R12, p. 8), so two steps down must lower
// the level by 7 ± 1.5 dB (the linearity step, for compression the
// output cannot show). On the real stick the level settled at VGA 11 (rms
// 0.089), and two VGA steps measured 5.6-7.0 dB (2.8-3.5 dB a code): the
// window holds, with little room at high VGA codes.
export const LEVEL_START = Object.freeze({ lna: 13, mixer: 12, vga: 7 });
export const LEVEL_TARGET_RMS = 0.10;
export const LEVEL_MIN_RMS = 0.07;
export const LEVEL_MAX_RMS = 0.14;
export const LEVEL_CLIP_MAX = 1e-4;
export const LEVEL_MAX_ITERATIONS = 10;
export const VGA_STEP_DB = 3.5;
export const LINEARITY_DROP_DB = 7;
export const LINEARITY_TOL_DB = 1.5;
// LO candidates: 28.8 MHz × (k + 0.5) with mixer divider 4 or 8, so
// the VCO is an integer multiple of twice the reference for both the
// 28.8 MHz and the 16 MHz crystal (no fractional spurs), and the LO
// feedthrough aliases to 14.4 MHz, outside the sweep. All above 310 MHz,
// where the mux tables bypass the tracking filter.
export const LO_CANDIDATES_HZ = Object.freeze([360_000_000, 504_000_000, 648_000_000, 792_000_000]);
// Two LOs agree when their normalised passbands differ by at most 1.5 dB
// anywhere and 0.4 dB at the median. With the antenna on, two
// sweeps of the same LO differed by a median 0.5 dB in the passband (0.25
// in the stopband): antenna signals, and the run stops 'interference', as
// it should. Without the antenna these are still to be checked.
export const CHECK_MAX_DB = 1.5;
export const CHECK_MEDIAN_DB = 0.4;
// The floor: the narrowest low-pass and the highest high-pass corner,
// at the top of the sweep; reliable when the four readings span 2 dB.
export const FLOOR_CODES = Object.freeze({ filtBw: 3, filtCode: 15, hpf: 0, filterExt: 0 });
export const FLOOR_FREQS_HZ = Object.freeze([10_350_000, 10_600_000, 10_850_000, 11_100_000]);
export const FLOOR_SPREAD_DB = 2;
// A family entry needs 10 dB from plateau to floor, a table entry 20
// (real families measured 19.5-27 dB, kept configurations 20.9-26.6).
export const MIN_RANGE_DB_FAMILY = 10;
export const MIN_RANGE_DB_TABLE = 20;
// Drift: the measured point nearest the passband centre, read again
// after the entry's sweeps, must agree with its first reading within
// 0.75 dB. The spec compared the new reading with the plateau (the median
// of the top 1 dB), which assumes a flat passband: a real R820T's is not
// (±1.5 dB of ripple and tilt over 1-7 MHz, 2026-10-14), and 29 of 64
// low-pass entries failed that test twice with nothing drifting. Same-point
// re-reads with the antenna on: median 0.5 dB, 34 % over 0.75.
export const PLATEAU_RECHECK_DB = 0.75;
// Families: an edge may not move the wrong way by more than 60 kHz
// as the code grows; more than 3 such entries, or more than a quarter of
// a family bad, and the run is inconsistent.
export const MONOTONIC_TOL_HZ = 60_000;
export const MAX_MONOTONIC_VIOLATIONS = 3;
export const MAX_BAD_FRACTION = 0.25;
// The two-rate ghost check. A ghost passband is judged by what it
// does to an edge: the two rates' readings at a ghost position, each
// relative to its own plateau, may differ by at most 10^(-25/10) of the
// plateau power in linear terms: the spec's assumption (25 dB of
// decimation rejection; a ghost that size moves a -3 dB point by 0.03 dB). The spec compared the two readings in dB with a 0.75 dB
// tolerance, but out in the stopband that difference is the steps' own
// noise (0.28 dB for two readings) plus any ghost at all: a harmless
// -40 dB ghost on a -30 dB floor already reads +0.41 dB, and over the four
// ghost positions the dB rule turned down about 4 in 10 clean fixture runs.
export const ALIAS_CHECK_RATE = 1_800_000;
export const ALIAS_GHOST_MAX_DB = -25;
// Where a ghost is looked for: coarse points whose real response (the
// lower of the two readings) is at most -20 dB, i.e. out of the passband
// and its skirts, where a reading's own noise (about 6 % of the power) stays
// well under the ghost limit.
export const ALIAS_STOPBAND_DB = -20;
// A ghost shows at two neighbouring compared points with the same sign; a
// single point counts only when it stands 6 dB clear of the limit (×4).
const ALIAS_SINGLE_POINT_FACTOR = 4;
const ALIAS_NEAREST_HZ = 125_000;
// One LPF entry measured again at the end (repeatReference): its edge within
// 100 kHz or 1.5 % of the edge, whichever is wider, and its plateau within
// 1 dB. The spec's flat 100 kHz is tighter than the method's own precision
// on the shallowest edge of a run (the widest low-pass entry): in the
// fixture (order 4 at 9 MHz, 1.9 dB/MHz at -3 dB) two clean measurements of
// it differ by 65 kHz rms, and 7 of 40 clean runs ended 'unstable'. 1.5 %
// is the accuracy the clean run is held to.
export const REPEAT_EDGE_TOL_HZ = 100_000;
export const REPEAT_EDGE_TOL_FRACTION = 0.015;
export const REPEAT_PLATEAU_TOL_DB = 1.0;
// Verification fine sweeps reach this far into the passband (the -1 dB
// point); the family ones only the coarse step either side.
const VERIFY_PASSBAND_HZ = 600_000;
// Progress at most every 100 ms; the ETA from the last 50 steps, once 20
// have run.
const PROGRESS_INTERVAL_MS = 100;
const ETA_WINDOW_STEPS = 50;
const ETA_MIN_STEPS = 20;
// Worst-case steps per level attempt (one LO), for the progress total.
const LEVEL_BUDGET = 12;

const CANCELLED = Symbol('cancelled');

class MeasureFailure extends Error {
  constructor(code, detail = null) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

const DEFAULT_LPF_CODES = Object.freeze(Array.from({ length: 64 }, (_, i) => Object.freeze({ filtBw: i >> 4, filtCode: i & 15 })));
const DEFAULT_HPF_CODES = Object.freeze(Array.from({ length: 16 }, (_, i) => i));

const median = values => {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const key = c => `${c.filtBw}:${c.filtCode}:${c.hpf}`;
const edgesOf = a => ({ lowHz: a.lowHz, highHz: a.highHz, lowOpen: a.lowOpen, highOpen: a.highOpen });

/**
 * Run the measurement against a port:
 *   { tuner, calCode, setLo(loHz) → real LO, setFilter(codes),
 *     setGains({ lna, mixer, vga }), setDemodIf(hz, { resetFifo }) → IF,
 *     setRate(rate) → rate, read(samples) → Uint8Array (2 bytes a sample) }
 * Options: onProgress({ phase, done, total, fraction, etaMs, current }),
 * cancelled() (checked before every step and between phases), targetsHz
 * (the widths to verify), maxRate, eepromHash (copied into the table),
 * now() (monotonic ms), wallNow() (for measuredAt), and two test hooks:
 * plan ({ lpfCodes, hpfCodes, loCandidates, coarseStepHz, fineStepHz,
 * frames, maxVerifications } overrides) and measureStep((fD, state) →
 * { db, valid, clipFraction, rms }), which replaces the read and bandPower.
 *
 * Resolves { status: 'done', table } | { status: 'cancelled' } |
 * { status: 'failed', code, detail } for the run's own failures (level,
 * interference, not-measurable, inconsistent, alias, unstable, usb).
 * Anything else the port throws propagates: the device's wrapper restores
 * the stick and maps it (usb / internal).
 */
export async function measureTunerFilter(port, options = {}) {
  const run = new MeasurementRun(port, options);
  try {
    const table = await run.execute();
    run.finish();
    return { status: 'done', table };
  } catch (e) {
    if (e === CANCELLED) return { status: 'cancelled' };
    if (e instanceof MeasureFailure) return { status: 'failed', code: e.code, detail: e.detail };
    throw e;
  }
}

// Exported for its unit tests only; measureTunerFilter is the API.
export class MeasurementRun {
  constructor(port, {
    onProgress = null,
    cancelled = null,
    targetsHz = [],
    maxRate = MAX_SAMPLE_RATE_HIGH,
    eepromHash = null,
    now = () => performance.now(),
    wallNow = () => Date.now(),
    plan = {},
    measureStep = null,
  } = {}) {
    this.port = port;
    this.onProgress = typeof onProgress === 'function' ? onProgress : null;
    this.cancelled = typeof cancelled === 'function' ? cancelled : () => false;
    this.targetsHz = targetsHz;
    this.maxRate = maxRate;
    this.eepromHash = eepromHash ?? null;
    this.now = now;
    this.wallNow = wallNow;
    this.measureStep = typeof measureStep === 'function' ? measureStep : null;
    this.lpfCodes = plan.lpfCodes ?? DEFAULT_LPF_CODES;
    this.hpfCodes = plan.hpfCodes ?? DEFAULT_HPF_CODES;
    this.loCandidates = plan.loCandidates ?? LO_CANDIDATES_HZ;
    this.coarseStepHz = plan.coarseStepHz ?? COARSE_STEP_HZ;
    this.fineStepHz = plan.fineStepHz ?? FINE_STEP_HZ;
    this.frames = plan.frames ?? FRAMES;
    this.maxVerifications = plan.maxVerifications ?? MAX_VERIFICATIONS;
    this.readSamples = DISCARD_SAMPLES + FFT_LEN * this.frames;
    this.coarse = coarseGrid({ stepHz: this.coarseStepHz });

    // What the stick is set to (the measureStep hook's state).
    this.loHz = 0;
    this.codes = null;
    this.gains = null;
    this.sampleRate = MEAS_SAMPLE_RATE;
    this.floorDb = null;
    this.floorReliable = false;
    this.warnings = [];

    // Progress: done counts the steps run plus the steps a phase skipped
    // (early stops, fewer LO tries, fewer verifications), so the bar never
    // goes back; total is the worst case, recomputed once the
    // verification list is known.
    const n = this.coarse.length;
    const fine = Math.floor((2 * this.coarseStepHz + this.coarseStepHz) / this.fineStepHz) + 1;
    const verifyFine = Math.floor((VERIFY_PASSBAND_HZ + 2 * this.coarseStepHz) / this.fineStepHz) + 1;
    const loCount = this.loCandidates.length;
    this.perFamilyEntry = n + fine + 1;
    this.perVerification = n + 2 * verifyFine + 1;
    this.budget = {
      level: loCount * LEVEL_BUDGET,
      check: n * (loCount + 1) + LEVEL_BUDGET * Math.max(0, loCount - 1),
      floor: FLOOR_FREQS_HZ.length,
      lpf: this.lpfCodes.length * this.perFamilyEntry,
      hpf: this.hpfCodes.length * this.perFamilyEntry,
      verify: this.maxVerifications * this.perVerification,
      alias: n,
      repeat: this.perFamilyEntry,
    };
    this.total = Object.values(this.budget).reduce((a, b) => a + b, 0);
    this.done = 0;
    this.steps = 0;
    this.stepTimes = [];
    this.fraction = 0;
    this.phase = null;
    this.lastEmit = Number.NEGATIVE_INFINITY;
    this.current = null;
  }

  // --- progress ------------------------------------------------------------

  emit(force = false) {
    if (!this.onProgress) return;
    const now = this.now();
    if (!force && now - this.lastEmit < PROGRESS_INTERVAL_MS) return;
    this.lastEmit = now;
    if (this.done > this.total) this.total = this.done;
    this.fraction = Math.max(this.fraction, this.total > 0 ? Math.min(1, this.done / this.total) : 0);
    let etaMs = null;
    if (this.steps >= ETA_MIN_STEPS && this.stepTimes.length > 0) {
      const mean = this.stepTimes.reduce((a, b) => a + b, 0) / this.stepTimes.length;
      etaMs = Math.max(0, (this.total - this.done) * mean);
    }
    this.onProgress({
      phase: this.phase,
      done: this.done,
      total: this.total,
      fraction: this.fraction,
      etaMs,
      current: this.current ? { ...this.current } : null,
    });
  }

  enterPhase(phase) {
    this.checkCancel();
    this.phase = phase;
    this.phaseStart = this.done;
    this.emit(true);
  }

  leavePhase(phase) {
    const used = this.done - this.phaseStart;
    if (used < this.budget[phase]) this.done += this.budget[phase] - used;
  }

  // A unit of a phase (one LO try, one entry) with its own worst case: the
  // steps it did not need count as done.
  async unit(budget, fn) {
    const start = this.done;
    const result = await fn();
    if (this.done - start < budget) this.done = start + budget;
    return result;
  }

  finish() {
    this.done = this.total;
    this.fraction = 1;
    this.emit(true);
  }

  checkCancel() {
    if (this.cancelled()) throw CANCELLED;
  }

  // --- the stick -------------------------------------------------------------

  async setLo(loHz) {
    this.checkCancel();
    this.loHz = await this.port.setLo(loHz);
    this.current = { ...this.current, loHz: this.loHz };
    // The PLL settles on a sample count, read and dropped.
    if (!this.measureStep) {
      try {
        await this.port.read(LO_SETTLE_SAMPLES);
      } catch (e) {
        if (e?.type === RadioErrorType.DeviceClosed) throw e;
        // A bad settle read shows up again in the next step, which retries.
      }
    }
  }

  async setFilter(codes) {
    this.checkCancel();
    const next = { filtBw: codes.filtBw, filtCode: codes.filtCode, hpf: codes.hpf, filterExt: codes.filterExt ? 1 : 0 };
    await this.port.setFilter(next);
    this.codes = next;
    this.current = { ...this.current, codes: { ...next } };
  }

  async setGains(gains) {
    this.checkCancel();
    await this.port.setGains(gains);
    this.gains = { ...gains };
  }

  async setRate(rate) {
    this.checkCancel();
    this.sampleRate = await this.port.setRate(rate);
  }

  /**
   * One step: the demod IF at fHz (and a FIFO reset), one read,
   * the band power. A failed read, an invalid block or, unless allowClip,
   * too many clipped bytes retries the whole step once; a second failure
   * ends the run ('level' for clipping, 'usb' otherwise).
   */
  async step(fHz, { allowClip = false } = {}) {
    let failure = 'usb';
    for (let attempt = 0; attempt < 2; attempt++) {
      this.checkCancel();
      const t0 = this.now();
      this.current = { ...this.current, fHz };
      let result = null;
      try {
        await this.port.setDemodIf(fHz, { resetFifo: RESET_FIFO_EACH_STEP });
        if (this.measureStep) {
          result = await this.measureStep(fHz, this.stateFor());
        } else {
          const bytes = await this.port.read(this.readSamples);
          result = bandPower(bytes.subarray(2 * DISCARD_SAMPLES), { frames: this.frames });
        }
      } catch (e) {
        if (e === CANCELLED || e?.type === RadioErrorType.DeviceClosed) throw e;
        result = null;
      }
      this.countStep(this.now() - t0);
      if (result && result.valid && (allowClip || !(result.clipFraction > STEP_CLIP_MAX))) return result;
      failure = result && result.valid ? 'level' : 'usb';
    }
    throw new MeasureFailure(failure, { fHz, phase: this.phase });
  }

  stateFor() {
    return {
      loHz: this.loHz,
      codes: this.codes ? { ...this.codes } : null,
      gains: this.gains ? { ...this.gains } : null,
      sampleRate: this.sampleRate,
      step: this.steps,
    };
  }

  countStep(ms) {
    this.done += 1;
    this.steps += 1;
    if (Number.isFinite(ms) && ms >= 0) {
      this.stepTimes.push(ms);
      if (this.stepTimes.length > ETA_WINDOW_STEPS) this.stepTimes.shift();
    }
    this.emit();
  }

  floorOptions(levels = [3]) {
    return { floorDb: this.floorDb, floorReliable: this.floorReliable, levels };
  }

  // The floor-corrected reading of one step, as analyseCurve corrects.
  corrected(db) {
    if (!this.floorReliable || !Number.isFinite(this.floorDb)) return db;
    const lin = 10 ** (db / 10) - 10 ** (this.floorDb / 10);
    return 10 * Math.log10(Math.max(lin, 10 ** ((this.floorDb - 30) / 10)));
  }

  async sweep(freqs, { earlyStop = false, into = [] } = {}) {
    const points = into;
    const own = [];
    for (const fHz of freqs) {
      const r = await this.step(fHz);
      const point = { fHz, db: r.db };
      points.push(point);
      own.push(point);
      if (earlyStop && shouldStopEarly(own)) break;
    }
    return points;
  }

  fine(bracket, kind) {
    return fineGrid(bracket.a, bracket.b, {
      kind,
      stepHz: this.fineStepHz,
      marginHz: this.coarseStepHz,
      passbandHz: VERIFY_PASSBAND_HZ,
      minHz: GRID_START_HZ,
      maxHz: GRID_END_HZ,
    });
  }

  // --- phases ----------------------------------------------------------------

  async execute() {
    this.enterPhase('level');
    let first = null;
    let firstIndex = -1;
    for (let i = 0; i < this.loCandidates.length && !first; i++) {
      first = await this.unit(LEVEL_BUDGET, () => this.level(this.loCandidates[i]));
      if (first) firstIndex = i;
    }
    if (!first) throw new MeasureFailure('level');
    this.leavePhase('level');

    this.enterPhase('check');
    const chosen = await this.check(firstIndex, first);
    this.leavePhase('check');

    this.enterPhase('floor');
    await this.measureFloor();
    this.leavePhase('floor');
    // The default curves again, with the floor known: the reference plateau
    // and the open filter's edges.
    const defaultCurve = analyseCurve(chosen.defaultPoints, this.floorOptions());
    const noExtCurve = analyseCurve(chosen.noExtPoints, this.floorOptions());
    const refDb = defaultCurve.plateauDb;

    this.enterPhase('lpf');
    const lpf = [];
    for (const code of this.lpfCodes) {
      lpf.push(await this.unit(this.perFamilyEntry, () => this.familyEntry({ filtBw: code.filtBw, filtCode: code.filtCode, hpf: 0b1111 }, 'high')));
    }
    this.leavePhase('lpf');

    this.enterPhase('hpf');
    const hpf = [];
    for (const code of this.hpfCodes) {
      hpf.push(await this.unit(this.perFamilyEntry, () => this.familyEntry({ filtBw: 0b00, filtCode: 0b0000, hpf: code }, 'low')));
    }
    this.leavePhase('hpf');

    this.checkCancel();
    this.validateFamilies(lpf, hpf);
    const { picks, byTarget } = predictConfigs(
      lpf.filter(e => e.ok).map(e => ({ filtBw: e.filtBw, filtCode: e.filtCode, highHz: e.highHz, ok: true })),
      hpf.filter(e => e.ok).map(e => ({ hpf: e.hpf, lowHz: e.lowHz, ok: true })),
      this.targetsHz,
      { calCode: this.port.calCode, maxRate: this.maxRate, maxVerifications: this.maxVerifications },
    );
    if (picks.length === 0) throw new MeasureFailure('not-measurable', { reason: 'no-candidates' });
    // The remaining work is now known.
    this.budget.verify = picks.length * this.perVerification;
    this.total = this.done + this.budget.verify + this.budget.alias + this.budget.repeat;

    this.enterPhase('verify');
    const verified = await this.verify(picks, byTarget);
    this.leavePhase('verify');
    const kept = verified
      .filter(v => v.ok && v.rangeDb >= MIN_RANGE_DB_TABLE && v.highHz - v.lowHz >= MIN_WIDTH_HZ)
      .sort((a, b) => widthOf(a) - widthOf(b));
    if (kept.length === 0) throw new MeasureFailure('not-measurable', { reason: 'none-kept' });

    this.enterPhase('alias');
    await this.aliasCheck(kept);
    this.leavePhase('alias');

    this.enterPhase('repeat');
    const ref = this.repeatReference(lpf);
    if (!ref) throw new MeasureFailure('inconsistent', { reason: 'no-repeat-reference' });
    const again = await this.familyEntry({ filtBw: ref.filtBw, filtCode: ref.filtCode, hpf: 0b1111 }, 'high');
    const edgeTol = Math.max(REPEAT_EDGE_TOL_HZ, REPEAT_EDGE_TOL_FRACTION * ref.highHz);
    // Written as "not within", so a NaN never passes.
    if (!again.ok || !(Math.abs(again.highHz - ref.highHz) <= edgeTol)
      || !(Math.abs(again.plateauDb - ref.plateauDb) <= REPEAT_PLATEAU_TOL_DB)) {
      throw new MeasureFailure('unstable', {
        codes: { filtBw: ref.filtBw, filtCode: ref.filtCode },
        edgeHz: again.highHz - ref.highHz,
        plateauDb: again.plateauDb - ref.plateauDb,
      });
    }
    this.leavePhase('repeat');

    const table = sanitizeFilterTable({
      v: FILTER_TABLE_VERSION,
      algo: FILTER_ALGO_VERSION,
      tuner: this.port.tuner,
      measuredAt: new Date(this.wallNow()).toISOString(),
      calCode: this.port.calCode,
      fingerprint: { eepromHash: this.eepromHash },
      sampleRate: MEAS_SAMPLE_RATE,
      loHz: chosen.loHz,
      gains: { ...chosen.gains },
      floorDb: Number.isFinite(this.floorDb) ? this.floorDb - refDb : null,
      openDefault: edgesOf(defaultCurve),
      openDefaultNoExt: edgesOf(noExtCurve),
      configs: kept.map(v => ({
        filtBw: v.filtBw,
        filtCode: v.filtCode,
        hpf: v.hpf,
        lowHz: v.lowHz,
        highHz: v.highHz,
        low1Hz: v.low1Hz,
        high1Hz: v.high1Hz,
        lowOpen: v.lowOpen,
        highOpen: v.highOpen,
        plateauDb: v.plateauDb - refDb,
        rangeDb: v.rangeDb,
      })),
      warnings: this.warnings,
    });
    if (!table) throw new MeasureFailure('not-measurable', { reason: 'invalid-table' });
    return table;
  }

  /**
   * The low-pass entry the repeat phase measures again: the good one
   * nearest the default filter (FILT_BW 11, the calibrated FILT_CODE),
   * else the first good one, else the first. The spec repeats the first
   * entry (FILT_BW 00, FILT_CODE 0000), whose edge is the widest and the
   * shallowest of the run: on a real R820T the FILT_BW 00 high edges came
   * out anywhere from 5.0 to 10.0 MHz across codes, the 11 ones in a clean
   * 7.2 → 5.5 MHz line (2026-10-14).
   */
  repeatReference(lpf) {
    // Never a failed entry, and never one without finite numbers to compare.
    const good = lpf.filter(e => e.ok && !e.highOpen && Number.isFinite(e.highHz) && Number.isFinite(e.plateauDb));
    const narrow = good.filter(e => e.filtBw === DEFAULT_FILT_BW);
    if (narrow.length > 0) {
      return narrow.reduce((a, b) => (Math.abs(b.filtCode - this.port.calCode) < Math.abs(a.filtCode - this.port.calCode) ? b : a));
    }
    return good[0] ?? null;
  }

  /**
   * Level at one LO: the default filter, the demod IF at
   * 3.57 MHz, the gains walked to an rms of 0.07 to 0.14 without clipping,
   * then the linearity step. Null when it does not converge.
   */
  async level(loHz) {
    await this.setLo(loHz);
    await this.setFilter(defaultCodes(this.port.calCode));
    let gains = { ...LEVEL_START };
    for (let attempt = 0; attempt < 2; attempt++) {
      const settled = await this.levelLoop(gains);
      if (!settled) return null;
      gains = settled.gains;
      if (await this.linear(settled)) return { loHz: this.loHz, gains, db: settled.db };
      if (gains.lna <= 0) return null;
      gains = { ...gains, lna: Math.max(0, gains.lna - 2) };
    }
    return null;
  }

  async levelLoop(start) {
    let gains = { ...start };
    for (let i = 0; i < LEVEL_MAX_ITERATIONS; i++) {
      await this.setGains(gains);
      const r = await this.step(DEFAULT_IF_HZ, { allowClip: true });
      const clipping = r.clipFraction > LEVEL_CLIP_MAX;
      if (!clipping && r.rms >= LEVEL_MIN_RMS && r.rms <= LEVEL_MAX_RMS) return { gains, db: r.db, rms: r.rms };
      const delta = r.rms > 0 ? 20 * Math.log10(LEVEL_TARGET_RMS / r.rms) : Number.POSITIVE_INFINITY;
      let move = Number.isFinite(delta) ? Math.round(delta / VGA_STEP_DB) : 15;
      if (clipping) move = Math.min(move, -2);
      if (move === 0) move = delta > 0 ? 1 : -1;
      const vga = Math.max(0, Math.min(15, gains.vga + move));
      if (vga !== gains.vga) {
        gains = { ...gains, vga };
        continue;
      }
      // The VGA is pinned: the front end moves instead.
      if (move > 0) {
        if (gains.mixer < 15) gains = { ...gains, mixer: Math.min(15, gains.mixer + 2) };
        else if (gains.lna < 15) gains = { ...gains, lna: Math.min(15, gains.lna + 2) };
        else return null;
      } else if (gains.lna > 0) {
        gains = { ...gains, lna: Math.max(0, gains.lna - 2) };
      } else if (gains.mixer > 0) {
        gains = { ...gains, mixer: Math.max(0, gains.mixer - 2) };
      } else {
        return null;
      }
    }
    return null;
  }

  // Two VGA steps must move the level by 7 ± 1.5 dB (down where it can).
  async linear(settled) {
    const { gains } = settled;
    const dir = gains.vga >= 2 ? -2 : 2;
    await this.setGains({ ...gains, vga: gains.vga + dir });
    const r = await this.step(DEFAULT_IF_HZ, { allowClip: true });
    await this.setGains(gains);
    const moved = r.db - settled.db;
    return Math.abs(moved - (dir / 2) * LINEARITY_DROP_DB) <= LINEARITY_TOL_DB;
  }

  async sweepDefault(filterExt) {
    await this.setFilter({ ...defaultCodes(this.port.calCode), filterExt });
    return this.sweep(this.coarse);
  }

  /**
   * The interference check: the default filter swept at
   * two LOs (each levelled) must give the same normalised passband; on a
   * disagreement a third and a fourth LO are tried, and the first LO whose
   * curve agrees with any other wins. Then the default filter once more
   * there with FILTER_EXT off.
   */
  async check(firstIndex, first) {
    const curves = [];
    let chosen = null;
    let levelled = 0;
    for (let i = firstIndex; i < this.loCandidates.length && !chosen; i++) {
      // The first LO was just levelled: the stick is still there.
      let lv = i === firstIndex ? first : null;
      if (!lv) {
        lv = await this.unit(LEVEL_BUDGET, () => this.level(this.loCandidates[i]));
        if (!lv) continue;
      }
      levelled += 1;
      let points;
      try {
        points = await this.sweepDefault(1);
      } catch (e) {
        // Clipping somewhere in the sweep at a gain that was clean at
        // 3.57 MHz: a strong signal sits in this LO's passband (on a real
        // stick with its antenna on, DVB-T at 642-650 MHz clipped the
        // 648 MHz sweep at 0.85-1.1 MHz). That LO is out, not the run.
        if (e instanceof MeasureFailure && e.code === 'level') continue;
        throw e;
      }
      const analysis = analyseCurve(points);
      if (!(analysis.rangeDb >= MIN_RANGE_DB_FAMILY)) {
        throw new MeasureFailure('not-measurable', { phase: 'check', rangeDb: analysis.rangeDb });
      }
      curves.push({ loHz: lv.loHz, gains: lv.gains, points, analysis });
      if (curves.length >= 2) {
        chosen = curves.find(c => curves.some(o => o !== c && this.agree(c, o))) ?? null;
      }
    }
    if (!chosen) throw new MeasureFailure(levelled < 2 ? 'level' : 'interference', { curves: curves.length });
    // Back to the chosen LO and its gains.
    await this.setLo(chosen.loHz);
    await this.setGains(chosen.gains);
    const noExtPoints = await this.sweepDefault(0);
    return { loHz: chosen.loHz, gains: chosen.gains, defaultPoints: chosen.points, noExtPoints };
  }

  agree(a, b) {
    const norm = curve => {
      const sorted = [...curve.points].sort((x, y) => x.fHz - y.fHz);
      const s = runningMedian3(sorted.map(p => p.db));
      return new Map(sorted.map((p, i) => [p.fHz, { db: p.db - curve.analysis.plateauDb, s: s[i] - curve.analysis.plateauDb }]));
    };
    const na = norm(a);
    const nb = norm(b);
    const diffs = [];
    // Every point in either curve's passband: a broadband signal on one LO
    // can carry that curve's plateau, and on the overlap alone the two
    // would agree.
    for (const [fHz, pa] of na) {
      const pb = nb.get(fHz);
      if (!pb || (pa.s < -3 && pb.s < -3)) continue;
      diffs.push(Math.abs(pa.db - pb.db));
    }
    if (diffs.length === 0) return false;
    return Math.max(...diffs) <= CHECK_MAX_DB && median(diffs) <= CHECK_MEDIAN_DB;
  }

  async measureFloor() {
    await this.setFilter(FLOOR_CODES);
    const values = [];
    for (const fHz of FLOOR_FREQS_HZ) values.push((await this.step(fHz)).db);
    this.floorDb = median(values);
    this.floorReliable = Math.max(...values) - Math.min(...values) <= FLOOR_SPREAD_DB;
  }

  // Drift: the point nearest the passband centre, read again (both readings
  // floor-corrected alike).
  async recheck(points, analysis) {
    const centre = Math.min(GRID_END_HZ, Math.max(GRID_START_HZ, (analysis.lowHz + analysis.highHz) / 2));
    let ref = points[0];
    for (const p of points) if (Math.abs(p.fHz - centre) < Math.abs(ref.fHz - centre)) ref = p;
    const r = await this.step(ref.fHz);
    return Math.abs(this.corrected(r.db) - this.corrected(ref.db)) <= PLATEAU_RECHECK_DB;
  }

  /**
   * One family entry: a coarse sweep with early stop,
   * a fine sweep of the family's edge (unless open), the plateau checked at
   * the centre; measured again once when the check fails, then bad.
   */
  async familyEntry(codes, side) {
    let result = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      await this.setFilter({ ...codes, filterExt: 0 });
      const points = await this.sweep(this.coarse, { earlyStop: true });
      let analysis = analyseCurve(points, this.floorOptions());
      const open = side === 'high' ? analysis.highOpen : analysis.lowOpen;
      const bracket = side === 'high' ? analysis.highBracket : analysis.lowBracket;
      if (analysis.ok && !open && bracket) {
        await this.sweep(this.fine(bracket, 'family'), { into: points });
        analysis = analyseCurve(points, this.floorOptions());
      }
      if (!analysis.ok) {
        result = { ...codes, ok: false, rangeDb: 0, plateauDb: Number.NaN, highHz: 0, lowHz: 0 };
        continue;
      }
      const steady = await this.recheck(points, analysis);
      result = {
        ...codes,
        highHz: analysis.highHz,
        highOpen: analysis.highOpen,
        lowHz: analysis.lowHz,
        lowOpen: analysis.lowOpen,
        plateauDb: analysis.plateauDb,
        rangeDb: analysis.rangeDb,
        steady,
        ok: steady && analysis.rangeDb >= MIN_RANGE_DB_FAMILY,
      };
      if (steady) return result;
    }
    return result;
  }

  /**
   * Validation: each family's edge must move one way as its
   * code grows (within 60 kHz); entries that break the longest such chain
   * are bad. More than 3 of them, or more than a quarter of a family bad,
   * and the run is inconsistent. The low-pass coarse steps' order is only
   * a warning.
   */
  validateFamilies(lpf, hpf) {
    const violations = { lpf: 0, hpf: 0 };
    const chain = (entries, valueOf) => {
      // Longest subsequence (in code order) whose value never rises by more
      // than the tolerance from one member to the next.
      const n = entries.length;
      const len = new Array(n).fill(1);
      const prev = new Array(n).fill(-1);
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < j; i++) {
          if (valueOf(entries[j]) <= valueOf(entries[i]) + MONOTONIC_TOL_HZ && len[i] + 1 > len[j]) {
            len[j] = len[i] + 1;
            prev[j] = i;
          }
        }
      }
      let end = 0;
      for (let j = 1; j < n; j++) if (len[j] > len[end]) end = j;
      const keep = new Set();
      for (let j = n > 0 ? end : -1; j >= 0; j = prev[j]) keep.add(entries[j]);
      return keep;
    };
    for (let bw = 0; bw < 4; bw++) {
      const group = lpf.filter(e => e.filtBw === bw && e.ok).sort((a, b) => a.filtCode - b.filtCode);
      const keep = chain(group, e => e.highHz);
      for (const e of group) {
        if (!keep.has(e)) {
          e.ok = false;
          violations.lpf += 1;
        }
      }
    }
    {
      const group = hpf.filter(e => e.ok).sort((a, b) => a.hpf - b.hpf);
      const keep = chain(group, e => e.lowHz);
      for (const e of group) {
        if (!keep.has(e)) {
          e.ok = false;
          violations.hpf += 1;
        }
      }
    }
    const bad = list => list.filter(e => !e.ok).length;
    if (violations.lpf > MAX_MONOTONIC_VIOLATIONS || violations.hpf > MAX_MONOTONIC_VIOLATIONS
      || bad(lpf) > MAX_BAD_FRACTION * lpf.length || bad(hpf) > MAX_BAD_FRACTION * hpf.length) {
      throw new MeasureFailure('inconsistent', { violations, bad: { lpf: bad(lpf), hpf: bad(hpf) } });
    }
    // Coarse order, same FILT_CODE: 00 widest, 01/10 middle, 11 narrowest
    // (R820T2 Register Description, R11, p. 8).
    for (let code = 0; code < 16; code++) {
      const at = bw => lpf.find(e => e.filtBw === bw && e.filtCode === code && e.ok)?.highHz;
      const order = [at(0), Math.min(at(1) ?? Infinity, at(2) ?? Infinity), at(3)];
      for (let i = 0; i + 1 < order.length; i++) {
        const a = order[i];
        const b = order[i + 1];
        if (Number.isFinite(a) && Number.isFinite(b) && b > a + MONOTONIC_TOL_HZ) {
          if (!this.warnings.includes('lpf-coarse-order')) this.warnings.push('lpf-coarse-order');
        }
      }
    }
  }

  async verifyConfig(codes) {
    let result = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      await this.setFilter({ ...codes, filterExt: 0 });
      const coarse = await this.sweep(this.coarse);
      const points = [...coarse];
      let analysis = analyseCurve(points, this.floorOptions([3, 1]));
      if (!analysis.ok) return { ...codes, ok: false, rangeDb: 0, lowHz: 0, highHz: 0, coarse };
      if (!analysis.lowOpen && analysis.lowBracket) await this.sweep(this.fine(analysis.lowBracket, 'verifyLow'), { into: points });
      if (!analysis.highOpen && analysis.highBracket) await this.sweep(this.fine(analysis.highBracket, 'verifyHigh'), { into: points });
      analysis = analyseCurve(points, this.floorOptions([3, 1]));
      const steady = await this.recheck(points, analysis);
      result = {
        filtBw: codes.filtBw,
        filtCode: codes.filtCode,
        hpf: codes.hpf,
        lowHz: analysis.lowHz,
        highHz: analysis.highHz,
        low1Hz: analysis.low1Hz,
        high1Hz: analysis.high1Hz,
        lowOpen: analysis.lowOpen,
        highOpen: analysis.highOpen,
        plateauDb: analysis.plateauDb,
        rangeDb: analysis.rangeDb,
        ok: steady,
        coarse,
      };
      if (steady) return result;
    }
    return result;
  }

  /**
   * Verification: each pick swept in full; a target
   * whose pick came out narrower than the target plus the allowance (the
   * width chooseConfig will ask of it) gets its next candidate verified,
   * once, within the cap.
   */
  async verify(picks, byTarget) {
    const done = new Map();
    let count = 0;
    const run = async codes => {
      const k = key(codes);
      if (done.has(k)) return done.get(k);
      if (count >= this.maxVerifications) return null;
      count += 1;
      const result = await this.unit(this.perVerification, () => this.verifyConfig(codes));
      done.set(k, result);
      return result;
    };
    for (const pick of picks) await run(pick);
    for (const { targetHz, candidates } of byTarget) {
      if (candidates.length < 2 || count >= this.maxVerifications) continue;
      const first = done.get(key(candidates[0]));
      // Served only with the allowance, as chooseConfig will judge it.
      if (!first || !first.ok || widthOf(first) >= targetHz + widthAllowance(targetHz)) continue;
      const next = candidates.find((c, i) => i > 0 && !done.has(key(c)));
      if (next) {
        this.total += this.perVerification;
        await run(next);
      }
    }
    return [...done.values()].filter(Boolean);
  }

  /**
   * The two-rate ghost check: poor
   * decimation rejection shows a ghost passband one sample rate away from
   * the real one, so it moves with the rate while the real response does
   * not. The narrowest kept configuration (at most half the rate wide when
   * there is one) is swept again at 1.8 MS/s; the two sweeps, each
   * relative to its own plateau, must agree wherever the real response is
   * in its stopband.
   */
  async aliasCheck(kept) {
    const target = kept.find(c => widthOf(c) <= MEAS_SAMPLE_RATE / 2) ?? kept[0];
    const atMeas = target.coarse;
    await this.setRate(ALIAS_CHECK_RATE);
    await this.setFilter({ filtBw: target.filtBw, filtCode: target.filtCode, hpf: target.hpf, filterExt: 0 });
    let atCheck;
    try {
      atCheck = await this.sweep(this.coarse);
    } finally {
      // Back at the run's rate, unless cancelled: then no port call follows,
      // and the device's restore sets the user's rate anyway.
      if (!this.cancelled()) this.sampleRate = await this.port.setRate(MEAS_SAMPLE_RATE);
    }
    const plateau = points => analyseCurve(points).plateauDb;
    const pMeas = plateau(atMeas);
    const pCheck = plateau(atCheck);
    const nearest = (points, fHz) => {
      let best = null;
      for (const p of points) {
        if (Math.abs(p.fHz - fHz) <= ALIAS_NEAREST_HZ && (!best || Math.abs(p.fHz - fHz) < Math.abs(best.fHz - fHz))) best = p;
      }
      return best;
    };
    const limit = 10 ** (ALIAS_GHOST_MAX_DB / 10);
    const stopband = 10 ** (ALIAS_STOPBAND_DB / 10);
    // Every coarse point where the real response (the lower of the two
    // readings: a ghost only adds power) is in the stopband: there one
    // rate's ghost shows as a difference. The spec compared only the four
    // ghost positions, centre ± 2.4 MHz and ± 1.8 MHz, which a
    // configuration wider than 1.2 MHz covers with the other rate's own
    // ghost: in the shrunk fixture plan (narrowest kept 1.65 MHz) that
    // check saw nothing at A = -10 dB. A ghost is a passband, several
    // coarse points wide, so it must show at two neighbouring points with
    // the same sign, or at one point 6 dB clear of the limit (a rounded
    // configuration may leave a single stopband point outside its skirts):
    // on a real stick the narrowest configuration's floor sat only 20 dB
    // under its plateau, and single floor readings differed by up to -24.8 dB
    // of it between the two sweeps, noise and nothing else.
    let worst = 0;
    let compared = 0;
    let previous = 0;
    let ghost = null;
    for (const a of [...atMeas].sort((x, y) => x.fHz - y.fHz)) {
      const b = nearest(atCheck, a.fHz);
      if (!b) { previous = 0; continue; }
      const linMeas = 10 ** ((a.db - pMeas) / 10);
      const linCheck = 10 ** ((b.db - pCheck) / 10);
      if (Math.min(linMeas, linCheck) > stopband) { previous = 0; continue; }
      compared += 1;
      const excess = linMeas - linCheck;
      const over = Math.abs(excess) > limit ? Math.sign(excess) : 0;
      if (over !== 0 && over === previous) {
        const level = Math.min(Math.abs(excess), Math.abs(ghost ?? excess));
        worst = Math.max(worst, level);
      }
      if (Math.abs(excess) > ALIAS_SINGLE_POINT_FACTOR * limit) worst = Math.max(worst, Math.abs(excess));
      ghost = over !== 0 ? excess : null;
      previous = over;
    }
    if (worst > limit) {
      throw new MeasureFailure('alias', { ghostDb: 10 * Math.log10(worst), compared });
    }
  }
}
