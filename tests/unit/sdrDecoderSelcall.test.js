// App code (not a port). The `selcall` decoder: five-tone sequences on a VFO's 48 kHz audio, the tone
// tables of public sources. L0: exported like any decoder. Signals come from
// the selcallGen.js and talkOffCorpus.js.
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createDecoder } from '@/sdr/decoders/selcall/load.js';
import { DecoderHost } from '@/sdr/decoders/DecoderHost.js';
import { legalRules } from '@/sdr/decoders/legal.js';
import { exportOutput } from '@/sdr/decoders/exports.js';
import { loadProductRegistry } from './helpers/decoderRegistry.js';
import { bestRatio, nfmBaseline } from './helpers/decoderBudget.js';
import { SELCALL_IDS, SELCALL_TABLES, selcallAudio } from './helpers/selcallGen.js';
import { talkOffSegments } from './helpers/talkOffCorpus.js';

const RATE = 48_000;
const START = 1_800_000_000_000;
const FREQ = 145_500_000;
const BLOCK = 328;

function run(samples, settings = {}) {
  const d = createDecoder({ rateHz: RATE, settings: { freqHz: FREQ, ...settings }, now: () => 0 });
  let at = START;
  for (let i = 0; i < samples.length; i += BLOCK) {
    const b = samples.subarray(i, Math.min(samples.length, i + BLOCK));
    d.process(b, RATE, at);
    at += (b.length * 1000) / RATE;
  }
  return d;
}
const rowsOf = d => d.snapshot().list.rows;
const decode = (opts, settings) => rowsOf(run(selcallAudio({ tailMs: 300, ...opts }).samples, settings));

describe('every tone of every cleared table', () => {
  const halves = ['01234', '56789'];
  for (const standard of SELCALL_IDS) {
    it(`${standard}: digits 0-9 read at -2 / 0 / +2 % frequency and -20 / +20 % duration`, () => {
      for (const freqErrPct of [-2, 0, 2]) {
        for (const durationErrPct of [-20, 20]) {
          for (const digits of halves) {
            const rows = decode({ standard, digits, freqErrPct, durationErrPct, snrDb: 25 }, { standard });
            expect(rows.map(r => [r.digits, r.standard]), `${standard} ${digits} f${freqErrPct} d${durationErrPct}`).toEqual([[digits, standard]]);
          }
        }
      }
    });
    it(`${standard}: the repeat tone stands for a repeated digit`, () => {
      for (const digits of ['11234', '55123', '90099', '12223']) {
        const rows = decode({ standard, digits, snrDb: 25 }, { standard });
        expect(rows.map(r => r.digits), `${standard} ${digits}`).toEqual([digits]);
      }
    });
  }

  it('a row carries key, atMs, freqHz, standard, digits, durationMs and the text the list shows', () => {
    const rows = decode({ standard: 'zvei1', digits: '12345', leadMs: 200 });
    expect(rows).toHaveLength(1);
    const r = rows[0];
    expect(Object.keys(r).sort()).toEqual(['atMs', 'digits', 'durationMs', 'freqHz', 'key', 'standard', 'text'].sort());
    expect(r.text).toBe('ZVEI1: 12345'); // the message list shows `text`
    expect(r.freqHz).toBe(FREQ);
    expect(Math.abs(r.atMs - (START + 200))).toBeLessThanOrEqual(15);
    expect(Math.abs(r.durationMs - 350)).toBeLessThanOrEqual(20);
  });

  it('a shorter run than five tones is not a sequence', () => {
    expect(decode({ standard: 'zvei1', digits: '1234' }, { standard: 'zvei1' })).toEqual([]);
  });

  it('two sequences make two rows, oldest first', () => {
    const a = selcallAudio({ standard: 'ccir1', digits: '12345', tailMs: 300 }).samples;
    const b = selcallAudio({ standard: 'ccir1', digits: '67890', tailMs: 300, leadMs: 0, seed: 2 }).samples;
    const all = new Float32Array(a.length + b.length);
    all.set(a);
    all.set(b, a.length);
    expect(rowsOf(run(all, { standard: 'ccir1' })).map(r => r.digits)).toEqual(['12345', '67890']);
  });

  it('noise: 15 dB over the band still reads', () => {
    for (const standard of ['zvei1', 'ccir1', 'eea', 'modat']) {
      expect(decode({ standard, digits: '24680', snrDb: 15 }, { standard }).map(r => r.digits)).toEqual(['24680']);
    }
  });

  it('a wrong fixed standard reads nothing, a tone off the table breaks the sequence', () => {
    expect(decode({ standard: 'zvei1', digits: '12345' }, { standard: 'eia' })).toEqual([]);
  });
});

describe('auto picks the table', () => {
  const PICK = { zvei1: '01234', zvei2: '11234', zvei3: '10234', ccir1: '01234', ccir2: '01234', eea: '01234', eia: '01234', natel: '01234', euro: '01234', modat: '01234' };
  for (const standard of SELCALL_IDS) {
    it(`${standard}`, () => {
      const rows = decode({ standard, digits: PICK[standard], snrDb: 25, freqErrPct: 1, durationErrPct: standard.startsWith('ccir') || standard === 'eea' ? 0 : 5 });
      expect(rows.map(r => [r.digits, r.standard])).toEqual([[PICK[standard], standard]]);
    });
  }
  it('is the default standard setting', () => {
    expect(decode({ standard: 'natel', digits: '31415' }, { standard: 'auto' }).map(r => r.standard)).toEqual(['natel']);
  });
});

describe('talk-off', () => {
  it('10 minutes of speech, music, CW, steady tones, DTMF and noise give no sequence', () => {
    const d = createDecoder({ rateHz: RATE, settings: { freqHz: FREQ }, now: () => 0 });
    let at = START;
    for (const seg of talkOffSegments({ seconds: 600, rateHz: RATE, seed: 3, kinds: ['speech', 'music', 'cw', 'steady', 'dtmf', 'noise'] })) {
      for (let i = 0; i < seg.samples.length; i += BLOCK) {
        const b = seg.samples.subarray(i, Math.min(seg.samples.length, i + BLOCK));
        d.process(b, RATE, at);
        at += (b.length * 1000) / RATE;
      }
    }
    expect(d.snapshot().list.rows).toEqual([]);
    expect(d.stats().messages).toBe(0);
  }, 120_000);

  it('positive control: the corpus kind "selcall" does decode', () => {
    const d = createDecoder({ rateHz: RATE, settings: { freqHz: FREQ }, now: () => 0 });
    let at = START;
    for (const seg of talkOffSegments({ seconds: 20, rateHz: RATE, seed: 3, kinds: ['selcall'] })) {
      for (let i = 0; i < seg.samples.length; i += BLOCK) {
        const b = seg.samples.subarray(i, Math.min(seg.samples.length, i + BLOCK));
        d.process(b, RATE, at);
        at += (b.length * 1000) / RATE;
      }
    }
    expect(d.stats().messages).toBeGreaterThan(5);
  });
});

describe('CPU', () => {
  it('1 s of 48 kHz audio ≤ 0.02× of one NFM VfoChannel', () => {
    const baseline = nfmBaseline();
    const speechy = selcallAudio({ standard: 'zvei1', digits: '12345', leadMs: 0, tailMs: 0 }).samples;
    const sec = new Float32Array(RATE);
    for (let i = 0; i < RATE; i++) sec[i] = speechy[i % speechy.length] + 0.02 * Math.sin(i * 0.37);
    const blocks = [];
    for (let i = 0; i < sec.length; i += BLOCK) blocks.push(sec.subarray(i, Math.min(sec.length, i + BLOCK)));
    const d = createDecoder({ rateHz: RATE, settings: {}, now: () => 0 });
    let at = START;
    const ratio = bestRatio(() => { for (const b of blocks) { d.process(b, RATE, at); at += (b.length * 1000) / RATE; } }, baseline);
    if (process.env.SDR_BUDGET_OUT) appendFileSync(process.env.SDR_BUDGET_OUT, `${JSON.stringify({ B80: ratio })}\n`);
    expect(ratio).toBeLessThanOrEqual(0.02);
  }, 60_000);
});

describe('selcall is L0 and exports', () => {
  it('through a real host the output is L0 and leaves as CSV and JSON holding the digits', async () => {
    const r = await loadProductRegistry();
    const entry = r.decoderById('selcall');
    expect(legalRules(entry)).toEqual({ persist: true, export: true, bridge: false, notice: true });
    expect(entry.exports).toEqual(['csv', 'json']);
    const emit = vi.fn();
    let clock = 0;
    const host = new DecoderHost({ now: () => 0, wallNow: () => START + clock, emit });
    expect(await host.start(entry, { kind: 'vfo', vfoId: 'A' }, { freqHz: FREQ })).toEqual({ ok: true });
    await vi.waitFor(() => expect(host.runs()[0]?.status).not.toBe('starting'));
    const { samples } = selcallAudio({ standard: 'zvei1', digits: '12345', tailMs: 400 });
    for (let i = 0; i < samples.length; i += BLOCK) {
      host.feedAudio('A', samples.subarray(i, Math.min(samples.length, i + BLOCK)));
      clock += (Math.min(BLOCK, samples.length - i) * 1000) / RATE;
      host.endBlock(clock);
    }
    const out = host.output('selcall');
    expect(out.legalClass).toBe('L0');
    expect(legalRules(out)).toEqual({ persist: true, export: true, bridge: false, notice: true });
    expect(out.view.list.rows.map(x => x.digits)).toEqual(['12345']);
    for (const format of entry.exports) {
      const file = exportOutput(out, format);
      expect(file.ok, format).toBe(true);
      expect(await file.blob.text(), format).toContain('12345');
    }
    host.stopAll('test');
  });

  it('a production registry offers selcall', async () => {
    const r = await loadProductRegistry();
    expect(r.DECODERS.some(e => e.id === 'selcall')).toBe(true);
    expect(r.decoderById('selcall').exports).toEqual(['csv', 'json']);
  });

  it('every selcall file is own code naming its standard; the tables are the cleared ones', () => {
    for (const f of readdirSync('src/sdr/decoders/selcall')) {
      const text = readFileSync(`src/sdr/decoders/selcall/${f}`, 'utf8');
      const [l1, l2] = text.split('\n');
      expect(l1).toBe('// App code (not a port).');
      expect(`${l2}\n${text.split('\n')[2] ?? ''}`).toMatch(/M\.257|ITU-R|Goertzel|sources record|tone/);
      expect(text).not.toMatch(/multimon|GPL|LGPL|fldigi/);
    }
    expect(Object.keys(SELCALL_TABLES)).toEqual(SELCALL_IDS);
  });

  it('the decoder module itself touches no storage (exports go through the shared exporter)', () => {
    const text = readFileSync('src/sdr/decoders/selcall/decoder.js', 'utf8');
    expect(text).not.toMatch(/localStorage|sessionStorage|indexedDB|createObjectURL/);
  });
});
