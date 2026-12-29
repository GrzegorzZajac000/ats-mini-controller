import { describe, expect, it, vi } from 'vitest';
import { WBFMDemodulator } from '@/sdr/demod/fm-demodulator';
import { createRdsGroups } from '@/sdr/rds/rdsGroups';
import { RdsDecoder } from '@/sdr/rds/rdsDecoder';
import { RdsDemod } from '@/sdr/rds/rdsDemod';
import { eccCountryIso, g0Char } from '@/sdr/rds/rdsTables';
import { STATION, fmModulator, group0A, group2A, group4A, groupBits, rdsBlock, rdsComposite, stationBits } from './helpers/rdsSignal';

const EXPECTED = {
  pi: '3201', ps: 'RADIO 98', ptyCode: 10, tp: true, ta: false, music: true,
  af: [97.9, 99.3, 101.1], rt: 'Now playing: The Artist', clockUtc: '12:43',
  stereo: true, dynamicPty: true, ecc: 'E2', eccIso: 'PL', eonLinked: 2,
};

describe('RDS groups (the ported bit layer)', () => {
  it('decodes PI, PS, PTY, flags, AF, RT, CT, ECC and EON from clean bits', () => {
    const rds = createRdsGroups();
    for (const bit of [...stationBits(), ...stationBits()]) rds.pushBit(bit); // the first pass syncs mid-stream
    expect(rds.state()).toMatchObject(EXPECTED);
  });

  it('drops a block with one flipped bit and keeps what it had', () => {
    const rds = createRdsGroups();
    for (const bit of [...stationBits(), ...stationBits()]) rds.pushBit(bit);
    const corrupt = group0A({ ...STATION, ps: 'XXXXXXXX' }, 0);
    corrupt[26 * 3 + 5] ^= 1; // block D: the two PS characters
    for (const bit of corrupt) rds.pushBit(bit);
    expect(rds.state().ps).toBe('RADIO 98');
  });

  it('confirms no PI from random bits', () => {
    const rds = createRdsGroups();
    let s = 12345;
    for (let i = 0; i < 50_000; i++) rds.pushBit((s = (Math.imul(s, 1103515245) + 12345) >>> 0) >>> 31);
    expect(rds.state().pi).toBeNull();
  });

  // Own additions below: the rules the brief names that the cases above
  // do not reach.
  const push = (rds, bits) => { for (const bit of bits) rds.pushBit(bit); };

  it('needs two groups for a PI and keeps the first group’s data', () => {
    const rds = createRdsGroups();
    push(rds, group0A(STATION, 0));
    expect(rds.state().pi).toBeNull();
    push(rds, group0A(STATION, 1));
    expect(rds.state()).toMatchObject({ pi: '3201', ps: 'RADI    ' });
  });

  it('skips the frequency after an LF/MF marker (250) and the filler (205)', () => {
    const rds = createRdsGroups();
    const st = { ...STATION, afPairs: [[250, 10], [104, 205], [225, 136], [205, 205]] };
    for (let s = 0; s < 4; s++) push(rds, group0A(st, s));
    expect(rds.state().af).toEqual([97.9, 101.1]);
  });

  it('reads a 0B group (PI in block C, no AFs) and drops a group whose C offset contradicts its version bit', () => {
    const rds = createRdsGroups();
    push(rds, group0A(STATION, 0));
    push(rds, group0A(STATION, 1));
    // 0B: version bit set, block C carries the PI again, offset C′.
    const b0B = (0 << 12) | (1 << 11) | (1 << 10) | (10 << 5) | (1 << 3) | 2;
    push(rds, groupBits([0x3201, b0B, 0x3201, (0x58 << 8) | 0x59], { versionB: true })); // 'XY'
    expect(rds.state().ps).toBe('RADIXY  ');
    // A version-A block B with a C′ third block is a corrupted group.
    const b0A = (0 << 12) | (1 << 10) | (10 << 5) | (1 << 3) | 3;
    push(rds, groupBits([0x3201, b0A, (110 << 8) | 205, (0x5a << 8) | 0x5a], { versionB: true }));
    expect(rds.state().ps).toBe('RADIXY  ');
    // Neither the 0B block C (the PI: codes 50 and 1) nor the dropped group's 110 became an AF.
    expect(rds.state().af).toEqual([97.9, 99.3, 101.1]);
  });

  it('switches to a new PI only after two groups carry it, and forgets the old station then', () => {
    const rds = createRdsGroups();
    push(rds, [...stationBits(), ...stationBits()]);
    const other = { ...STATION, pi: 0x5405, ps: 'OTHER FM', afPairs: [] };
    push(rds, group0A(other, 0));
    expect(rds.state()).toMatchObject({ pi: '3201', ps: 'RADIO 98' });
    push(rds, group0A(other, 1));
    expect(rds.state()).toMatchObject({ pi: '5405', ps: 'OTHE    ', rt: '', af: [], ecc: null, eonLinked: 0 });
  });

  it('clears the RadioText when the A/B flag flips', () => {
    const rds = createRdsGroups();
    for (let s = 0; s < 6; s++) push(rds, group2A(STATION, s));
    expect(rds.state().rt).toBe('Now playing: The Artist');
    push(rds, group2A({ ...STATION, ab: 1, rt: 'News' }, 0));
    push(rds, group2A({ ...STATION, ab: 1, rt: 'News' }, 1)); // segment 1 is past the CR: blanks
    expect(rds.state().rt).toBe('News');
  });

  it('reads the clock as HH:MM UTC', () => {
    const rds = createRdsGroups();
    push(rds, group4A(STATION, new Date('2026-01-02T00:05:00Z')));
    push(rds, group4A(STATION, new Date('2026-01-02T23:59:00Z')));
    expect(rds.state().clockUtc).toBe('23:59');
  });

  it('counts good blocks of the last 20 for quality and lets noise pull it down', () => {
    const rds = createRdsGroups();
    push(rds, [...stationBits(), ...stationBits()]);
    expect(rds.state().qualityPct).toBe(100);
    let s = 99;
    for (let i = 0; i < 26 * 40; i++) rds.pushBit((s = (Math.imul(s, 1103515245) + 12345) >>> 0) >>> 31);
    expect(rds.state().qualityPct).toBeLessThanOrEqual(20);
    expect(rds.state().ps).toBe('RADIO 98');
  });
});

describe('RDS groups: G0 characters, sync and AF sequence', () => {
  const push = (rds, bits) => { for (const bit of bits) rds.pushBit(bit); };
  // G0 codes for the non-ASCII letters used here, read from EN 50067 Annex E
  // Figure E.1 by hand (not from src/sdr/rds/rdsTables.js).
  const G0 = { 'Ś': 0xec, 'Ć': 0xeb, 'Ź': 0xed, 'Ó': 0xc6, 'ó': 0x86, 'ś': 0xfc, 'ź': 0xfd, 'ć': 0xfb, 'ń': 0xb6, 'ü': 0x99, 'ß': 0x8d, 'Č': 0xcb, 'ő': 0xa7, '€': 0xa9 };
  const encode = text => [...text].map(ch => {
    if (G0[ch] !== undefined) return G0[ch];
    if (ch.charCodeAt(0) > 0x7d) throw new Error(`no G0 code in this test for ${ch}`);
    return ch.charCodeAt(0);
  });
  const psGroup = (bytes, segment) =>
    groupBits([0x3201, (10 << 5) | (1 << 3) | segment, (205 << 8) | 205, (bytes[segment * 2] << 8) | bytes[segment * 2 + 1]]);
  const rtGroup = (bytes, segment) =>
    groupBits([0x3201, (2 << 12) | (10 << 5) | segment, (bytes[segment * 4] << 8) | bytes[segment * 4 + 1], (bytes[segment * 4 + 2] << 8) | bytes[segment * 4 + 3]]);

  it('decodes PS and RadioText through the G0 table, Polish letters included', () => {
    const rds = createRdsGroups();
    const ps = encode('ŚWIAT FM');
    for (let s = 0; s < 4; s++) push(rds, psGroup(ps, s));
    // Every Polish letter G0 carries (it has no ą ę ł ż Ą Ę Ł Ż Ń), and others.
    const text = 'Ćma, Ósmy, Źle? ó ś ź ć ń; Zürich, Straße, Čapek, Győr: 5 €';
    const rt = [...encode(text), 0x0d];
    while (rt.length % 4) rt.push(0x20);
    for (let s = 0; s < rt.length / 4; s++) push(rds, rtGroup(rt, s));
    expect(rds.state().ps).toBe('ŚWIAT FM');
    expect(rds.state().rt).toBe(text);
  });

  it('drops bytes G0 has no character for (control range, 0x7F, 0xFF) and keeps the position', () => {
    const rds = createRdsGroups();
    const ps = encode('RADIO 98');
    for (let s = 0; s < 4; s++) push(rds, psGroup(ps, s));
    push(rds, psGroup([0x0f, 0x0f, 0x7f, 0xff], 0)); // a code-table switch, then two empty positions
    push(rds, psGroup([0x0f, 0x0f, 0x7f, 0xff], 1));
    expect(rds.state().ps).toBe('RADIO 98');
  });

  it('does not lock on a single block that fits by chance; two in a row do', () => {
    // An all-zero window fits no offset word, so the zeros cannot help.
    const zeros = new Array(26).fill(0);
    const group = groupBits([0x3201, 0x0548, 0xcdcd, 0x5241]);
    const lone = createRdsGroups();
    push(lone, zeros);
    push(lone, group.slice(0, 26)); // block A alone fits its offset word
    expect(lone.state().synced).toBe(false);
    push(lone, zeros);
    expect(lone.state().synced).toBe(false);

    const pair = createRdsGroups();
    push(pair, zeros);
    push(pair, group.slice(0, 52)); // A, then B 26 bits later
    expect(pair.state().synced).toBe(true);
  });

  it('confirms sync on a D-to-A boundary without mixing the old group into the new one', () => {
    const rds = createRdsGroups();
    const d = rdsBlock(0x4142, 'D'); // 'AB' as a PS pair, from no group at all
    for (let b = 25; b >= 0; b--) rds.pushBit((d >> b) & 1);
    push(rds, group0A(STATION, 0));
    push(rds, group0A(STATION, 1));
    expect(rds.state()).toMatchObject({ synced: true, pi: '3201', ps: 'RADI    ' });
  });

  it('forgets a pending LF/MF skip when a group is lost', () => {
    const run = loseOne => {
      const rds = createRdsGroups();
      const st = { ...STATION, afPairs: [[205, 205], [205, 205], [118, 250], [104, 205]] };
      for (let s = 0; s < 3; s++) push(rds, group0A(st, s)); // 99.3, then 250 arms the skip
      if (loseOne) {
        const lost = group0A(st, 3);
        lost[26 * 3 + 2] ^= 1; // block D fails: the whole group is lost
        push(rds, lost);
      }
      push(rds, group0A(st, 3)); // 104 = 97.9 MHz
      return rds.state().af;
    };
    expect(run(false)).toEqual([99.3]); // the code after 250 is LF/MF, skipped
    expect(run(true)).toEqual([97.9, 99.3]); // the skip did not outlive the lost group
  });
});

describe('RDS tables', () => {
  it('names the country from ECC + the PI country nibble, null when unknown', () => {
    expect(eccCountryIso(0xe2, 0x3)).toBe('PL');
    expect(eccCountryIso(0xe0, 0xd)).toBe('DE');
    expect(eccCountryIso(0xe0, 0x1)).toBe('DE');
    expect(eccCountryIso(0xe1, 0xc)).toBe('GB');
    expect(eccCountryIso(0xe3, 0x6)).toBeNull();
    expect(eccCountryIso(0xa0, 0x1)).toBeNull();
  });

  it('reads G0 where it differs from ASCII and Latin-1 (EN 50067 Figure E.1)', () => {
    expect(g0Char(0x24)).toBe('¤');
    expect(g0Char(0xab)).toBe('$');
    expect(g0Char(0x5e)).toBe('―');
    expect(g0Char(0x60)).toBe('‖');
    expect(g0Char(0x7e)).toBe('¯');
    expect(g0Char(0x8d)).toBe('ß');
    expect(g0Char(0xa9)).toBe('€');
    expect(g0Char(0xb6)).toBe('ń');
    expect(g0Char(0xfd)).toBe('ź');
    for (const code of [0x00, 0x0a, 0x0d, 0x0e, 0x0f, 0x1b, 0x1f, 0x7f, 0xff]) expect(g0Char(code), code).toBe('');
  });
});

describe('RdsDecoder (the front end and the glue)', () => {
  const feed = (decoder, signal, rate, seconds, clock) => {
    const sizes = [4096, 3000, 777]; // odd sizes: state must survive every block boundary
    let fed = 0;
    for (let i = 0; fed < rate * seconds; i++) {
      const n = sizes[i % sizes.length];
      decoder.process(signal.next(n), rate);
      fed += n;
      clock.t = (fed / rate) * 1000;
    }
  };

  // The WFM composite rates the app produces: 200–360 kHz (a non-integer one
  // among them: 3.2 MS/s over 13).
  it.each([200_000, 240_000, 3_200_000 / 13, 250_000, 256_000, 266_667, 300_000, 320_000, 360_000])('decodes the station at %i Hz with pilot, audio and noise', rate => {
    const clock = { t: 0 };
    const updates = [];
    const decoder = new RdsDecoder({ onChange: snap => updates.push(snap), now: () => clock.t });
    feed(decoder, rdsComposite(stationBits(), { rate, pilot: 0.08, tone: 0.5, noise: 0.02 }), rate, 3, clock);
    expect(decoder.snapshot()).toMatchObject({ ...EXPECTED, pllLocked: true });
    expect(updates.length).toBeLessThanOrEqual(3000 / 500 + 1);
  });

  it('locks onto a subcarrier a few hertz off 57 kHz', () => {
    const clock = { t: 0 };
    const decoder = new RdsDecoder({ onChange: () => {}, now: () => clock.t });
    feed(decoder, rdsComposite(stationBits(), { rate: 256_000, carrierOffsetHz: 3 }), 256_000, 3, clock);
    expect(decoder.snapshot()?.ps).toBe('RADIO 98');
  });

  it('works on the real WFM discriminator output (getRawFMOutput)', () => {
    const rate = 256_000;
    const composite = rdsComposite(stationBits(), { rate, pilot: 0.08, tone: 0.5 }).next(rate * 3);
    const { I, Q } = fmModulator({ rate, deviationHz: 75_000 }).next(composite);
    const demod = new WBFMDemodulator({ sampleRate: rate, audioSampleRate: 48_000 });
    const decoder = new RdsDecoder({ onChange: () => {} });
    for (let at = 0; at < composite.length; at += 16_384) {
      demod.demodulate(I.subarray(at, at + 16_384), Q.subarray(at, at + 16_384));
      decoder.process(demod.getRawFMOutput(), rate);
    }
    expect(decoder.snapshot()?.ps).toBe('RADIO 98');
  });

  it('refuses rates that cannot carry 57 kHz and never publishes', () => {
    const onChange = vi.fn();
    const decoder = new RdsDecoder({ onChange });
    decoder.process(rdsComposite(stationBits(), { rate: 114_000 }).next(114_000), 114_000);
    expect(decoder.supported).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reset() forgets the station and publishes null once', () => {
    const clock = { t: 0 };
    const updates = [];
    const decoder = new RdsDecoder({ onChange: snap => updates.push(snap), now: () => clock.t });
    feed(decoder, rdsComposite(stationBits(), { rate: 256_000 }), 256_000, 3, clock);
    decoder.reset();
    decoder.reset();
    expect(decoder.snapshot()).toBeNull();
    expect(updates.filter(u => u === null)).toHaveLength(1);
  });

  // The denominator is the whole WBFMDemodulator.demodulate (the atan2
  // discriminator, the 15 kHz composite filter, the resampler to 48 kHz,
  // de-emphasis and AGC), not the bare
  // discriminator. Measured 2026-10-14: RDS costs 0.17–0.19 of it at 266 667 Hz.
  it('costs at most half the WFM discriminator on the same second, and logs nothing', () => {
    const spies = ['log', 'info', 'warn', 'error', 'group', 'groupEnd', 'debug'].map(m => vi.spyOn(console, m));
    const rate = 266_667;
    const composite = rdsComposite(stationBits(), { rate }).next(rate);
    const { I, Q } = fmModulator({ rate }).next(composite);
    const median = fn => {
      fn(); // warm the JIT
      const runs = Array.from({ length: 5 }, () => { const t0 = performance.now(); fn(); return performance.now() - t0; });
      return runs.sort((a, b) => a - b)[2];
    };
    const demod = new WBFMDemodulator({ sampleRate: rate, audioSampleRate: 48_000 });
    const decoder = new RdsDecoder({ onChange: () => {} });
    const tDemod = median(() => { for (let at = 0; at < rate; at += 16_384) demod.demodulate(I.subarray(at, at + 16_384), Q.subarray(at, at + 16_384)); });
    const tRds = median(() => { for (let at = 0; at < rate; at += 16_384) decoder.process(composite.subarray(at, at + 16_384), rate); });
    // CI (CPU_BUDGETS=skip) runs both but compares no times.
    if (process.env.CPU_BUDGETS !== 'skip') expect(tRds / tDemod).toBeLessThanOrEqual(0.5);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  // Ten seconds of signal: its own timeout, since a loaded machine (parallel
  // test runs) has taken it past the 5 s default.
  it('stays silent and unlocked on 10 s of composite without RDS', () => {
    const rate = 200_000;
    const clock = { t: 0 };
    const onChange = vi.fn();
    const decoder = new RdsDecoder({ onChange, now: () => clock.t });
    const signal = rdsComposite(stationBits(), { rate, level: 0, pilot: 0.08, tone: 0.5, noise: 0.3, seed: 3 });
    let everLocked = false;
    for (let fed = 0; fed < rate * 10; fed += 4096) {
      decoder.process(signal.next(4096), rate);
      clock.t = ((fed + 4096) / rate) * 1000;
      everLocked ||= decoder.demod.locked; // white-box: no snapshot exists to carry pllLocked
    }
    expect(onChange).not.toHaveBeenCalled();
    expect(decoder.snapshot()).toBeNull();
    expect(everLocked).toBe(false);
  }, 20_000);

  // Biphase has a second matched-filter maximum half a bit off. Decisions
  // there still come out right on a clean signal, at a cost in margin, so
  // the noise is high enough (0.1 on a 0.1 subcarrier) that a clock resting
  // there would lose most blocks (measured: ~25 % quality with the clock
  // frozen after the shift). White-box: the front end and the group layer
  // without the glue, the bit clock moved by hand mid-stream.
  it('leaves the half-bit false timing point by itself', () => {
    const rate = 256_000;
    const signal = rdsComposite(stationBits(), { rate, pilot: 0.08, noise: 0.1 });
    const groups = createRdsGroups();
    const demod = new RdsDemod(rate, bit => groups.pushBit(bit));
    for (let fed = 0; fed < rate * 1.5; fed += 4096) demod.process(signal.next(4096));
    expect(groups.state().qualityPct).toBe(100);
    demod.tau += demod.samplesPerBit / 2;
    const quality = [];
    for (let fed = 0; fed < rate * 1.5; fed += 4096) {
      demod.process(signal.next(4096));
      quality.push(groups.state().qualityPct);
    }
    expect(Math.min(...quality)).toBeLessThan(100); // the shift did cost blocks
    expect(quality.slice(-20).every(q => q === 100)).toBe(true);
    expect(demod.locked).toBe(true);
  });

  // Own additions: the throttle's second rule, the rate change, the region.
  it('publishes quality-only changes at most once a second, other changes at most every 500 ms', () => {
    const clock = { t: 0 };
    const updates = [];
    const decoder = new RdsDecoder({ onChange: snap => updates.push({ at: clock.t, snap }), now: () => clock.t });
    feed(decoder, rdsComposite(stationBits(), { rate: 256_000, noise: 0.02 }), 256_000, 10, clock);
    expect(updates.length).toBeGreaterThan(2);
    const main = ({ qualityPct, groupsPerSec, ...rest }) => JSON.stringify(rest);
    for (let i = 1; i < updates.length; i++) {
      const gap = updates[i].at - updates[i - 1].at;
      expect(gap).toBeGreaterThanOrEqual(500);
      if (main(updates[i].snap) === main(updates[i - 1].snap)) expect(gap).toBeGreaterThanOrEqual(1000);
    }
    const last = decoder.snapshot();
    expect(last.qualityPct).toBe(100);
    expect(last.groupsPerSec).toBeGreaterThan(10.5);
    expect(last.groupsPerSec).toBeLessThan(12);
  });

  // Like feed(), but the clock runs on from where it is.
  const feedOn = (decoder, signal, rate, seconds, clock) => {
    const base = clock.t;
    const local = { t: 0 };
    const tick = { get t() { return local.t; }, set t(v) { local.t = v; clock.t = base + v; } };
    feed(decoder, signal, rate, seconds, tick);
  };

  it('rebuilds and resets on a rate change, then decodes at the new rate', () => {
    const clock = { t: 0 };
    const updates = [];
    const decoder = new RdsDecoder({ onChange: snap => updates.push(snap), now: () => clock.t });
    feed(decoder, rdsComposite(stationBits(), { rate: 256_000 }), 256_000, 3, clock);
    expect(decoder.snapshot()?.ps).toBe('RADIO 98');
    const signal = rdsComposite(stationBits(), { rate: 300_000 });
    decoder.process(signal.next(4096), 300_000);
    expect(updates.at(-1)).toBeNull();
    expect(decoder.snapshot()).toBeNull();
    feedOn(decoder, signal, 300_000, 3, clock);
    expect(decoder.snapshot()?.ps).toBe('RADIO 98');
    expect(updates.at(-1)?.ps).toBe('RADIO 98');
  });

  it('carries the region into the snapshot and counts as supported before any block', () => {
    const clock = { t: 0 };
    const updates = [];
    const decoder = new RdsDecoder({ onChange: snap => updates.push(snap), now: () => clock.t });
    expect(decoder.supported).toBe(true);
    expect(decoder.snapshot()).toBeNull();
    const signal = rdsComposite(stationBits(), { rate: 256_000 });
    feed(decoder, signal, 256_000, 3, clock);
    expect(decoder.snapshot().region).toBe('europe');
    decoder.setRegion('americas');
    expect(decoder.snapshot().region).toBe('americas');
    feedOn(decoder, signal, 256_000, 0.6, clock);
    expect(updates.at(-1).region).toBe('americas');
  });
});
