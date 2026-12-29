// App code (not a port).
// SAME/EAS headers (47 CFR § 11.31), aviation SELCAL (ICAO Annex 10) and
// two-tone paging on synthetic audio.
import { describe, expect, it } from 'vitest';
import { createDecoder as createSame } from '@/sdr/decoders/same/load.js';
import { parseHeader, voteBursts } from '@/sdr/decoders/same/header.js';
import { createDecoder as createSelcal } from '@/sdr/decoders/aviationSelcal/load.js';
import { SELCAL_TONES } from '@/sdr/decoders/aviationSelcal/tables.js';
import { createDecoder as createTwoTone } from '@/sdr/decoders/twoTone/load.js';
import { talkOffSegments } from './helpers/talkOffCorpus.js';

const RATE = 48_000;
const START = 1_800_000_000_000;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a * 1664525 + 1013904223) >>> 0;
    return a / 4294967296;
  };
}

function feed(decoder, samples, block = 480) {
  let at = START;
  for (let i = 0; i < samples.length; i += block) {
    decoder.process(samples.subarray(i, i + block), RATE, at);
    at += (block * 1000) / RATE;
  }
  return decoder.snapshot().list.rows;
}

function concat(parts) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const silence = seconds => new Float32Array(Math.round(seconds * RATE));

function addNoise(samples, level, seed) {
  const random = rng(seed);
  return samples.map(v => v + level * (random() - 0.5));
}

// --- SAME -----------------------------------------------------------------
function afskBurst(text, { preamble = 16 } = {}) {
  const bytes = [...new Array(preamble).fill(0xab), ...text.split('').map(c => c.charCodeAt(0))];
  const bits = bytes.flatMap(b => Array.from({ length: 8 }, (_, i) => (b >> i) & 1));
  const samplesPerBit = RATE * 0.00192;
  const out = new Float32Array(Math.ceil(bits.length * samplesPerBit));
  let phase = 0;
  for (let n = 0; n < out.length; n++) {
    const bit = bits[Math.min(bits.length - 1, Math.floor(n / samplesPerBit))];
    phase += (2 * Math.PI * (bit ? 2083.3 : 1562.5)) / RATE;
    out[n] = 0.5 * Math.sin(phase);
  }
  return out;
}

const HEADER = 'ZCZC-WXR-TOR-029095-029097+0030-3121805-KEAX/NWS-';

describe('SAME headers', () => {
  it('parses the fields of § 11.31(c)', () => {
    const h = parseHeader(HEADER);
    expect(h).toMatchObject({ originator: 'WXR', event: 'TOR', eventName: 'Tornado Warning', validMinutes: 30, day: 312, hour: 18, minute: 5, sender: 'KEAX/NWS' });
    expect(h.locations).toEqual(['029095', '029097']);
    expect(h.areas).toEqual(['MO 095', 'MO 097']);
  });

  it('refuses a header outside the format', () => {
    expect(parseHeader('ZCZC-WXR-TOR-029095+0030-9992505-KEAX/NWS-')).toBeNull();
    expect(parseHeader('hello')).toBeNull();
  });

  it('votes character by character', () => {
    expect(voteBursts(['ABXD', 'ABCD', 'ABCX'])).toBe('ABCD');
  });

  it('decodes three bursts into one row, through noise and a damaged copy', () => {
    const damaged = HEADER.replace('TOR', 'TQR');
    const audio = concat([silence(0.3), afskBurst(HEADER), silence(1), afskBurst(damaged), silence(1), afskBurst(HEADER), silence(4)]);
    const rows = feed(createSame({ rateHz: RATE, settings: { freqHz: 162_550_000 }, now: () => 0 }), addNoise(audio, 0.15, 3));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'alert', event: 'TOR', locations: '029095 029097', copies: 3 });
    expect(rows[0].header).toBe(HEADER);
  });

  it('one burst is enough when the others were lost', () => {
    const rows = feed(createSame({ rateHz: RATE, now: () => 0 }), concat([silence(0.2), afskBurst(HEADER), silence(4)]));
    expect(rows).toHaveLength(1);
    expect(rows[0].copies).toBe(1);
  });

  it('the end-of-message code is its own row', () => {
    const audio = concat([silence(0.2), afskBurst('NNNN'), silence(1), afskBurst('NNNN'), silence(1), afskBurst('NNNN'), silence(4)]);
    expect(feed(createSame({ rateHz: RATE, now: () => 0 }), audio).map(r => r.kind)).toEqual(['eom']);
  });

  it('noise alone gives no row', () => {
    expect(feed(createSame({ rateHz: RATE, now: () => 0 }), addNoise(silence(8), 0.8, 7))).toEqual([]);
  });
});

// --- SELCAL ----------------------------------------------------------------
const toneHz = letter => SELCAL_TONES.find(t => t.letter === letter).hz;

function pulse(letters, seconds, offsetHz = 0) {
  const n = Math.round(seconds * RATE);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = 0.25 * (Math.sin((2 * Math.PI * (toneHz(letters[0]) + offsetHz) * i) / RATE) + Math.sin((2 * Math.PI * (toneHz(letters[1]) + offsetHz) * i) / RATE));
  }
  return out;
}

const selcalAudio = (a, b, opts = {}) => concat([silence(0.3), pulse(a, opts.durA ?? 1, opts.offset ?? 0), silence(opts.gap ?? 0.2), pulse(b, opts.durB ?? 1, opts.offset ?? 0), silence(1)]);

describe('SELCAL', () => {
  it('reads a code', () => {
    const rows = feed(createSelcal({ rateHz: RATE, now: () => 0 }), selcalAudio('AB', 'CD'));
    expect(rows.map(r => r.code)).toEqual(['AB-CD']);
    expect(rows[0].extended).toBe(false);
  });

  it('reads the Amendment 91 tones and orders letters before digits', () => {
    const rows = feed(createSelcal({ rateHz: RATE, now: () => 0 }), selcalAudio('3D', 'T5'));
    expect(rows.map(r => r.code)).toEqual(['D3-T5']);
    expect(rows[0].extended).toBe(true);
  });

  it.each([-20, -8, 12, 20])('tolerates %i Hz of dial error', offset => {
    const rows = feed(createSelcal({ rateHz: RATE, now: () => 0 }), selcalAudio('FM', 'HS', { offset }));
    expect(rows.map(r => r.code)).toEqual(['FM-HS']);
    expect(rows[0].offsetHz).toBeGreaterThanOrEqual(offset - 3);
    expect(rows[0].offsetHz).toBeLessThanOrEqual(offset + 3);
  });

  it.each([[0.8, 0.1], [1.2, 0.3]])('the tolerance of Annex 10: pulses of %f s, interval %f s', (dur, gap) => {
    const rows = feed(createSelcal({ rateHz: RATE, now: () => 0 }), selcalAudio('EJ', 'KR', { durA: dur, durB: dur, gap }));
    expect(rows.map(r => r.code)).toEqual(['EJ-KR']);
  });

  it('refuses a repeated letter, a too-short pulse and noise', () => {
    const d = () => createSelcal({ rateHz: RATE, now: () => 0 });
    expect(feed(d(), selcalAudio('AB', 'AC'))).toEqual([]);
    expect(feed(d(), selcalAudio('AB', 'CD', { durA: 0.3, durB: 0.3 }))).toEqual([]);
    expect(feed(d(), addNoise(silence(5), 0.5, 11))).toEqual([]);
  });
});

// --- two-tone ---------------------------------------------------------------
function tone(hz, seconds, amp = 0.5) {
  const n = Math.round(seconds * RATE);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / RATE);
  return out;
}

describe('two-tone paging', () => {
  it('measures both tones and their lengths', () => {
    const rows = feed(createTwoTone({ rateHz: RATE, now: () => 0 }), concat([silence(0.3), tone(349, 1), tone(600.9, 3), silence(0.5)]));
    expect(rows).toHaveLength(1);
    expect(rows[0].toneAHz).toBeCloseTo(349, 0);
    expect(rows[0].toneBHz).toBeCloseTo(600.9, 0);
    expect(rows[0].toneAMs).toBeGreaterThan(800);
    expect(rows[0].toneBMs).toBeGreaterThan(2700);
  });

  it('a single long tone or two far-apart tones are not a page', () => {
    const d = () => createTwoTone({ rateHz: RATE, now: () => 0 });
    expect(feed(d(), concat([silence(0.2), tone(1000, 4), silence(0.5)]))).toEqual([]);
    expect(feed(d(), concat([silence(0.2), tone(500, 1), silence(1), tone(900, 2), silence(0.5)]))).toEqual([]);
  });
});

describe('no false calls from ordinary audio', () => {
  const kinds = ['speech', 'music', 'cw', 'steady', 'dtmf', 'noise'];
  const corpus = () => concat(talkOffSegments({ seconds: 300, rateHz: RATE, seed: 5, kinds }).map(seg => seg.samples ?? seg));

  it.each([['SELCAL', createSelcal], ['two-tone', createTwoTone], ['SAME', createSame]])('%s stays silent on the talk-off corpus', (_, create) => {
    expect(feed(create({ rateHz: RATE, now: () => 0 }), corpus())).toEqual([]);
    // Five minutes of audio through a decoder: 6–8 s on a loaded machine,
    // past Vitest's 5 s default, with no call heard.
  }, 60_000);
});
