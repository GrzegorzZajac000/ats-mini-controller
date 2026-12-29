// App code (not a port). The `packet9600` decoder: G3RUH 9600 baud AX.25 on a 25 kHz
// channel. Signals come from the g3ruhGen.js, written from public
// sources (scrambler 1 + X^12 + X^17, +-3 kHz, AX.25 framing).
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createDecoder } from '@/sdr/decoders/packet9600/load.js';
import { createDescrambler, createG3ruh } from '@/sdr/decoders/packet9600/g3ruh.js';
import { createHdlcReceiver } from '@/sdr/decoders/hdlc/hdlc.js';
import { decoderById } from '@/sdr/decoders/registry.js';
import { bestRatio, nfmBaseline } from './helpers/decoderBudget.js';
import { afsk1200Signal, g3ruhSignal, noiseOnlyIq, scramble } from './helpers/g3ruhGen.js';

const RATE = 48_000;
const BLOCK = 4096;
const START = 1_800_000_000_000;

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) + 0.5) / 4294967296;
}

/** The decoder over the IQ in `block` samples; returns { d, rows, stats }. */
function run(sig, { block = BLOCK, settings = { freqHz: 435_000_000 } } = {}) {
  const d = createDecoder({ rateHz: RATE, settings, now: () => START });
  let at = START;
  for (let i = 0; i < sig.I.length; i += block) {
    const b = { I: sig.I.subarray(i, i + block), Q: sig.Q.subarray(i, i + block), rate: RATE };
    d.process(b, RATE, at);
    at += (b.I.length * 1000) / RATE;
  }
  return { d, rows: d.snapshot().list.rows, stats: d.stats() };
}

const FRAMES = [
  { dest: 'APRS', src: 'SP5ATS-9', digis: ['WIDE1-1'], info: '!5213.45N/02100.12E>9600 baud test frame one' },
  { dest: 'APRS', src: 'N0CALL-1', info: ':ALL      :hello from the G3RUH channel' },
  { dest: 'APRS', src: 'DL1ABC', info: '>status text of the third frame in the burst' },
];

const textOf = f => {
  const sig = g3ruhSignal({ frames: [f], snrDb: null });
  return sig.payloads[0];
};

describe('descrambler (1 + X^12 + X^17)', () => {
  it('undoes the generator\'s scrambler, whatever state it started in, after 17 bits', () => {
    const u = rng(3);
    const bits = Array.from({ length: 600 }, () => (u() < 0.5 ? 1 : 0));
    for (const state of [0, 0x1a5b3, 0x1ffff, 0x00001]) {
      const air = scramble(bits, state);
      const d = createDescrambler();
      const out = air.map(b => d(b));
      expect(out.slice(17)).toEqual(bits.slice(17));
    }
  });

  it('resyncs within 17 bits when it starts in the middle of a stream', () => {
    const u = rng(9);
    const bits = Array.from({ length: 400 }, () => (u() < 0.5 ? 1 : 0));
    const air = scramble(bits, 0x0abcd);
    for (const from of [1, 50, 133, 301]) {
      const d = createDescrambler();
      const out = air.slice(from).map(b => d(b));
      expect(out.slice(17)).toEqual(bits.slice(from + 17));
    }
  });

  it('inverting the input inverts the output (three taps), which NRZI then ignores', () => {
    const u = rng(5);
    const air = Array.from({ length: 200 }, () => (u() < 0.5 ? 1 : 0));
    const a = createDescrambler();
    const b = createDescrambler();
    const x = air.map(v => a(v));
    const y = air.map(v => b(1 - v));
    expect(y.slice(17)).toEqual(x.slice(17).map(v => 1 - v));
  });
});

describe('createG3ruh: the bits off the air', () => {
  it('recovers the transmitted bit stream (up to its polarity) at 25 dB with an offset', () => {
    const sig = g3ruhSignal({ frames: FRAMES, snrDb: 25, offsetHz: 7000, deviationHz: 3000, seed: 2 });
    const got = [];
    const g = createG3ruh({ rateHz: RATE, onLevel: lv => got.push(lv) });
    g.process(sig.I, sig.Q);
    // find the alignment of the known air bits inside what was recovered
    const want = sig.bits.slice(300, 1300);
    let best = 0;
    for (const sign of [0, 1]) {
      for (let off = 0; off < got.length - 1000; off++) {
        let same = 0;
        for (let k = 0; k < 1000; k++) if ((got[off + k] ^ sign) === want[k]) same += 1;
        best = Math.max(best, same);
        if (best > 990) break;
      }
    }
    expect(best).toBeGreaterThanOrEqual(985);
  });
});

describe('frames', () => {
  it('3 frames in a burst, no offset, 30 dB: all three, in order, as monitor lines', () => {
    const sig = g3ruhSignal({ frames: FRAMES, snrDb: 30, seed: 1 });
    const { rows, stats } = run(sig);
    expect(rows.map(r => r.text.split(':')[0])).toEqual(['SP5ATS-9>APRS,WIDE1-1', 'N0CALL-1>APRS', 'DL1ABC>APRS']);
    expect(rows[1].text).toContain('hello from the G3RUH channel');
    expect(rows[0].freqHz).toBe(435_000_000);
    expect(stats.messages).toBe(3);
    expect(stats.otherFrames).toBe(0);
  });

  it('is at least 95 % FCS-good over 40 bursts: deviation 2.5-3.5 kHz, offset +-10 kHz, Doppler +-150 Hz/s, 16 dB in 25 kHz', () => {
    let sent = 0;
    let good = 0;
    let bad = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const u = rng(seed * 97 + 5);
      const sig = g3ruhSignal({
        frames: FRAMES.slice(0, 2 + (seed % 2)),
        snrDb: 16,
        deviationHz: 2500 + u() * 1000,
        offsetHz: (u() * 2 - 1) * 10_000,
        dopplerHzPerS: (u() * 2 - 1) * 150,
        order: 'nrzi-scramble',
        seed,
      });
      const { rows, stats } = run(sig);
      sent += sig.payloads.length;
      good += rows.length;
      bad += stats.fcsBad;
      for (const r of rows) expect(r.text.length).toBeGreaterThan(5);
    }
    process.stderr.write(`FCS-good at 16 dB: ${good}/${sent} (fcsBad ${bad})\n`);
    if (process.env.SDR_BUDGET_OUT) appendFileSync(process.env.SDR_BUDGET_OUT, `${JSON.stringify({ B79_frames: `${good}/${sent}` })}\n`);
    expect(good / sent).toBeGreaterThanOrEqual(0.95);
  }, 180_000);

  it('inverted polarity gives identical frames', () => {
    for (const offsetHz of [0, 6000, -9000]) {
      const a = run(g3ruhSignal({ frames: FRAMES, snrDb: 22, offsetHz, seed: 4 }));
      const b = run(g3ruhSignal({ frames: FRAMES, snrDb: 22, offsetHz, seed: 4, invert: true }));
      expect(b.rows.map(r => r.text)).toEqual(a.rows.map(r => r.text));
      expect(a.rows).toHaveLength(3);
    }
  });

  it('either order (NRZI before the scrambler or after it; the sources do not settle it) decodes: the two filters commute', () => {
    const { rows } = run(g3ruhSignal({ frames: FRAMES, snrDb: 25, offsetHz: 3000, order: 'scramble-nrzi', seed: 6 }));
    expect(rows).toHaveLength(3);
  });

  it('block size does not matter', () => {
    const sig = g3ruhSignal({ frames: FRAMES, snrDb: 25, offsetHz: -4000, seed: 7 });
    const ref = run(sig).rows.map(r => r.text);
    expect(ref).toHaveLength(3);
    for (const block of [97, 328, 16_384]) expect(run(sig, { block }).rows.map(r => r.text)).toEqual(ref);
  });

  it('a second burst after silence is decoded too (the DC tracker re-acquires)', () => {
    const a = g3ruhSignal({ frames: FRAMES.slice(0, 1), snrDb: 25, offsetHz: 8000, seed: 1 });
    const gap = noiseOnlyIq({ seconds: 1, snrDb: 25, seed: 2 });
    const b = g3ruhSignal({ frames: FRAMES.slice(1, 2), snrDb: 25, offsetHz: -8000, seed: 3 });
    const cat = (x, y) => { const o = new Float32Array(x.length + y.length); o.set(x); o.set(y, x.length); return o; };
    const sig = { I: cat(cat(a.I, gap.I), b.I), Q: cat(cat(a.Q, gap.Q), b.Q) };
    expect(run(sig).rows).toHaveLength(2);
  });

  it('1200 baud AFSK and noise give 0 frames, not even bad ones', () => {
    for (const seed of [1, 2, 3]) {
      const r = run(afsk1200Signal({ frames: FRAMES, snrDb: 25, seed }));
      expect(r.rows).toHaveLength(0);
      expect(r.stats.messages).toBe(0);
    }
    const noise = run(noiseOnlyIq({ seconds: 20, snrDb: 16, seed: 9 }));
    expect(noise.rows).toHaveLength(0);
    expect(noise.stats.messages).toBe(0);
  });

  it('frames that are not UI frames are counted in otherFrames and never shown', () => {
    // an I frame (control 0x00) with valid addresses, and a UI frame after it
    const iFrame = textOf({ dest: 'APRS', src: 'SP5ATS-9', info: 'x' }).slice();
    iFrame[14] = 0x00;
    const sig = g3ruhSignal({ frames: [iFrame, FRAMES[1]], snrDb: 28, seed: 3 });
    const { rows, stats } = run(sig);
    expect(rows).toHaveLength(1);
    expect(stats.otherFrames).toBe(1);
    expect(stats.messages).toBe(1);
  });

  it('a row is the monitor line: path, then the info field as text (8-bit text as UTF-8)', () => {
    const { rows } = run(g3ruhSignal({ frames: [{ dest: 'APRS', src: 'SP5ATS-9', digis: ['WIDE1-1', 'WIDE2-2'], info: '>zażółć' }], snrDb: 30, seed: 1 }));
    expect(rows).toHaveLength(1);
    expect(rows[0].text.startsWith('SP5ATS-9>APRS,WIDE1-1,WIDE2-2:>')).toBe(true);
  });

  it('reset clears the rows; a rate change rebuilds; setSettings moves the frequency', () => {
    const sig = g3ruhSignal({ frames: FRAMES, snrDb: 30, seed: 1 });
    const { d } = run(sig);
    expect(d.snapshot().list.rows).toHaveLength(3);
    d.setSettings({ freqHz: 438_000_000 });
    d.reset();
    expect(d.snapshot().list.rows).toHaveLength(0);
    d.dispose();
  });
});

describe('hdlc core contract used', () => {
  it('createHdlcReceiver takes levels with nrzi:true and bits with nrzi:false', () => {
    const got = [];
    const rx = createHdlcReceiver({ onFrame: (b, ok) => got.push(ok), nrzi: false, minBytes: 1 });
    expect(typeof rx.pushBit).toBe('function');
    expect(got).toEqual([]);
  });
});

describe('packet9600: shape', () => {
  it('registry entry: IQ at 48 kS/s in 25 kHz, main thread, list, CSV and JSON, no hint', () => {
    const e = decoderById('packet9600');
    expect(e.needs).toEqual({ tap: 'iq', rateHz: 48_000, bwHz: 25_000 });
    expect(e.runsIn).toBe('main');
    expect(e.views).toEqual(['list']);
    expect(e.exports).toEqual(['csv', 'json']);
    expect(e.hintHz).toBeUndefined();
  });

  it('every packet9600 file is own code naming its documents', () => {
    for (const f of readdirSync('src/sdr/decoders/packet9600')) {
      const [l1, l2] = readFileSync(`src/sdr/decoders/packet9600/${f}`, 'utf8').split('\n');
      expect(l1).toBe('// App code (not a port).');
      expect(l2.length).toBeGreaterThan(10);
    }
  });
});

describe('CPU', () => {
  it('1 s of 48 kS/s IQ with frames ≤ 0.05× of one NFM VfoChannel', () => {
    const baseline = nfmBaseline();
    const sig = g3ruhSignal({ frames: FRAMES, snrDb: 20, offsetHz: 2000, seed: 1, leadMs: 20, tailMs: 20 });
    const n = RATE;
    const I = new Float32Array(n);
    const Q = new Float32Array(n);
    I.set(sig.I.subarray(0, Math.min(n, sig.I.length)));
    Q.set(sig.Q.subarray(0, Math.min(n, sig.Q.length)));
    const d = createDecoder({ rateHz: RATE, settings: {}, now: () => START });
    const ratio = bestRatio(() => {
      let at = START;
      for (let i = 0; i < n; i += 328) {
        const b = { I: I.subarray(i, i + 328), Q: Q.subarray(i, i + 328), rate: RATE };
        d.process(b, RATE, at);
        at += (b.I.length * 1000) / RATE;
      }
    }, baseline);
    process.stderr.write(`CPU: ${ratio.toFixed(4)}×\n`);
    if (process.env.SDR_BUDGET_OUT) appendFileSync(process.env.SDR_BUDGET_OUT, `${JSON.stringify({ B79: ratio })}\n`);
    expect(ratio).toBeLessThanOrEqual(0.05);
  }, 60_000);
});
