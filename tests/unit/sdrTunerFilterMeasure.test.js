// Clean-room implementation of the R8xx IF-filter control, written from a
// specification built on the Rafael Micro R820T2 Register Description, the
// R820T datasheet and the Realtek RTL2832U datasheet. No GPL/LGPL driver
// source was consulted.
//
// The measurement orchestrator against a fake port. Most cases
// inject measureStep with the spec's step model (window averaging, the
// decimation leakage A and the ADC fold partner) instead of synthesising
// samples; one runs real sample blocks through bandPower. The fixture
// families are arbitrary, not hardware claims.
import { describe, expect, it } from 'vitest';
import { MeasurementRun, measureTunerFilter } from '@/sdr/device/filter-measurement.js';
import { chooseConfig, widthOf } from '@/sdr/tuner/r8xx-filter.js';

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gaussian(rand) {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

// The fixture families: highHz(filtBw, filtCode) = base[filtBw]
// × (1 - 0.03 × filtCode), lowHz(hpf) = 150 kHz + (15 - hpf) × 250 kHz,
// order 4.
const BASE = [9.0e6, 7.8e6, 7.8e6, 6.6e6];
const highOf = c => BASE[c.filtBw] * (1 - 0.03 * c.filtCode);
const lowOf = c => 150_000 + (15 - c.hpf) * 250_000;
const ORDER = 4;
const response = (codes, f) => {
  if (!codes || f <= 0) return 0;
  const L = lowOf(codes);
  const H = highOf(codes);
  return 1 / ((1 + (L / f) ** (2 * ORDER)) * (1 + (f / H) ** (2 * ORDER)));
};
// The window offsets around DC the estimator averages (6..26 bins of 1024
// at 2.4 MS/s, on both sides).
const OFFSETS = (() => {
  const out = [];
  for (let k = 6; k <= 26; k += 2) out.push((k * 2_400_000) / 1024);
  return [...out, ...out.map(v => -v)];
})();
const dB = x => 10 * Math.log10(x);

/**
 * The step model: measured(fD) = mean over the window of R(fD - nu)
 * + A·[R(fD - fs) + R(fD + fs)] + R(28.8 MHz - fD) + floor, scaled by the
 * gains, plus 0.2 dB of Gaussian noise. Options switch on the failure
 * fixtures.
 */
function stepModel({
  A = -40,
  floorDb = -30,
  noiseDb = 0.2,
  seed = 1,
  interference = null, // loHz -> [lowIfHz, highIfHz] of a broadband +10 dB signal, or null
  clip = false,
  compress = false,
  driftDbPerStep = 0,
  stallAt = null, // step indexes that return a stalled (invalid) block
  lpfOutOfOrder = null, // codes -> extra Hz on highHz
} = {}) {
  const rand = mulberry32(seed);
  const calls = [];
  const R = (codes, f) => {
    if (!lpfOutOfOrder) return response(codes, f);
    const shifted = { ...codes };
    const extra = lpfOutOfOrder(codes);
    if (!extra) return response(codes, f);
    const H = highOf(shifted) + extra;
    const L = lowOf(shifted);
    return f <= 0 ? 0 : 1 / ((1 + (L / f) ** (2 * ORDER)) * (1 + (f / H) ** (2 * ORDER)));
  };
  const fn = (fD, state) => {
    calls.push(fD);
    const { codes, gains, sampleRate: fs, loHz, step } = state;
    if (stallAt?.includes(step)) return { db: Number.NEGATIVE_INFINITY, valid: false, clipFraction: 0, rms: 0 };
    let r = 0;
    for (const nu of OFFSETS) r += R(codes, fD - nu);
    r /= OFFSETS.length;
    r += 10 ** (A / 10) * (R(codes, fD - fs) + R(codes, fD + fs));
    r += R(codes, 28_800_000 - fD);
    const band = interference?.(loHz);
    if (band && fD >= band[0] && fD <= band[1]) r += 10 * R(codes, fD);
    r += 10 ** (floorDb / 10);
    const gainDb = 2 * gains.lna + 2 * gains.mixer + (-12 + 3.5 * gains.vga) - 60;
    let amplitude = 10 ** (gainDb / 20);
    if (compress && amplitude > 1.2) amplitude = 1.2 + (amplitude - 1.2) * 0.2;
    const db = dB(amplitude * amplitude * r) + noiseDb * gaussian(rand) + driftDbPerStep * step;
    return { db, valid: true, clipFraction: clip ? 0.01 : 0, rms: 0.05 * amplitude };
  };
  fn.calls = calls;
  return fn;
}

// A port that records every call; setLo reports the LO it was asked for.
function fakePort({ onCall = null } = {}) {
  const log = [];
  const record = (name, ...args) => {
    log.push([name, ...args]);
    onCall?.(name);
  };
  return {
    log,
    tuner: 'R820T',
    calCode: 6,
    setLo: async lo => { record('setLo', lo); return lo; },
    setFilter: async codes => { record('setFilter', codes); },
    setGains: async gains => { record('setGains', gains); },
    setDemodIf: async hz => { record('setDemodIf', hz); return hz; },
    setRate: async rate => { record('setRate', rate); return rate; },
    read: async n => { record('read', n); return new Uint8Array(2 * n); },
  };
}

// A shrunk plan: 4 LPF codes, 4 HPF codes, 500 kHz coarse steps.
const SMALL = Object.freeze({
  lpfCodes: [{ filtBw: 0, filtCode: 0 }, { filtBw: 1, filtCode: 5 }, { filtBw: 3, filtCode: 10 }, { filtBw: 3, filtCode: 15 }],
  hpfCodes: [15, 11, 6, 2],
  coarseStepHz: 500_000,
});
const TARGETS = [500_000, 1_000_000, 2_000_000, 4_000_000, 6_000_000];

// The model's -3 dB points for a configuration (no window, no leakage):
// bisection from the passband peak.
function modelEdges(codes) {
  const db = f => dB(response(codes, f));
  let peak = 100_000;
  for (let f = 100_000; f <= 11_100_000; f += 5000) if (db(f) > db(peak)) peak = f;
  const grid = [];
  for (let f = 100_000; f <= 11_100_000; f += 5000) grid.push(db(f));
  const max = Math.max(...grid);
  const within = grid.filter(v => v >= max - 1).sort((a, b) => a - b);
  const mid = within.length >> 1;
  const T = (within.length % 2 ? within[mid] : (within[mid - 1] + within[mid]) / 2) - 3;
  const bisect = (a, b) => {
    let lo = a;
    let hi = b;
    const sa = Math.sign(db(lo) - T);
    for (let i = 0; i < 60; i++) {
      const m = (lo + hi) / 2;
      if (Math.sign(db(m) - T) === sa) lo = m;
      else hi = m;
    }
    return (lo + hi) / 2;
  };
  return {
    lowHz: db(100_000) >= T ? 100_000 : bisect(100_000, peak),
    highHz: db(10_500_000) >= T ? 10_500_000 : bisect(peak, 10_500_000),
  };
}

const run = (model, extra = {}) => measureTunerFilter(fakePort(), {
  plan: SMALL,
  targetsHz: TARGETS,
  maxRate: 3_200_000,
  eepromHash: '3f1c9a0b7e22d415',
  measureStep: model,
  ...extra,
});

describe('measureTunerFilter with the step model', () => {
  it('a clean run (A = -40 dB) keeps edges near the model’s and covers every reachable target', async () => {
    const result = await run(stepModel());
    expect(result.status, JSON.stringify(result)).toBe('done');
    const { table } = result;
    expect(table).toMatchObject({ v: 1, algo: 1, tuner: 'R820T', calCode: 6, fingerprint: { eepromHash: '3f1c9a0b7e22d415' }, loHz: 360_000_000 });
    expect(table.configs.length).toBeGreaterThan(2);
    for (const config of table.configs) {
      const truth = modelEdges(config);
      const tolLow = Math.max(40_000, 0.015 * truth.lowHz);
      const tolHigh = Math.max(40_000, 0.015 * truth.highHz);
      expect(Math.abs(config.lowHz - truth.lowHz), JSON.stringify(config)).toBeLessThanOrEqual(tolLow);
      expect(Math.abs(config.highHz - truth.highHz), JSON.stringify(config)).toBeLessThanOrEqual(tolHigh);
    }
    const widest = Math.max(...table.configs.map(widthOf));
    for (const target of TARGETS) {
      if (target > widest) continue;
      expect(table.configs.some(c => widthOf(c) >= target), `target ${target}`).toBe(true);
    }
    // And the chooser finds a real fit for a mid width at 2.4 MS/s.
    expect(chooseConfig(table, 2_000_000, { sampleRate: 2_400_000 })?.reason).toBe(null);
    // The default filter's edges were recorded, with and without FILTER_EXT.
    expect(table.openDefault).toMatchObject({ lowOpen: false, highOpen: false });
    expect(table.openDefaultNoExt).not.toBe(null);
    expect(table.floorDb).toBeLessThan(-20);
  }, 20_000);

  it('fails with alias when the decimation lets a ghost through (A = -10 dB)', async () => {
    const result = await run(stepModel({ A: -10 }));
    expect(result).toMatchObject({ status: 'failed', code: 'alias' });
  }, 20_000);

  it('reports progress in phase order, monotone, ending at 1, with no ETA for the first 20 steps', async () => {
    const seen = [];
    let t = 0;
    const result = await run(stepModel(), {
      onProgress: p => seen.push(p),
      now: () => (t += 3),
    });
    expect(result.status).toBe('done');
    const phases = seen.map(p => p.phase).filter((p, i, all) => p !== all[i - 1]);
    expect(phases).toEqual(['level', 'check', 'floor', 'lpf', 'hpf', 'verify', 'alias', 'repeat']);
    for (let i = 1; i < seen.length; i++) expect(seen[i].fraction).toBeGreaterThanOrEqual(seen[i - 1].fraction);
    expect(seen.at(-1).fraction).toBe(1);
    expect(seen.filter(p => p.done <= 20).every(p => p.etaMs === null)).toBe(true);
    expect(seen.some(p => Number.isFinite(p.etaMs) && p.etaMs > 0)).toBe(true);
  }, 20_000);

  it('cancels after k steps with no port call after the cancelling check', async () => {
    const model = stepModel();
    let stop = false;
    let callsAtCancel = null;
    const port = fakePort();
    const result = await measureTunerFilter(port, {
      plan: SMALL,
      targetsHz: TARGETS,
      measureStep: (fD, state) => {
        if (model.calls.length >= 37) stop = true;
        return model(fD, state);
      },
      cancelled: () => {
        if (stop && callsAtCancel === null) callsAtCancel = port.log.length;
        return stop;
      },
    });
    expect(result).toEqual({ status: 'cancelled' });
    expect(port.log.length).toBe(callsAtCancel);
  }, 20_000);

  it('moves to the next LO when interference sits on the first, and fails when it sits on all', async () => {
    const firstOnly = await run(stepModel({ interference: lo => (lo === 360_000_000 ? [2_000_000, 3_000_000] : null) }));
    expect(firstOnly.status, JSON.stringify(firstOnly)).toBe('done');
    expect(firstOnly.table.loHz).toBe(504_000_000);
    const everywhere = await run(stepModel({
      interference: lo => {
        const at = { 360_000_000: 1_000_000, 504_000_000: 2_500_000, 648_000_000: 4_000_000, 792_000_000: 5_500_000 }[lo];
        return [at, at + 1_000_000];
      },
    }));
    expect(everywhere).toMatchObject({ status: 'failed', code: 'interference' });
  }, 30_000);

  it('fails with level when the stick clips, and the linearity step catches compression', async () => {
    expect(await run(stepModel({ clip: true }))).toMatchObject({ status: 'failed', code: 'level' });
    // Compression after the VGA: the output never clips and its rms reaches
    // the target, but two VGA steps move it by about 2 dB, not 7.
    expect(await run(stepModel({ compress: true }))).toMatchObject({ status: 'failed', code: 'level' });
  }, 20_000);

  it('fails with unstable when the response drifts over the run', async () => {
    const result = await run(stepModel({ driftDbPerStep: 0.004 }));
    expect(result, JSON.stringify(result)).toMatchObject({ status: 'failed', code: 'unstable' });
  }, 20_000);

  it('fails with usb when a step stalls twice in a row', async () => {
    const result = await run(stepModel({ stallAt: [150, 151] }));
    expect(result).toMatchObject({ status: 'failed', code: 'usb' });
  }, 20_000);

  // 16 low-pass codes of one coarse step: the 25 % rule allows 4 bad.
  const SIXTEEN = { ...SMALL, lpfCodes: Array.from({ length: 16 }, (_, code) => ({ filtBw: 1, filtCode: code })) };
  it('excludes three low-pass codes out of order and completes; five make the run inconsistent', async () => {
    // A raised high edge on the listed codes (900 kHz: well past the 60 kHz
    // tolerance against the codes either side).
    const raise = list => codes => (codes.filtBw === 1 && list.includes(codes.filtCode) ? 900_000 : 0);
    const three = await run(stepModel({ lpfOutOfOrder: raise([4, 9, 13]) }), { plan: SIXTEEN });
    expect(three.status, JSON.stringify(three)).toBe('done');
    const five = await run(stepModel({ lpfOutOfOrder: raise([3, 5, 8, 11, 13]) }), { plan: SIXTEEN });
    expect(five).toMatchObject({ status: 'failed', code: 'inconsistent' });
  }, 30_000);

  // Counted in steps, not seconds (a loaded machine must not fail it): the
  // full plan stays inside its worst-case budget, which the real stick ran
  // at 31.5 ms a step.
  it('runs the full plan with the injected model within its worst-case step budget', async () => {
    const model = stepModel({ seed: 7 });
    let firstTotal = null;
    const result = await measureTunerFilter(fakePort(), {
      targetsHz: [500_000, 1_000_000, 1_500_000, 2_000_000, 2_500_000, 3_000_000, 4_000_000, 5_000_000, 6_000_000, 7_000_000, 8_000_000, 3_600_000, 4_800_000],
      measureStep: model,
      onProgress: p => { firstTotal ??= p.total; },
    });
    expect(result.status, JSON.stringify(result)).toBe('done');
    expect(result.table.configs.length).toBeGreaterThan(5);
    expect(model.calls.length).toBeGreaterThan(3000);
    expect(model.calls.length).toBeLessThanOrEqual(firstTotal);
  }, 60_000);
});

describe('measureTunerFilter on synthetic sample blocks', () => {
  // A pre-generated pool of complex Gaussian samples, scaled per step by
  // the model's power and quantised to u8 like the stick's output.
  it('measures through bandPower end to end (4-code plan, 8 frames)', async () => {
    const rand = mulberry32(99);
    const POOL = 1 << 17;
    const pool = new Float32Array(2 * POOL);
    for (let i = 0; i < pool.length; i++) pool[i] = gaussian(rand);
    let cursor = 0;
    const state = { codes: null, gains: { lna: 13, mixer: 12, vga: 7 }, fD: 3_570_000, fs: 2_400_000 };
    const power = () => {
      let r = 0;
      for (const nu of OFFSETS) r += response(state.codes, state.fD - nu);
      r = r / OFFSETS.length + 1e-4 * (response(state.codes, state.fD - state.fs) + response(state.codes, state.fD + state.fs))
        + response(state.codes, 28_800_000 - state.fD) + 10 ** (-30 / 10);
      const gainDb = 2 * state.gains.lna + 2 * state.gains.mixer + (-12 + 3.5 * state.gains.vga) - 60;
      return r * 10 ** (gainDb / 10);
    };
    const port = {
      tuner: 'R828D',
      calCode: 9,
      setLo: async lo => lo,
      setFilter: async codes => { state.codes = codes; },
      setGains: async gains => { state.gains = { ...gains }; },
      setDemodIf: async hz => { state.fD = hz; return hz; },
      setRate: async rate => { state.fs = rate; return rate; },
      read: async n => {
        const amp = 0.0355 * Math.sqrt(power());
        const out = new Uint8Array(2 * n);
        for (let i = 0; i < 2 * n; i++) {
          out[i] = Math.max(0, Math.min(255, Math.round(pool[cursor] * amp * 128 + 127.5)));
          cursor = (cursor + 1) % pool.length;
        }
        return out;
      },
    };
    const result = await measureTunerFilter(port, {
      // 8 frames, not the spec's 4: with 4 a step reads ±0.5 dB, and the
      // repeat's 100 kHz on a 4.6 MHz edge (about 5 dB/MHz) is then a coin
      // toss; 8 frames halve the variance and keep the test under 3 s.
      plan: { ...SMALL, frames: 8 },
      targetsHz: TARGETS,
      eepromHash: null,
    });
    expect(result.status, JSON.stringify(result)).toBe('done');
    expect(result.table).toMatchObject({ tuner: 'R828D', calCode: 9, fingerprint: { eepromHash: null } });
    for (const config of result.table.configs) {
      const truth = modelEdges(config);
      expect(Math.abs(config.highHz - truth.highHz), JSON.stringify(config)).toBeLessThanOrEqual(Math.max(60_000, 0.025 * truth.highHz));
    }
  }, 30_000);
});

describe('measureTunerFilter: a strong signal at one LO (seen on a real stick)', () => {
  it('drops an LO whose check sweep clips and goes on with the others', async () => {
    const base = stepModel();
    // DVB-T at 642-650 MHz clipped the 648 MHz sweep at 0.85-1.1 MHz IF;
    // here the 504 MHz curve clips there, so 360 and 648 must agree.
    const model = (fD, state) => {
      const r = base(fD, state);
      return state.loHz === 504_000_000 && fD > 800_000 && fD < 1_200_000 ? { ...r, clipFraction: 0.01 } : r;
    };
    const result = await run(model);
    expect(result.status, JSON.stringify(result)).toBe('done');
    expect(result.table.loHz).toBe(360_000_000);
  }, 20_000);

  it('fails with interference when every LO clips or disagrees', async () => {
    const base = stepModel();
    const model = (fD, state) => {
      const r = base(fD, state);
      return fD > 800_000 && fD < 1_200_000 ? { ...r, clipFraction: 0.01 } : r;
    };
    expect(await run(model)).toMatchObject({ status: 'failed', code: 'interference' });
  }, 20_000);
});

describe('MeasurementRun.verify: the follow-up candidate', () => {
  // A 2 MHz target with two predicted candidates; the first is verified at
  // the width given, the second only when the first does not serve it.
  const verifyWith = async firstWidthHz => {
    const runner = new MeasurementRun(fakePort(), { targetsHz: [2_000_000] });
    const a = { filtBw: 3, filtCode: 10, hpf: 6, lowHz: 1_000_000, highHz: 3_100_000 };
    const b = { filtBw: 3, filtCode: 9, hpf: 6, lowHz: 1_000_000, highHz: 3_200_000 };
    const swept = [];
    runner.verifyConfig = async codes => {
      swept.push(codes.filtCode);
      const highHz = codes.filtCode === 10 ? 1_000_000 + firstWidthHz : 3_200_000;
      return { ...codes, lowHz: 1_000_000, highHz, rangeDb: 30, ok: true };
    };
    await runner.verify([a], [{ targetHz: 2_000_000, candidates: [a, b] }]);
    return swept;
  };

  it('verifies the next candidate when the first came out inside the allowance', async () => {
    // 2.01 MHz is at least 2 MHz but short of 2 MHz + 30 kHz, which is what
    // chooseConfig will ask of it.
    expect(await verifyWith(2_010_000)).toEqual([10, 9]);
  });

  it('stops at the first candidate when it serves the target with the allowance', async () => {
    expect(await verifyWith(2_040_000)).toEqual([10]);
  });
});
