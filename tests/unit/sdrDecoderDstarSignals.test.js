// Clean-room implementation of D-STAR signalling decoding, written
// from a specification built on JARL D-STAR System
// and textbooks. No GPL/LGPL decoder source was consulted.
// The D-STAR receiver on synthetic
// GMSK at 24 kS/s (starting values, tuned
// against this generator only): a full packet through process() decodes to
// the same rows as the bit path, survives a carrier offset and noise,
// acquires mid-transmission, and stays silent on silence. The signals are
// built HERE from the clean-room specification (the CPFSK phase path at 24 kS/s, standing in
// for the GMSK waveform). Callsigns in examples are made up.
import { describe, expect, it } from 'vitest';
import { createDecoder } from '@/sdr/decoders/dstar/decoder.js';
import { demodulate } from '@/sdr/decoders/dstar/phy.js';
import * as g from './helpers/dstarGen.js';

const RATE = 24_000;

const feedIq = (dec, iq, atMs = 0, step = 6000) => {
  for (let at = 0; at < iq.I.length; at += step) {
    dec.process(
      { I: iq.I.subarray(at, at + step), Q: iq.Q.subarray(at, at + step) },
      RATE,
      atMs + (at / RATE) * 1000,
    );
  }
};
const kinds = snap => snap.list.rows.map(r => r.kind);

describe('D-STAR receiver on GMSK', () => {
  it('decodes a full packet off the air to the same rows as the bit path', () => {
    const header = g.buildHeader({ own1: 'SQ1ABC', companion: 'CQCQCQ' });
    const pkt = g.shortPacket(header, [0x01, 0x02, 0x03]);
    const iq = g.dstarIq(pkt);
    const air = createDecoder({});
    feedIq(air, iq);
    expect(kinds(air.snapshot())).toEqual(['call']);
    expect(air.snapshot().list.rows[0]).toMatchObject({ from: 'SQ1ABC', to: 'CQCQCQ', slowLast: '01 02 03' });

    const bits = createDecoder({});
    bits.writeBits(pkt, 0);
    expect(JSON.stringify(air.snapshot().list.rows.map(({ atMs, key, ...rest }) => rest)))
      .toBe(JSON.stringify(bits.snapshot().list.rows.map(({ atMs, key, ...rest }) => rest)));
  });

  it('the demodulator recovers the bit stream exactly on a clean signal', () => {
    const pkt = g.shortPacket(g.buildHeader({}));
    const iq = g.dstarIq(pkt);
    const { bits } = demodulate(iq.I, iq.Q, { rateHz: RATE });
    expect(bits.slice(0, pkt.length)).toEqual(pkt);
  });

  it('survives a carrier offset and noise', () => {
    const pkt = g.shortPacket(g.buildHeader({ own1: 'SQ1ABC' }), [0x01, 0x02, 0x03]);
    const iq = g.dstarIq(pkt, { offsetHz: 60, noiseStd: 0.05, seed: 21 });
    const dec = createDecoder({});
    feedIq(dec, iq);
    expect(kinds(dec.snapshot())).toEqual(['call']);
    expect(dec.snapshot().list.rows[0]).toMatchObject({ from: 'SQ1ABC', slowLast: '01 02 03' });
  });

  it('acquires mid-transmission, after noise', () => {
    const rand = g.rng(99);
    const noise = Array.from({ length: 2400 }, () => (rand() > 0.5 ? 1 : 0));
    const pkt = g.shortPacket(g.buildHeader({ own1: 'SQ1MID' }));
    const iq = g.dstarIq([...noise, ...pkt]);
    const dec = createDecoder({});
    feedIq(dec, iq);
    expect(kinds(dec.snapshot())).toEqual(['call']);
    expect(dec.snapshot().list.rows[0].from).toBe('SQ1MID');
  });

  it('silence decodes to nothing', () => {
    const dec = createDecoder({});
    const block = { I: new Float32Array(4800), Q: new Float32Array(4800) };
    dec.process(block, RATE, 0);
    expect(dec.snapshot().list.rows).toEqual([]);
    expect(dec.stats().messages).toBe(0);
    dec.dispose();
  });
});

// Times, the timeout, the
// lock on noise, bounded memory and rate guards.
describe('D-STAR stream time and lifetime', () => {
  const idleBits = n => Array.from({ length: n }, (_, i) => ((i * 7919) % 13) & 1);
  const T0 = 1_700_000_000_000;
  const feedTimed = (dec, iq, step = 2400) => {
    for (let at = 0; at < iq.I.length; at += step) {
      dec.process({ I: iq.I.subarray(at, at + step), Q: iq.Q.subarray(at, at + step) }, RATE, T0 + (at / RATE) * 1000);
    }
  };

  it('stamps a header at its stream time once (not twice) and the 1 s timeout closes an unterminated call', () => {
    const header = g.buildHeader({});
    const pkt = g.voicePacket(header, [{ sync: true }, { data: [1, 2, 3] }, { data: [4, 5, 6] }]);
    const unterminated = pkt.slice(0, pkt.length - g.TERMINATOR.length);
    const leadS = 20;
    const iq = g.dstarIq([...idleBits(4800 * leadS), ...unterminated, ...idleBits(4800 * 5)], { rateHz: RATE });
    const dec = createDecoder({ rateHz: RATE });
    feedTimed(dec, iq);
    const rows = dec.snapshot().list.rows.filter(r => r.kind === 'call');
    expect(rows).toHaveLength(1);
    // The header starts after the lead-in plus the 64-bit bit sync.
    const dtS = (rows[0].atMs - T0) / 1000;
    expect(Math.abs(dtS - (leadS + 64 / 4800))).toBeLessThan(0.05);
    expect(rows[0].ended).toBe(true);
    expect(dec.stats().timeouts).toBe(1);
  });
});

// A block-rate change starts a new demodulator; bits it emits are
// never joined with bits still buffered from the old rate.
describe('D-STAR block-rate change', () => {
  const feedAt = (dec, iq, rate, atMs) => {
    for (let at = 0; at < iq.I.length; at += 4800) {
      dec.process({ I: iq.I.subarray(at, at + 4800), Q: iq.Q.subarray(at, at + 4800) }, rate, atMs + (at / rate) * 1000);
    }
  };
  const pkt = g.shortPacket(g.buildHeader({ own1: 'SQ1ABC' }), [0x01, 0x02, 0x03]);

  it('positive control: the whole packet at the second rate opens the call', () => {
    const dec = createDecoder({});
    feedAt(dec, g.dstarIq(pkt, { rateHz: 48_000 }), 48_000, 0);
    expect(kinds(dec.snapshot())).toEqual(['call']);
  });

  it('a header split across a rate change never opens a call', () => {
    for (const k of [200, 400, 600]) {
      const dec = createDecoder({});
      feedAt(dec, g.dstarIq(pkt.slice(0, k)), RATE, 0);
      feedAt(dec, g.dstarIq(pkt.slice(k), { rateHz: 48_000 }), 48_000, k / 4.8);
      expect(dec.snapshot().list.rows).toEqual([]);
    }
  });

  it('a call open across a rate change still ends on its timeout', () => {
    const dec = createDecoder({});
    const open = pkt.slice(0, 64 + 15 + 660 + 96);
    feedAt(dec, g.dstarIq(open), RATE, 0);
    expect(dec.snapshot().list.rows[0]?.ended).toBe(false);
    const quiet = { I: new Float32Array(48_000 * 2), Q: new Float32Array(48_000 * 2) };
    feedAt(dec, quiet, 48_000, 1000);
    expect(dec.snapshot().list.rows[0].ended).toBe(true);
  });
});
