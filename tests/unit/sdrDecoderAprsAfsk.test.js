// App code (not a port).
// Follows: Bell 202 AFSK at 1200 baud, TAPR AX.25 v2.2 framing.
// The AFSK demodulator and DPLL with the HDLC core: ≥ 95 % of frames at
// 12 dB C/N in 12.5 kHz, ±1 % baud, the de-emphasis tilt, and the CPU budget (the
// whole decoder on the `fm` tap at 1 packet/s ≤ 0.05× of one NFM VfoChannel).
import { describe, expect, it } from 'vitest';
import { createAfskDemod } from '@/sdr/decoders/aprs/afsk.js';
import { createHdlcReceiver } from '@/sdr/decoders/hdlc/hdlc.js';
import { createDecoder } from '@/sdr/decoders/aprs/decoder.js';
import { bestRatio, nfmBaseline } from './helpers/decoderBudget.js';
import { ax25UiBytes, fmTap, inBlocks, toHex } from './helpers/aprsTestSignal.js';

const RATE = 48_000;

function framesFor(count) {
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push(ax25UiBytes({
      src: `SP${i % 10}ATS-9`,
      dst: 'APRS',
      path: ['WIDE1-1', 'WIDE2-2'],
      info: `!5213.${String(10 + i).padStart(2, '0')}N/02100.${String(i % 100).padStart(2, '0')}E>Test frame ${i}`,
    }));
  }
  return out;
}

function decodeAll(signal) {
  const got = [];
  let bad = 0;
  const rx = createHdlcReceiver({ minBytes: 16, maxBytes: 330, onFrame: (bytes, ok) => (ok ? got.push(toHex([...bytes])) : (bad += 1)) });
  const demod = createAfskDemod({ rateHz: RATE, onLevel: lv => rx.pushBit(lv) });
  for (const block of inBlocks(signal)) demod.process(block);
  return { got, bad };
}

// How many of the sent frames (without their FCS) came out, each once at most.
function score(sent, got) {
  const want = sent.map(b => toHex(b.slice(0, -2)));
  const left = [...got];
  let ok = 0;
  for (const w of want) {
    const at = left.indexOf(w);
    if (at >= 0) { ok += 1; left.splice(at, 1); }
  }
  return { ok, extra: left.length };
}

describe('AFSK demodulator + HDLC', () => {
  it('decodes clean frames exactly, nothing extra', () => {
    const sent = framesFor(5);
    const { got } = decodeAll(fmTap({ frames: sent.map(toHex), seconds: 5.2 }));
    expect(score(sent, got)).toEqual({ ok: 5, extra: 0 });
  });

  it('at least 95 % of frames at 12 dB C/N in 12.5 kHz', () => {
    const sent = framesFor(40);
    const { got } = decodeAll(fmTap({ frames: sent.map(toHex), seconds: 40.2, cnDb: 12, seed: 7 }));
    const { ok, extra } = score(sent, got);
    process.stderr.write(`APRS 12 dB: ${ok}/40\n`);
    expect(ok).toBeGreaterThanOrEqual(38);
    expect(extra).toBe(0);
  }, 60_000);

  it.each([1188, 1212])('tolerates a ±1 %% baud rate (%i Bd) at 12 dB', baud => {
    const sent = framesFor(20);
    const { got } = decodeAll(fmTap({ frames: sent.map(toHex), seconds: 20.2, cnDb: 12, seed: 31, baud }));
    expect(score(sent, got).ok).toBeGreaterThanOrEqual(19);
  }, 60_000);

  it('decodes de-emphasised audio (the 1200/2200 Hz tilt) at 20 dB', () => {
    const sent = framesFor(10);
    const { got } = decodeAll(fmTap({ frames: sent.map(toHex), seconds: 10.2, cnDb: 20, seed: 3, deemphasis: true }));
    expect(score(sent, got).ok).toBeGreaterThanOrEqual(10);
  }, 60_000);

  it('the decoder counts a frame with a bad FCS and never shows it (positive control: the good one is shown)', () => {
    const [good, bad] = framesFor(2);
    const broken = [...bad];
    broken[broken.length - 1] ^= 0x01; // the FCS only: the AX.25 frame itself stays well formed
    const d = createDecoder({ rateHz: RATE, now: () => 0 });
    for (const block of inBlocks(fmTap({ frames: [toHex(good), toHex(broken)], seconds: 2.2 }))) d.process(block, RATE, 0);
    expect(d.stats()).toMatchObject({ messages: 1, fcsBad: 1 });
    const rows = d.snapshot().list.rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].text).toContain('Test frame 0');
  });

  it('does not depend on the signal level', () => {
    const sent = framesFor(3);
    const signal = fmTap({ frames: sent.map(toHex), seconds: 3.2 });
    for (const g of [1e-3, 40]) {
      const scaled = signal.map(v => v * g);
      expect(score(sent, decodeAll(scaled).got).ok).toBe(3);
    }
  });
});

describe('the APRS decoder on the fm tap at 1 packet/s', () => {
  it('costs at most 0.05× of one NFM VfoChannel', () => {
    const signal = fmTap({ frames: framesFor(1).map(toHex), seconds: 1, cnDb: 20, seed: 5 });
    const blocks = inBlocks(signal, 1024);
    const d = createDecoder({ rateHz: RATE, settings: { freqHz: 144_800_000, receiverGrid: 'KO02md' }, now: () => 1_700_000_000_000 });
    const run = () => {
      for (const b of blocks) d.process(b, RATE, 1_700_000_000_000);
      d.snapshot();
    };
    const ratio = bestRatio(run, nfmBaseline());
    process.stderr.write(`APRS CPU: ${ratio.toFixed(4)}×\n`);
    expect(ratio).toBeLessThanOrEqual(0.05);
  }, 60_000);
});
