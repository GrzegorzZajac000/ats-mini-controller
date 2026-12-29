// Clean-room implementation of WSPR decoding, written
// from a specification built on G4JNT's WSPR description
// and textbooks. No GPL/LGPL decoder source was consulted.
// The specification's worked
// example, the message checks, Fano, the slot adapter, the slot time
// (≤ 10 s a slot), sensitivity (≥ 9 of 10 at −24 dB with drift; −27 dB reported),
// noise and fuzz. Signals: tests/unit/helpers/wsprSignal.js.
import { afterAll, describe, expect, it } from 'vitest';
import { appendFileSync } from 'node:fs';
import { WSPR_ORDER, WSPR_SYNC } from '@/sdr/decoders/wspr/constants.js';
import { channelSymbols, convEncode, fanoDecode, packMessage, unpackMessage } from '@/sdr/decoders/wspr/fano.js';
import { createDecoder } from '@/sdr/decoders/wspr/decoder.js';
import { decoderById } from '@/sdr/decoders/registry.js';
import { RATE, SLOT_MS, STREAM_START, codeBits, cut, interleave, packBytes, wsprSlot, wsprSymbols } from './helpers/wsprSignal.js';

afterAll(() => {
  if (process.env.SDR_BUDGET_OUT && globalThis.__budgets) appendFileSync(process.env.SDR_BUDGET_OUT, `${JSON.stringify(globalThis.__budgets)}\n`);
});

const S_EX = '111000011010001011001010011111101111011010101011101111011010000100100110110010011010111100111101000101110001000011101010001001001010010011001010100110001101001111';
const D_EX = '100101010110010101101111101100100111000011001001010110100001001110000011001011101010100001101001010010000011110011101010110010111110110001111111101110011000110101';
const SYM_EX = '310202021220131202302323313200200232010122002012130231210003103220011032103032212030310003303012021020001023221132312031230021332220230102332222202330123100231202';
const str = a => Array.from(a).join('');
const DIAL = 14_095_600;

function run(audio, { settings = { freqHz: DIAL }, start = STREAM_START } = {}) {
  const d = createDecoder({ rateHz: RATE, settings });
  let at = start;
  for (const b of cut(audio)) {
    d.process(b, RATE, at);
    at += (b.length * 1000) / RATE;
  }
  return d;
}

describe('WSPR: the specification\'s worked example', () => {
  it('the test helper reproduces the specification\'s strings (an independent encoder)', () => {
    expect(packBytes('SQ5ABC', 'KO02', 37).map(b => b.toString(16).toUpperCase().padStart(2, '0')).join(' ')).toBe('C2 30 13 87 03 59 40 00 00 00 00');
    const S = codeBits(packBytes('SQ5ABC', 'KO02', 37));
    expect(S.join('')).toBe(S_EX);
    expect(interleave(S).join('')).toBe(D_EX);
    expect(wsprSymbols('SQ5ABC', 'KO02', 37).join('')).toBe(SYM_EX);
  });

  it('the source encoder gives the same code bits and symbols', () => {
    const info = packMessage('SQ5ABC', 'KO02', 37);
    expect(str(convEncode(info))).toBe(S_EX);
    expect(str(channelSymbols(info))).toBe(SYM_EX);
    expect(unpackMessage(info)).toEqual({ call: 'SQ5ABC', grid: 'KO02', dBm: 37 });
  });

  it('the interleave order and the sync vector', () => {
    expect(WSPR_SYNC).toHaveLength(162);
    expect(new Set(WSPR_ORDER).size).toBe(162);
    expect(WSPR_ORDER[0]).toBe(0);
    expect(WSPR_ORDER[81]).toBe(1);
    expect(Array.from(WSPR_ORDER.slice(0, 81)).every(j => j % 2 === 0)).toBe(true);
  });

  it('callsigns with a leading space and short ones round-trip', () => {
    for (const [c, g, p] of [['G4JNT', 'IO90', 30], ['K1A', 'FN42', 0], ['9A1AB', 'JN75', 23], ['DL9ZZZ', 'RR99', 60], ['W1AW', 'AA00', 7]]) {
      expect(unpackMessage(packMessage(c, g, p))).toEqual({ call: c, grid: g, dBm: p });
    }
  });

  it('rejects what type 1 cannot be (WS-4 powers, bad callsigns)', () => {
    expect(unpackMessage(packMessage('SQ5ABC', 'KO02', 35))).toBeNull();
    expect(packMessage('SQ5ABCD', 'KO02', 37)).toBeNull();
    expect(packMessage('ABC', 'KO02', 37)).toBeNull();
    const bits = new Uint8Array(50).fill(1);
    expect(unpackMessage(bits)).toBeNull();
  });
});

describe('WSPR: Fano', () => {
  const metricOf = (code, { flips = 0, seed = 3 } = {}) => {
    let s = seed;
    const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const m = new Float64Array(324);
    for (let p = 0; p < 162; p++) {
      let c = code[p];
      if (r() < flips) c ^= 1;
      const g = 2 * (c ? 1 : -1) * (0.5 + r());
      m[2 * p + 1] = 0.5 - Math.log2(1 + Math.exp(-g));
      m[2 * p] = 0.5 - Math.log2(1 + Math.exp(g));
    }
    return m;
  };
  it('decodes a clean and a noisy code word', () => {
    const info = packMessage('SQ5ABC', 'KO02', 37);
    const code = convEncode(info);
    expect(str(fanoDecode(metricOf(code)))).toBe(str(info));
    expect(str(fanoDecode(metricOf(code, { flips: 0.06 })))).toBe(str(info));
  });
  it('gives up on pure noise within its step cap', () => {
    const m = metricOf(new Uint8Array(162), { flips: 0.5 });
    const t = performance.now();
    const out = fanoDecode(m);
    expect(performance.now() - t).toBeLessThan(2_000);
    if (out) expect(unpackMessage(out) === null || out.length === 50).toBe(true);
  });
});

describe('WSPR: the slot adapter', () => {
  it('decodes two noise-free signals with frequency, Δt and drift', () => {
    const audio = wsprSlot([
      { call: 'SQ5ABC', grid: 'KO02', dBm: 37, audioHz: 1_450, dtS: 0.5 },
      { call: 'G4JNT', grid: 'IO90', dBm: 30, audioHz: 1_560, driftHz: 1.5 },
    ], { noise: false });
    const d = run(audio);
    const rows = d.snapshot().table.rows.map(r => r.cells);
    expect(rows.map(r => r.call).sort()).toEqual(['G4JNT', 'SQ5ABC']);
    const a = rows.find(r => r.call === 'SQ5ABC');
    expect(a.time).toBe(STREAM_START);
    expect(Math.abs(a.freq - (DIAL + 1_450))).toBeLessThanOrEqual(1);
    expect(Math.abs(a.dt - 0.5)).toBeLessThanOrEqual(0.2);
    expect(a.grid).toBe('KO02');
    expect(a.dBm).toBe(37);
    const b = rows.find(r => r.call === 'G4JNT');
    expect(Math.abs(b.drift - 1.5)).toBeLessThanOrEqual(0.5);
    const spots = d.snapshot().spots;
    expect(spots).toHaveLength(2);
    expect(spots[0]).toMatchObject({ mode: 'WSPR', atMs: STREAM_START });
    expect(Object.keys(spots[0]).sort()).toEqual(['atMs', 'call', 'dBm', 'driftHz', 'dtS', 'freqHz', 'grid', 'mode', 'snrDb'].sort());
  }, 60_000);

  it('a slot covered less than 90 % is not decoded; reset drops the slot', () => {
    const audio = wsprSlot([{ call: 'SQ5ABC', grid: 'KO02', dBm: 37, audioHz: 1_500 }], { noise: false });
    const late = run(audio.subarray(30 * RATE), { start: STREAM_START + 30_000 });
    expect(late.snapshot()).toBeNull();
    const d = createDecoder({ rateHz: RATE, settings: {} });
    let at = STREAM_START;
    for (const b of cut(audio.subarray(0, 100 * RATE))) {
      d.process(b, RATE, at);
      at += (b.length * 1000) / RATE;
    }
    d.reset();
    for (const b of cut(audio.subarray(100 * RATE))) {
      d.process(b, RATE, at);
      at += (b.length * 1000) / RATE;
    }
    expect(d.snapshot().table.rows).toHaveLength(0);
  }, 60_000);

  it('without a dial frequency: rows but no spots', () => {
    const d = run(wsprSlot([{ call: 'SQ5ABC', grid: 'KO02', dBm: 37, audioHz: 1_500 }], { noise: false }), { settings: {} });
    expect(d.snapshot().table.rows).toHaveLength(1);
    expect(d.snapshot().spots).toHaveLength(0);
  }, 60_000);
});

describe('WSPR budgets', () => {
  it('≥ 9 of 10 at −24 dB with ±1 Hz/min drift; −27 dB reported (tripwire)', () => {
    const at = snr => {
      let ok = 0;
      for (let k = 0; k < 10; k++) {
        const drift = ((k % 5) - 2) * 0.9; // −1.8 … +1.8 Hz over the transmission ≈ ±1 Hz/min
        const audio = wsprSlot([{ call: 'SQ5ABC', grid: 'KO02', dBm: 37, audioHz: 1_420 + 17 * k, snrDb: snr, dtS: (k % 3) * 0.4 - 0.4, driftHz: drift }], { seed: 100 + k + snr * 7 });
        const rows = run(audio).snapshot()?.table.rows ?? [];
        if (rows.some(r => r.cells.call === 'SQ5ABC' && r.cells.grid === 'KO02' && r.cells.dBm === 37)) ok += 1;
      }
      return ok;
    };
    const at24 = at(-24);
    const at27 = at(-27);
    (globalThis.__budgets ??= {}).B49wspr = { at24, at27 };
    console.log(`WSPR: ${at24}/10 at −24 dB, ${at27}/10 at −27 dB (tripwire)`);
    expect(at24).toBeGreaterThanOrEqual(9);
  }, 600_000);

  it('two slots of noise give no row', () => {
    const d = createDecoder({ rateHz: RATE, settings: { freqHz: DIAL } });
    let at = STREAM_START;
    for (let s = 0; s < 2; s++) {
      for (const b of cut(wsprSlot([], { seconds: 120, seed: 900 + s }))) {
        d.process(b, RATE, at);
        at += (b.length * 1000) / RATE;
      }
    }
    d.process(new Float32Array(48_000), RATE, at);
    expect(d.snapshot()?.table.rows ?? []).toHaveLength(0);
  }, 120_000);

  // A speed of this machine, not of the code alone: CI (CPU_BUDGETS=skip) leaves it out.
  it.skipIf(process.env.CPU_BUDGETS === 'skip')('one 120 s slot (front end + decode) ≤ 10 s, median of 5', () => {
    const audio = wsprSlot([
      { call: 'SQ5ABC', grid: 'KO02', dBm: 37, audioHz: 1_440, snrDb: -20 },
      { call: 'G4JNT', grid: 'IO90', dBm: 30, audioHz: 1_520, snrDb: -15 },
      { call: 'K1A', grid: 'FN42', dBm: 0, audioHz: 1_590, snrDb: -25 },
    ], { seed: 48 });
    const times = [];
    for (let k = 0; k < 5; k++) {
      const t = performance.now();
      run(audio);
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    (globalThis.__budgets ??= {}).B48wspr = times[2];
    console.log(`WSPR slot: ${(times[2] / 1000).toFixed(2)} s (median of 5)`);
    expect(times[2]).toBeLessThanOrEqual(10_000);
  }, 300_000);

  it('fuzz: random audio, odd blocks and a slot with clipped data never throw', () => {
    let s = 77;
    const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const d = createDecoder({ rateHz: RATE, settings: { freqHz: DIAL } });
    let at = STREAM_START;
    for (let k = 0; k < 400; k++) {
      const n = 1 + Math.floor(r() * 30_000);
      const b = new Float32Array(n);
      for (let j = 0; j < n; j++) b[j] = (r() - 0.5) * (k % 7 === 0 ? 1e6 : 2);
      expect(() => d.process(b, RATE, at)).not.toThrow();
      at += (n * 1000) / RATE + (k % 50 === 0 ? 7_000 : 0);
    }
    expect(() => d.snapshot()).not.toThrow();
  }, 60_000);
});

describe('the wspr entry', () => {
  it('is its specified entry', () => {
    const e = decoderById('wspr');
    expect(e).toMatchObject({ legalClass: 'L0', runsIn: 'worker', views: ['table'], exports: ['csv', 'adif'] });
    expect(e.needs).toMatchObject({ tap: 'audio', rateHz: 48_000, modes: ['usb'] });
  });
  it('slot timing helpers agree', () => {
    expect(STREAM_START % SLOT_MS).toBe(0);
  });
});
