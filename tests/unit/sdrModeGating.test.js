// Mode gating in the engine: a VfoChannel runs a mode-specific stage only
// in the modes where the Radio section offers its control. The rail hides a
// control the mode ignores, so a stage still running behind a hidden
// row is a setting the user cannot see: a CTCSS tone left on in NFM used to
// mute AM, and NB/NR/the notches still processed RAW. The stored settings
// stay as they are (the channel only skips the stage), so switching back to
// NFM brings the tone gate back.
//
// The table below is written out here as the
// requirement; the engine's shared table is checked against it, and every
// stage is checked on a real VfoChannel with synthetic signals.

import { describe, expect, it } from 'vitest';
import { VfoChannel } from '@/sdr/vfo/vfo-channel';

const RATE = 240000;
const BLOCK = 12000; // 50 ms at RATE
const UI_MODES = ['nfm', 'wfm', 'am', 'sam', 'dsb', 'usb', 'lsb', 'cw', 'cwr', 'raw', 'iq'];
const BANDWIDTH = {
  nfm: 12500, wfm: 200000, am: 8000, sam: 8000, dsb: 8000,
  usb: 2700, lsb: 2700, cw: 500, cwr: 500, raw: 25000, iq: 25000,
};

const ALL = UI_MODES;
const FM = ['nfm', 'wfm'];
const RAW = ['raw', 'iq'];
const NOT_RAW = UI_MODES.filter(mode => !RAW.includes(mode));
const FILTER = ['am', 'sam', 'dsb', 'usb', 'lsb', 'cw', 'cwr'];
// The requirement, row by row (the keys are the Radio section's mode-dependent rows).
const U8 = {
  shape: NOT_RAW,
  passband: FILTER,
  ctcss: ['nfm'],
  highpass: ['nfm'],
  deemp: FM,
  dev: ['nfm'],
  stereo: ['wfm'],
  rds: ['wfm'],
  agc: NOT_RAW,
  nr: NOT_RAW,
  nb: NOT_RAW,
  notch: NOT_RAW,
  manual: NOT_RAW,
  cw: ['cw', 'cwr'],
  raw: RAW,
};

// Deterministic noise (mulberry32).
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

/**
 * Something every stage has work on: a carrier on the dial (CW's pitch
 * tone) and two weaker ones 1 kHz above and 1.3 kHz below it (USB and LSB
 * tones; beats for AM and FM), so every mode hears steady tones for the
 * notches; noise for NR; an impulse every 4000 samples, far over the
 * blanker's 3× the running peak (left out for the other stages: in AM the
 * clicks bury the tones the auto notch looks for). Generated once, sliced
 * per block.
 */
function busySignal(blocks, { impulses = true, seed = 7 } = {}) {
  const n = blocks * BLOCK;
  const rand = mulberry32(seed);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const up = (2 * Math.PI * 1000 * i) / RATE;
    const down = (-2 * Math.PI * 1300 * i) / RATE;
    I[i] = 0.3 + 0.1 * Math.cos(up) + 0.1 * Math.cos(down) + 0.02 * (rand() * 2 - 1);
    Q[i] = 0.1 * Math.sin(up) + 0.1 * Math.sin(down) + 0.02 * (rand() * 2 - 1);
    if (impulses && i % 4000 === 100) {
      I[i] += 8;
      Q[i] += 8;
    }
  }
  return { I, Q, blocks };
}

/** NFM: a 1 kHz tone at 2.5 kHz deviation, plus a sub-audible tone if asked. */
function nfmSignal(blocks, { toneHz = 0 } = {}) {
  const n = blocks * BLOCK;
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    let m = 2500 * Math.sin(2 * Math.PI * 1000 * t);
    if (toneHz > 0) m += 500 * Math.sin(2 * Math.PI * toneHz * t);
    phase += (2 * Math.PI * m) / RATE;
    I[i] = 0.3 * Math.cos(phase);
    Q[i] = 0.3 * Math.sin(phase);
  }
  return { I, Q, blocks };
}

/** AM: a carrier on the dial, 50 % modulated by 1 kHz. */
function amSignal(blocks) {
  const n = blocks * BLOCK;
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    I[i] = 0.3 * (1 + 0.5 * Math.sin((2 * Math.PI * 1000 * i) / RATE));
  }
  return { I, Q, blocks };
}

/** Runs the signal through, returns copies of the last block's L (and R). */
function run(channel, { I, Q, blocks }) {
  let left = null;
  let right = null;
  for (let b = 0; b < blocks; b++) {
    const from = b * BLOCK;
    const out = channel.process(I.subarray(from, from + BLOCK), Q.subarray(from, from + BLOCK));
    left = out.slice();
    right = channel.getStereoRight()?.slice() ?? null;
  }
  return { left, right };
}

function rms(buf, from = 0) {
  let sum = 0;
  for (let i = from; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, buf.length - from));
}

function identical(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}

function maxDiff(a, b) {
  let max = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) max = Math.max(max, Math.abs(a[i] - b[i]));
  return max;
}

// The squelch is off in the comparisons, so only the stage under test can
// tell the two channels apart.
const channel = (mode, extra = {}) => new VfoChannel({
  sampleRate: RATE,
  mode,
  bandwidth: BANDWIDTH[mode],
  squelchEnabled: false,
  highpass: false,
  ...extra,
});

// Each stage switched on over a plain channel (high-pass off, nothing on).
// Real DSP over many modes: give a loaded machine room (1.4 s at most alone).
const SLOW = 30_000;

const STAGE_ON = {
  ctcss: { ctcssHz: 127.3 },
  highpass: { highpass: true },
  nb: { nbEnabled: true },
  nr: { nrEnabled: true },
  notch: { autoNotch: true },
  manual: { manualNotches: [1000] },
};

describe('mode gating in the engine: the shared mode table', () => {
  it('is exactly the table above for every mode the UI offers', async () => {
    const { MODE_STAGES, modeUses } = await import('@/sdr/vfo/modeStages');
    expect(Object.keys(MODE_STAGES)).toEqual(Object.keys(U8));
    for (const [stage, modes] of Object.entries(U8)) {
      for (const mode of UI_MODES) {
        expect([stage, mode, MODE_STAGES[stage](mode)]).toEqual([stage, mode, modes.includes(mode)]);
        expect(modeUses(stage, mode)).toBe(modes.includes(mode));
      }
    }
    expect(modeUses('nonsense', 'nfm')).toBe(false);
  });
});

describe('mode gating in the engine: each stage runs only where its row shows', () => {
  const signal = busySignal(16);
  const quiet = busySignal(16, { impulses: false });
  for (const [stage, on] of Object.entries(STAGE_ON)) {
    for (const mode of UI_MODES) {
      const runs = U8[stage].includes(mode);
      it(`${stage} ${runs ? 'changes' : 'leaves untouched'} the ${mode.toUpperCase()} audio`, () => {
        const input = stage === 'nb' ? signal : quiet;
        const plain = run(channel(mode), input);
        const withStage = run(channel(mode, on), input);
        if (runs) {
          expect(maxDiff(plain.left, withStage.left)).toBeGreaterThan(1e-6);
        } else {
          expect(identical(plain.left, withStage.left)).toBe(true);
          if (plain.right) expect(identical(plain.right, withStage.right)).toBe(true);
        }
      }, SLOW);
    }
  }

  it('leaves RAW unprocessed on every output with every noise stage on', () => {
    const allOn = { ...STAGE_ON.nb, ...STAGE_ON.nr, ...STAGE_ON.notch, ...STAGE_ON.manual, highpass: true, ctcssHz: 127.3 };
    for (const mode of RAW) {
      for (const rawOutput of ['iq', 'i', 'q', 'magnitude', 'phase']) {
        const plain = run(channel(mode, { rawOutput }), signal);
        const loaded = run(channel(mode, { rawOutput, ...allOn }), signal);
        expect([mode, rawOutput, identical(plain.left, loaded.left)]).toEqual([mode, rawOutput, true]);
        if (rawOutput === 'iq') expect(identical(plain.right, loaded.right)).toBe(true);
      }
    }
  }, SLOW);
});

describe('mode gating in the engine: a stale CTCSS tone', () => {
  it('mutes NFM without the tone, never mutes AM, and gates NFM again on the way back', () => {
    const vfo = new VfoChannel({
      sampleRate: RATE, mode: 'nfm', bandwidth: 12500,
      squelchEnabled: true, squelchDbfs: -100, squelchTailMs: 0, ctcssHz: 127.3,
    });
    // NFM, no tone on the air: the tone gate keeps it shut.
    const shut = run(vfo, nfmSignal(30));
    expect(vfo.isCtcssOpen()).toBe(false);
    expect(vfo.isSquelchOpen()).toBe(false);
    expect(rms(shut.left)).toBe(0);
    // AM with the tone still stored: audible, the gate is the level alone.
    vfo.setMode('am', 8000);
    const am = run(vfo, amSignal(20));
    expect(vfo.isSquelchOpen()).toBe(true);
    expect(vfo.isCtcssOpen()).toBe(true);
    expect(rms(am.left, 100)).toBeGreaterThan(0.01);
    // The stored settings are untouched.
    expect(vfo.ctcssHz).toBe(127.3);
    expect(vfo.highpass).toBe(true);
    // Back to NFM: the tone gate is back, shut without the tone…
    vfo.setMode('nfm', 12500);
    run(vfo, nfmSignal(30));
    expect(vfo.isSquelchOpen()).toBe(false);
    // …and open with it.
    const toned = run(vfo, nfmSignal(30, { toneHz: 127.3 }));
    expect(vfo.isCtcssOpen()).toBe(true);
    expect(vfo.isSquelchOpen()).toBe(true);
    expect(rms(toned.left, 100)).toBeGreaterThan(0.01);
  }, SLOW);

  it('keeps the high-pass setting through AM: on again in NFM', () => {
    const vfo = channel('nfm', { highpass: true });
    const ref = channel('nfm', { highpass: true });
    const plain = channel('nfm');
    run(vfo, nfmSignal(4));
    vfo.setMode('am', 8000);
    run(vfo, amSignal(4));
    vfo.setMode('nfm', 12500);
    const signal = nfmSignal(8, { toneHz: 100 });
    const back = run(vfo, signal);
    const expected = run(ref, signal);
    // The NFM high-pass runs again (a 100 Hz tone is cut): by the last
    // block the detour through AM is indistinguishable from never leaving.
    expect(maxDiff(back.left, run(plain, signal).left)).toBeGreaterThan(1e-3);
    expect(maxDiff(back.left, expected.left)).toBeLessThan(1e-3);
  }, SLOW);
});

describe('mode gating in the engine: what stays in every mode', () => {
  it('squelch: shuts every mode at 0 dBFS and opens it at −120 dBFS', () => {
    const signal = busySignal(6);
    for (const mode of UI_MODES) {
      const shut = run(channel(mode, { squelchEnabled: true, squelchDbfs: 0, squelchTailMs: 0 }), signal);
      const open = run(channel(mode, { squelchEnabled: true, squelchDbfs: -120, squelchTailMs: 0 }), signal);
      expect([mode, rms(shut.left)]).toEqual([mode, 0]);
      expect([mode, rms(open.left) > 0]).toEqual([mode, true]);
    }
  }, SLOW);

  it('AGC: every non-RAW mode has a loop the presets drive; RAW has none', () => {
    for (const mode of ALL) {
      const vfo = channel(mode);
      const agc = vfo.demodulator.agc ?? null;
      if (U8.agc.includes(mode)) {
        expect([mode, agc !== null]).toEqual([mode, true]);
        vfo.setAgcPreset('off');
        expect(agc.enabled).toBe(false);
        vfo.setAgcPreset('medium');
        expect(agc.enabled).toBe(true);
      } else {
        expect([mode, agc]).toEqual([mode, null]);
      }
    }
  }, SLOW);

  it('de-emphasis: changes NFM and WFM audio, nothing else', () => {
    const signal = busySignal(6);
    for (const mode of ALL) {
      const a = run(channel(mode, { deEmphasisUs: 0 }), signal);
      const b = run(channel(mode, { deEmphasisUs: 75 }), signal);
      expect([mode, identical(a.left, b.left)]).toEqual([mode, !U8.deemp.includes(mode)]);
    }
  }, SLOW);
});
