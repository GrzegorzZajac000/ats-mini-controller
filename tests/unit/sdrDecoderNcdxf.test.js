// App code (not a port). The `ncdxf` decoder: the NCDXF/IARU International Beacon Project on a CW VFO's audio.
// The schedule is checked against the independent table (ncdxfGen.js, from
// public sources); signals come from ncdxfGen.js and
// talkOffCorpus.js. The in-slot timing is a working convention
// (call from 0 s at 22 wpm, dashes 4-5, 5.5-6.5, 7-8, 8.5-9.5 s).
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { beaconAt, NCDXF_BEACON_CALLS, NCDXF_FREQS_HZ as FREQS } from '@/sdr/decoders/ncdxf/schedule.js';
import { createDecoder } from '@/sdr/decoders/ncdxf/load.js';
import { legalRules } from '@/sdr/decoders/legal.js';
import { loadProductRegistry } from './helpers/decoderRegistry.js';
import { bestRatio, nfmBaseline } from './helpers/decoderBudget.js';
import {
  NCDXF_CALLS, NCDXF_CYCLE_MS, NCDXF_DASH_WINDOWS_MS, NCDXF_FREQS_HZ, NCDXF_SLOT_MS, ncdxfAudio, ncdxfBeaconAt,
} from './helpers/ncdxfGen.js';
import { talkOffSegments } from './helpers/talkOffCorpus.js';

const RATE = 48_000;
const BLOCK = 328;
// 2026-10-30 12:00:00 UTC, a minute on a 3-minute boundary.
const T0 = Date.UTC(2026, 9, 30, 12, 0, 0);
const MIDNIGHT = Date.UTC(2026, 9, 31, 0, 0, 0);

describe('the schedule is a pure function of UTC time', () => {
  it('the five frequencies and 18 calls are the record\'s', () => {
    expect(FREQS).toEqual(NCDXF_FREQS_HZ);
    expect(NCDXF_BEACON_CALLS).toEqual(NCDXF_CALLS);
  });

  it('every slot of 24 h across UTC midnight, on every frequency, is the independent table\'s beacon', () => {
    const from = MIDNIGHT - 12 * 3600_000;
    let checked = 0;
    for (let t = from; t < from + 24 * 3600_000; t += 2_500) {
      for (const f of NCDXF_FREQS_HZ) {
        const mine = beaconAt(t, f);
        const theirs = ncdxfBeaconAt(t, f);
        expect([mine.index, mine.call, mine.slotStartMs]).toEqual([theirs.index, theirs.call, theirs.slotStartMs]);
        checked += 1;
      }
    }
    expect(checked).toBe(5 * 34_560);
  });

  it('the dash windows are the independent table\'s, relative to the slot start', () => {
    for (const f of NCDXF_FREQS_HZ) expect(beaconAt(T0 + 1234, f).dashWindowsMs).toEqual(NCDXF_DASH_WINDOWS_MS.map(w => [...w]));
  });

  it('4U1UN opens each 3 minutes on 14.100 MHz; the beacon steps up a band as the next takes its place', () => {
    expect(beaconAt(T0, 14_100_000).call).toBe('4U1UN');
    expect(beaconAt(T0 + 10_000, 14_100_000).call).toBe('VE8AT');
    expect(beaconAt(T0 + 10_000, 18_110_000).call).toBe('4U1UN');
    expect(beaconAt(T0 + 20_000, 21_150_000).call).toBe('4U1UN');
    expect(beaconAt(T0 + NCDXF_CYCLE_MS, 14_100_000).call).toBe('4U1UN');
    for (let s = 0; s < 18; s++) {
      const calls = FREQS.map(f => beaconAt(T0 + s * NCDXF_SLOT_MS, f).call);
      expect(new Set(calls).size).toBe(5);
    }
  });

  it('a frequency off the five is null; a dial within 3 kHz of one counts (a CW VFO sits a pitch off)', () => {
    expect(beaconAt(T0, 14_200_000)).toBe(null);
    expect(beaconAt(T0, 14_099_300).call).toBe('4U1UN');
    expect(beaconAt(T0, 0)).toBe(null);
    expect(beaconAt(T0, null)).toBe(null);
  });

  it('never reads the wall clock', () => {
    const now = vi.spyOn(Date, 'now');
    const perf = vi.spyOn(performance, 'now');
    beaconAt(T0, 14_100_000);
    expect(now).not.toHaveBeenCalled();
    expect(perf).not.toHaveBeenCalled();
    now.mockRestore();
    perf.mockRestore();
    expect(readFileSync('src/sdr/decoders/ncdxf/schedule.js', 'utf8')).not.toMatch(/Date\.now|new Date\(\)|performance\.now/);
  });
});

function runAudio(audio, { startMs, freqHz = 14_100_000, pitchHz = 700 }) {
  const d = createDecoder({ rateHz: RATE, settings: { freqHz, pitchHz }, now: () => 0 });
  const s = audio.samples;
  let at = startMs;
  for (let i = 0; i < s.length; i += BLOCK) {
    const b = s.subarray(i, Math.min(s.length, i + BLOCK));
    d.process(b, RATE, at);
    at += (b.length * 1000) / RATE;
  }
  return d;
}
const tableOf = d => d.snapshot().table;
const rowFor = (d, call) => tableOf(d).rows.find(r => r.cells.call === call);

describe('slots on the air', () => {
  it('reads the beacon of each slot, its power steps from the dash SNRs, its call sign and the SNR at 100 W', () => {
    for (const [snr100Db, steps] of [[35, '100, 10, 1, 0.1'], [25, '100, 10, 1'], [15, '100, 10'], [5, '100']]) {
      const audio = ncdxfAudio({ freqHz: 14_100_000, startMs: T0, seconds: 75, snr100Db, seed: 3 });
      const d = runAudio(audio, { startMs: T0 });
      const heard = tableOf(d).rows.filter(r => r.cells.state === 'heard');
      expect(heard.length, `snr ${snr100Db}`).toBeGreaterThanOrEqual(4);
      for (const r of heard) {
        const b = beaconAt(r.cells.slot + 1, 14_100_000);
        expect(r.cells.call).toBe(b.call);
        expect(r.cells.steps, `snr ${snr100Db} ${b.call}`).toBe(steps);
        expect(Math.abs(r.cells.snr - snr100Db), `snr ${snr100Db} ${b.call} read ${r.cells.snr}`).toBeLessThanOrEqual(3);
        // At 5 dB the 8 ms blocks fragment the call sign: heard, not read.
        if (snr100Db >= 15) expect(r.cells.confirmed, `snr ${snr100Db} ${b.call}`).toBe('yes');
        expect(r.cells.freq).toBe(14_100_000);
        expect(r.cells.slot % NCDXF_SLOT_MS).toBe(0);
      }
    }
  });

  it('a clock offset of up to ±3 s is estimated within ±0.3 s', () => {
    for (const streamOffsetMs of [-3000, -1700, -400, 0, 650, 1800, 3000]) {
      const startMs = T0 + streamOffsetMs;
      const audio = ncdxfAudio({ freqHz: 14_100_000, startMs, streamOffsetMs, seconds: 110, snr100Db: 25, seed: 5 });
      const d = runAudio(audio, { startMs });
      const heard = tableOf(d).rows.filter(r => r.cells.state === 'heard');
      expect(heard.length, `offset ${streamOffsetMs}`).toBeGreaterThanOrEqual(5);
      for (const r of heard) {
        expect(Math.abs(r.cells.offset * 1000 - streamOffsetMs), `offset ${streamOffsetMs} read ${r.cells.offset}`).toBeLessThanOrEqual(300);
        expect(r.cells.call).toBe(beaconAt(r.cells.slot + 1, 14_100_000).call);
        expect(r.cells.confirmed).toBe('yes');
      }
    }
  }, 60_000); // seven 110 s recordings: slow on a busy machine, nothing here measures time

  it('the schedule holds across UTC midnight', () => {
    const startMs = MIDNIGHT - 45_000;
    const audio = ncdxfAudio({ freqHz: 21_150_000, startMs, seconds: 110, snr100Db: 25, seed: 8 });
    const d = runAudio(audio, { startMs, freqHz: 21_150_000 });
    const heard = tableOf(d).rows.filter(r => r.cells.state === 'heard');
    expect(heard.length).toBeGreaterThanOrEqual(5);
    expect(heard.some(r => r.cells.slot < MIDNIGHT)).toBe(true);
    expect(heard.some(r => r.cells.slot >= MIDNIGHT)).toBe(true);
    for (const r of heard) expect(r.cells.call).toBe(ncdxfBeaconAt(r.cells.slot + 1, 21_150_000).call);
  });

  it('every frequency of the five', () => {
    for (const f of NCDXF_FREQS_HZ) {
      const audio = ncdxfAudio({ freqHz: f, startMs: T0, seconds: 50, snr100Db: 25, seed: 9 });
      const d = runAudio(audio, { startMs: T0, freqHz: f });
      const heard = tableOf(d).rows.filter(r => r.cells.state === 'heard');
      expect(heard.length, `${f}`).toBeGreaterThanOrEqual(2);
      for (const r of heard) {
        expect(r.cells.call).toBe(ncdxfBeaconAt(r.cells.slot + 1, f).call);
        expect(r.cells.freq).toBe(f);
      }
    }
  });

  it('a pitch other than 700 Hz follows the setting', () => {
    const audio = ncdxfAudio({ freqHz: 14_100_000, startMs: T0, seconds: 50, snr100Db: 25, pitchHz: 550, seed: 4 });
    const d = runAudio(audio, { startMs: T0, pitchHz: 550 });
    expect(tableOf(d).rows.filter(r => r.cells.state === 'heard').length).toBeGreaterThanOrEqual(2);
  });

  it('a call sign that is not the scheduled one is heard but not confirmed', () => {
    // 18.110 MHz audio read as 14.100 MHz: the dashes fit, the call sign does not.
    const audio = ncdxfAudio({ freqHz: 18_110_000, startMs: T0, seconds: 50, snr100Db: 25, seed: 2 });
    const d = runAudio(audio, { startMs: T0, freqHz: 14_100_000 });
    const heard = tableOf(d).rows.filter(r => r.cells.state === 'heard');
    expect(heard.length).toBeGreaterThanOrEqual(1);
    for (const r of heard) expect(r.cells.confirmed).toBe('no');
  });
});

describe('not heard', () => {
  it('noise, a silent slot (a fade), an unkeyed carrier and other CW give "not heard", never a beacon', () => {
    const noise = ncdxfAudio({ freqHz: 14_100_000, startMs: T0, seconds: 45, snr100Db: 25, offAir: NCDXF_CALLS, seed: 6 });
    const dn = runAudio(noise, { startMs: T0 });
    expect(tableOf(dn).rows.length).toBeGreaterThan(0);
    for (const r of tableOf(dn).rows) expect([r.cells.state, r.cells.steps ?? '', r.cells.confirmed ?? '']).toEqual(['notHeard', '', '']);

    const fade = ncdxfAudio({ freqHz: 14_100_000, startMs: T0, seconds: 45, snr100Db: 25, dropSlots: [T0 + 10_000], seed: 6 });
    const df = runAudio(fade, { startMs: T0 });
    expect(rowFor(df, 'VE8AT').cells.state).toBe('notHeard');
    expect(tableOf(df).rows.filter(r => r.cells.state === 'heard').length).toBeGreaterThanOrEqual(1);

    const steady = new Float32Array(45 * RATE);
    for (let i = 0; i < steady.length; i++) steady[i] = 0.3 * Math.sin((2 * Math.PI * 700 * i) / RATE) + 0.003 * Math.sin(i * 12.9898);
    const ds = runAudio({ samples: steady }, { startMs: T0 });
    for (const r of tableOf(ds).rows) expect(r.cells.state).toBe('notHeard');
  });

  it('10 minutes of speech, music, CW, steady tones, DTMF, selcall and noise: no beacon is heard', () => {
    // Seed 29 is the one that gave a music note a beacon's shape while the thresholds were tuned.
    for (const seed of [5, 29]) {
      const d = createDecoder({ rateHz: RATE, settings: { freqHz: 14_100_000, pitchHz: 700 }, now: () => 0 });
      let at = T0;
      for (const seg of talkOffSegments({ seconds: 600, rateHz: RATE, seed })) {
        for (let i = 0; i < seg.samples.length; i += BLOCK) {
          const b = seg.samples.subarray(i, Math.min(seg.samples.length, i + BLOCK));
          d.process(b, RATE, at);
          at += (b.length * 1000) / RATE;
        }
      }
      expect(tableOf(d).rows.filter(r => r.cells.state === 'heard'), `seed ${seed}`).toEqual([]);
    }
  }, 200_000);

  it('a frequency off the five makes no rows', () => {
    const audio = ncdxfAudio({ freqHz: 14_100_000, startMs: T0, seconds: 40, snr100Db: 25 });
    expect(tableOf(runAudio(audio, { startMs: T0, freqHz: 14_250_000 })).rows).toEqual([]);
  });
});

describe('shape and CPU', () => {
  it('columns, kinds and valuesKeys', () => {
    const d = createDecoder({ rateHz: RATE, settings: { freqHz: 14_100_000 }, now: () => 0 });
    const cols = tableOf(d).columns;
    expect(cols.map(c => c.key)).toEqual(['slot', 'call', 'freq', 'steps', 'snr', 'state', 'confirmed', 'offset']);
    expect(cols.find(c => c.key === 'confirmed').valuesKey).toBe('SdrDecoderNcdxf.confirmedValues');
    for (const c of cols) expect(c.labelKey).toBe(`SdrDecoderNcdxf.columns.${c.key}`);
    expect(cols.find(c => c.key === 'state').valuesKey).toBe('SdrDecoderNcdxf.state');
    expect(cols.find(c => c.key === 'slot').kind).toBe('time');
    expect(cols.find(c => c.key === 'freq').kind).toBe('hz');
  });

  it('the decoder at 1 s of 48 kHz audio ≤ 0.02× of one NFM VfoChannel', () => {
    const baseline = nfmBaseline();
    const audio = ncdxfAudio({ freqHz: 14_100_000, startMs: T0, seconds: 1, snr100Db: 20 });
    const blocks = [];
    for (let i = 0; i < audio.samples.length; i += BLOCK) blocks.push(audio.samples.subarray(i, Math.min(audio.samples.length, i + BLOCK)));
    const d = createDecoder({ rateHz: RATE, settings: { freqHz: 14_100_000 }, now: () => 0 });
    let at = T0;
    const ratio = bestRatio(() => { for (const b of blocks) { d.process(b, RATE, at); at += (b.length * 1000) / RATE; } }, baseline);
    if (process.env.SDR_BUDGET_OUT) appendFileSync(process.env.SDR_BUDGET_OUT, `${JSON.stringify({ B81: ratio })}\n`);
    expect(ratio).toBeLessThanOrEqual(0.02);
  }, 60_000);
});

describe('ncdxf is L0, exports csv, owns its code', () => {
  it('the registry entry: L0, table, csv, five hints, pitch setting', async () => {
    const r = await loadProductRegistry();
    const e = r.decoderById('ncdxf');
    expect(legalRules(e).export).toBe(true);
    expect(e.exports).toEqual(['csv']);
    expect(e.hintHz).toEqual(NCDXF_FREQS_HZ);
    expect(e.settings.map(s => s.key)).toEqual(['pitchHz']);
  });

  it('every ncdxf file is own code naming its source; nothing leaves the page', () => {
    for (const f of readdirSync('src/sdr/decoders/ncdxf')) {
      const text = readFileSync(`src/sdr/decoders/ncdxf/${f}`, 'utf8');
      const [l1, l2] = text.split('\n');
      expect(l1).toBe('// App code (not a port).');
      expect(`${l2}\n${text.split('\n')[2] ?? ''}`).toMatch(/NCDXF|IARU|ITU-R M\.1677|Goertzel/);
      expect(text).not.toMatch(/multimon|GPL|LGPL|fldigi/);
      expect(text).not.toMatch(/fetch\(|XMLHttpRequest|WebSocket|sendBeacon|localStorage|indexedDB/);
    }
  });
});
