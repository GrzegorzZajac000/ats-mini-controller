// App code (not a port). The `tones` decoder: CTCSS by a Goertzel bank over the 50 EIA/TIA-603 tones and
// DCS by a 134.4 Bd slicer matched against the Golay (23,12) codewords of the
// DCS code list, on the `fm` tap. Signals: the `ctcss` / `dcs` modulations
// (decoderSignals.js) through tests/unit/helpers/toneTap.js; one case runs
// the real VfoChannel's discriminator tap.
import { appendFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CTCSS_TONES as TUNING_TONES } from '@/sdr/tuning.js';
import { CTCSS_TONES, DCS_CODES, dcsLabel } from '@/sdr/decoders/tones/codes.js';
import { createDecoder } from '@/sdr/decoders/tones/decoder.js';
import { createDigitalModulator } from './helpers/decoderSignals.js';
import { TAP_RATE, tapBlocks, toneTap } from './helpers/toneTap.js';
import { bestRatio, blocks as capBlocks, nfmBaseline } from './helpers/decoderBudget.js';

const START = 1_800_000_000_000;

// The DCS code list (facts: the 104 standard octal codes).
const LISTED = `023 025 026 031 032 036 043 047 051 053 054 065 071 072 073 074 114 115 116 122 125 131 132 134
143 145 152 155 156 162 165 172 174 205 212 223 225 226 243 244 245 246 251 252 255 261 263 265 266 271 274
306 311 315 325 331 332 343 346 351 356 364 365 371 411 412 413 423 431 432 445 446 452 454 455 462 464 465
466 503 506 516 523 526 532 546 565 606 612 624 627 631 632 645 654 662 664 703 712 723 731 732 734 743 754`.split(/\s+/);

let spies;
beforeEach(() => { spies = ['log', 'info', 'warn', 'error', 'debug'].map(k => vi.spyOn(console, k)); });
afterEach(() => {
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

/** Feeds the tap; returns { tone, firstAt } where firstAt is the stream offset (s) the wanted tone first showed. */
function run(tap, want = null, d = createDecoder({ rateHz: TAP_RATE, settings: {} })) {
  let at = START;
  let firstAt = null;
  const seen = new Set();
  for (const block of tapBlocks(tap)) {
    d.process(block, TAP_RATE, at);
    at += (block.length * 1000) / TAP_RATE;
    const tone = d.snapshot()?.tone ?? null;
    if (tone) seen.add(`${tone.kind}:${tone.value}${tone.inverted ? 'I' : ''}`);
    if (want && firstAt === null && tone && want(tone)) firstAt = (at - START) / 1000;
  }
  return { tone: d.snapshot()?.tone ?? null, firstAt, seen, d };
}

/**
 * The first listed code (list order) whose NORMAL transmitted bit cycle equals `bits` up to a
 * rotation, from the generator only: codes on one cycle cannot be told apart on air (an
 * inverted code always shares its cycle with a normal one; 526 and 645 share theirs).
 */
function twinOf(bits) {
  const key = b => {
    let best = null;
    for (let r = 0; r < 23; r++) {
      let s = '';
      for (let i = 0; i < 23; i++) s += b[(i + r) % 23];
      if (best === null || s < best) best = s;
    }
    return best;
  };
  const target = key(bits);
  return LISTED.find(code => key(createDigitalModulator({ dcs: { code } }).dcsBits) === target) ?? null;
}

describe('the lists (facts)', () => {
  it('50 CTCSS tones, the same as the squelch list; 104 DCS codes', () => {
    expect(CTCSS_TONES).toHaveLength(50);
    expect([...CTCSS_TONES]).toEqual(TUNING_TONES);
    expect([...DCS_CODES]).toEqual(LISTED);
    expect(Object.isFrozen(CTCSS_TONES) && Object.isFrozen(DCS_CODES)).toBe(true);
  });
});

describe('CTCSS', () => {
  it('identifies every one of the 50 tones, and nothing as DCS', () => {
    for (const hz of CTCSS_TONES) {
      const { tone, seen } = run(toneTap({ ctcss: { hz, deviationHz: 500 } }, 2.5));
      expect(tone, `${hz} Hz`).toMatchObject({ kind: 'ctcss', value: hz });
      expect([...seen], `${hz} Hz`).toEqual([`ctcss:${hz}`]);
    }
  }, 60_000);

  it('a tone 1.5 Hz off a listed one is not taken for its neighbours', () => {
    for (const hz of [67.0, 88.5, 100.0, 131.8, 162.2, 203.5, 254.1]) {
      for (const off of [-1.5, 1.5]) {
        const { seen } = run(toneTap({ ctcss: { hz: hz + off, deviationHz: 500 } }, 3));
        expect([...seen], `${hz + off} Hz`).toEqual([]);
      }
    }
  }, 60_000);

  it('the right tone within 1 s of the first full window at 0.1 of the deviation, with noise and a voice-band tone', () => {
    for (const [hz, seed] of [[88.5, 1], [67.0, 2], [192.8, 3], [254.1, 4]]) {
      const tap = toneTap({ ctcss: { hz, deviationHz: 250 } }, 3, { cnDb: 12, seed, extraToneHz: 1000, extraDevHz: 1500 });
      const { firstAt, seen } = run(tap, t => t.kind === 'ctcss' && t.value === hz);
      expect(firstAt, `${hz} Hz`).not.toBeNull();
      // Two 1 s windows half a second apart: 1.5 s, plus the filter's delay.
      expect(firstAt).toBeLessThanOrEqual(2);
      expect([...seen]).toEqual([`ctcss:${hz}`]);
    }
  }, 60_000);

  it('a plain carrier and plain noise show nothing; a tone that ends is let go', () => {
    expect([...run(toneTap(null, 3)).seen]).toEqual([]);
    expect([...run(toneTap(null, 3, { cnDb: 6 })).seen]).toEqual([]);
    const d = createDecoder({ rateHz: TAP_RATE, settings: {} });
    let at = START;
    for (const block of tapBlocks(toneTap({ ctcss: { hz: 100.0 } }, 2.5))) { d.process(block, TAP_RATE, at); at += (block.length * 1000) / TAP_RATE; }
    expect(d.snapshot().tone).toMatchObject({ kind: 'ctcss', value: 100.0 });
    for (const block of tapBlocks(toneTap(null, 2.5))) { d.process(block, TAP_RATE, at); at += (block.length * 1000) / TAP_RATE; }
    expect(d.snapshot().tone).toBeNull();
    // The table keeps the row it saw.
    expect(d.snapshot().table.rows.map(r => r.cells.value)).toEqual([100.0]);
  });
});

describe('DCS', () => {
  it('identifies every listed code, normal and inverted, as the first listed normal code on its bit cycle, and no CTCSS', () => {
    for (const code of LISTED) {
      for (const inverted of [false, true]) {
        const mod = createDigitalModulator({ dcs: { code, inverted } });
        const twin = twinOf(mod.dcsBits);
        const want = twin ? `${twin}N` : `${code}I`;
        const { tone, seen } = run(toneTap({ dcs: { code, inverted } }, 1.5));
        expect(tone && dcsLabel(tone), `${code}${inverted ? 'I' : 'N'}`).toBe(want);
        expect([...seen].filter(s => s.startsWith('ctcss')), `${code}${inverted ? 'I' : 'N'}`).toEqual([]);
      }
    }
  }, 120_000);

  it('the code within 2 s at 0.1 of the deviation with noise', () => {
    for (const [code, inverted, seed] of [['023', false, 5], ['754', false, 6], ['411', true, 7], ['152', false, 8]]) {
      const mod = createDigitalModulator({ dcs: { code, inverted } });
      const label = `${twinOf(mod.dcsBits) ?? code}${twinOf(mod.dcsBits) ? 'N' : 'I'}`;
      const tap = toneTap({ dcs: { code, inverted, deviationHz: 250 } }, 2.5, { cnDb: 12, seed });
      const { firstAt } = run(tap, t => t.kind === 'dcs' && dcsLabel(t) === label);
      expect(firstAt, label).not.toBeNull();
      expect(firstAt).toBeLessThanOrEqual(2);
    }
  }, 60_000);
});

describe('the view', () => {
  it('table (kind, value, level dB, since) and tone with stream times; frozen; the same object while unchanged', () => {
    const d = createDecoder({ rateHz: TAP_RATE, settings: {} });
    expect(d.snapshot()).toBeNull();
    const { d: same } = run(toneTap({ dcs: { code: '023' } }, 1.5), null, d);
    const view = same.snapshot();
    expect(view.table.columns.map(c => [c.key, c.kind])).toEqual([['kind', 'text'], ['value', 'num'], ['level', 'num'], ['since', 'time']]);
    for (const c of view.table.columns) expect(c.labelKey).toMatch(/^SdrDecoderTones\.columns\./);
    expect(view.table.rows).toHaveLength(1);
    const row = view.table.rows[0];
    expect(row.cells).toMatchObject({ kind: 'DCS', value: '023N' });
    expect(row.cells.level).toBeLessThan(0);
    expect(row.cells.since).toBeGreaterThanOrEqual(START);
    expect(row.cells.since).toBeLessThan(START + 1500);
    expect(view.tone).toEqual({ kind: 'dcs', value: '023', inverted: false, sinceMs: row.cells.since });
    expect(Object.isFrozen(view) && Object.isFrozen(view.table) && Object.isFrozen(view.tone)).toBe(true);
    expect(d.snapshot()).toBe(view);
    expect(d.stats().messages).toBe(1);
  });

  it('level: 0.1 of the full deviation reads about −20 dB', () => {
    const { d } = run(toneTap({ ctcss: { hz: 88.5, deviationHz: 250 } }, 2.5));
    expect(d.snapshot().table.rows[0].cells.level).toBeGreaterThan(-23);
    expect(d.snapshot().table.rows[0].cells.level).toBeLessThan(-17);
  });
});

describe('through the real VfoChannel tap', () => {
  it('an NFM carrier with CTCSS 88.5 Hz at 2.4 MS/s reads 88.5 off getDiscriminator()', async () => {
    const { VfoChannel } = await import('@/sdr/vfo/vfo-channel.js');
    const RATE = 2_400_000;
    const OFFSET = 100_000;
    const seconds = 2.5;
    const n = RATE * seconds;
    const I = new Float32Array(n);
    const Q = new Float32Array(n);
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    createDigitalModulator({ ctcss: { hz: 88.5, deviationHz: 300 } }).render(re, im, n, RATE, 0);
    const a = 10 ** (-30 / 20);
    for (let i = 0; i < n; i++) {
      const p = (2 * Math.PI * OFFSET * i) / RATE;
      const c = Math.cos(p);
      const s = Math.sin(p);
      I[i] = a * (re[i] * c - im[i] * s);
      Q[i] = a * (re[i] * s + im[i] * c);
    }
    const channel = new VfoChannel({ sampleRate: RATE, offsetHz: OFFSET, mode: 'nfm', bandwidth: 12_500 });
    channel.wantDiscriminator(true);
    const d = createDecoder({ rateHz: 48_000, settings: {} });
    let at = START;
    capBlocks({ I, Q }, (bi, bq) => {
      channel.process(bi, bq);
      const tap = channel.getDiscriminator();
      d.process(tap, 48_000, at);
      at += (tap.length * 1000) / 48_000;
    });
    expect(d.snapshot().tone).toMatchObject({ kind: 'ctcss', value: 88.5 });
  }, 60_000);
});

describe('CPU budget', () => {
  it('the bank plus the DCS correlator on 1 s of tap ≤ 0.02× of one NFM VfoChannel', () => {
    const baseline = nfmBaseline();
    const blocks = tapBlocks(toneTap({ ctcss: { hz: 88.5 } }, 1));
    const d = createDecoder({ rateHz: TAP_RATE, settings: {} });
    let at = START;
    const ratio = bestRatio(() => { for (const b of blocks) { d.process(b, TAP_RATE, at); at += 6.8; } }, baseline);
    globalThis.__budgets = { ...globalThis.__budgets, B17: ratio };
    if (process.env.SDR_BUDGET_OUT) appendFileSync(process.env.SDR_BUDGET_OUT, `${JSON.stringify({ B17: ratio })}\n`);
    expect(ratio).toBeLessThanOrEqual(0.02);
  }, 60_000);
});
