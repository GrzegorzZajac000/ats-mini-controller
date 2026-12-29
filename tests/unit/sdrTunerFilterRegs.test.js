// Clean-room implementation of the R8xx IF-filter control, written from a
// specification built on the Rafael Micro R820T2 Register Description, the
// R820T datasheet and the Realtek RTL2832U datasheet. No GPL/LGPL driver
// source was consulted.
//
// The tuner side of the IF filter: what open() leaves, the masked
// filter writes, setBandwidth's decisions with and without a measured
// table, the table's acceptance order and the PLL frequency the LO ceiling
// is computed on.
import { describe, expect, it } from 'vitest';
import { RadioErrorType } from '@/sdr/errors.js';
import { R820T, R828D } from '@/sdr/tuner/r820t.js';
import { BLOG_V4_UPCONVERTER_HZ } from '@/sdr/tuner/blogV4.js';

const bitrev = b => Number.parseInt(b.toString(2).padStart(8, '0').split('').reverse().join(''), 2);
function fakeCom({ cal = 6, locked = true, strings = { manufacturerName: 'Realtek', productName: 'RTL2838UHIDIR' } } = {}) {
  const writes = []; // [reg, byte]
  return {
    writes,
    openI2C: async () => {}, closeI2C: async () => {},
    setDemodReg: async () => {},
    setGpioOutput: async () => {}, setGpioBit: async () => {},
    setI2CReg: async (addr, reg, value) => { writes.push([reg, value]); },
    setI2CRegBuffer: async (addr, reg, data) => { data.forEach((v, i) => writes.push([reg + i, v])); },
    getI2CReg: async () => 0x69,
    getI2CRegBuffer: async (addr, reg, len) => {
      const logical = new Uint8Array(len); // after the tuner's bit reversal
      if (len >= 3) logical[2] = locked ? 0x40 : 0; // PLL lock
      if (len >= 5) logical[4] = cal & 0x0f; // calibration result
      return logical.map(bitrev); // as the chip sends it
    },
    getDeviceStrings: () => strings,
  };
}

const V4_STRINGS = { manufacturerName: 'RTLSDRBlog', productName: 'Blog V4' };
const KINDS = [
  ['R820T', com => new R820T(com), undefined],
  ['classic R828D', com => new R828D(com), undefined],
  ['Blog V4 R828D', com => new R828D(com), V4_STRINGS],
];

async function opened(make = KINDS[0][1], { cal = 6, strings } = {}) {
  const com = fakeCom({ cal, ...(strings ? { strings } : {}) });
  const tuner = make(com);
  await tuner.open();
  com.writes.length = 0;
  return { com, tuner };
}

const reg = (tuner, r) => tuner.shadowRegs[r - 0x05];
const writtenRegs = com => [...new Set(com.writes.map(([r]) => r))].sort((a, b) => a - b);

// Edges in Hz; widths and -1 dB edges chosen to exercise each rule. The
// first row is the spec's worked example (a); narrow1 is example (b) made
// 100 kHz wider, since a request now needs its width plus
// max(30 kHz, 1.5 %).
const CONFIGS = {
  dvbt6: { filtBw: 3, filtCode: 6, hpf: 11, lowHz: 570_000, highHz: 6_570_000, low1Hz: 800_000, high1Hz: 6_300_000 },
  narrow1: { filtBw: 1, filtCode: 4, hpf: 5, lowHz: 3_000_000, highHz: 4_100_000, low1Hz: 3_200_000, high1Hz: 3_900_000 },
  lowCentre: { filtBw: 3, filtCode: 12, hpf: 15, lowHz: 400_000, highHz: 1_600_000, low1Hz: 500_000, high1Hz: 1_500_000 },
  // -3 dB edges cover a 2.4 MS/s capture plus the margin, -1 dB edges do not.
  tight: { filtBw: 2, filtCode: 9, hpf: 8, lowHz: 2_000_000, highHz: 5_200_000, low1Hz: 2_300_000, high1Hz: 4_900_000 },
};

function table(configs, overrides = {}) {
  return {
    v: 1,
    algo: 1,
    tuner: 'R820T',
    measuredAt: '2026-10-14T12:00:00.000Z',
    calCode: 6,
    fingerprint: { eepromHash: '3f1c9a0b7e22d415' },
    sampleRate: 2_400_000,
    loHz: 360_000_000,
    gains: { lna: 13, mixer: 12, vga: 7 },
    floorDb: -28.4,
    openDefault: { lowHz: 560_000, highHz: 6_600_000, lowOpen: false, highOpen: false },
    openDefaultNoExt: { lowHz: 580_000, highHz: 6_550_000, lowOpen: false, highOpen: false },
    configs: configs.map(c => ({ lowOpen: false, highOpen: false, plateauDb: 0, rangeDb: 24, ...c })),
    warnings: [],
    ...overrides,
  };
}

describe('R8xx IF filter: open()', () => {
  it.each(KINDS)('%s keeps the calibration code and the default filter fields', async (_name, make, strings) => {
    const { tuner } = await opened(make, { strings });
    expect(tuner.getFilterCalCode()).toBe(6);
    expect(reg(tuner, 0x0a) & 0x0f).toBe(6);
    expect(reg(tuner, 0x0a) & 0x10).toBe(0x10);
    expect(reg(tuner, 0x0b) & 0x6f).toBe(0x6b);
    expect(reg(tuner, 0x1e) & 0x40).toBe(0x40);
    expect(tuner.getFilterCodes()).toEqual({ filtBw: 3, filtCode: 6, hpf: 11, filterExt: 1 });
    expect(tuner.getBandwidthState()).toMatchObject({ mode: 'default', ifHz: 3_570_000, loLimited: false });
  });

  it('has no calibration code before open()', () => {
    expect(new R820T(fakeCom()).getFilterCalCode()).toBe(null);
  });
});

describe('R8xx IF filter: setBandwidth without a table', () => {
  it.each(KINDS)('%s restores the default filter with only R10, R11 and R30 written', async (_name, make, strings) => {
    const { com, tuner } = await opened(make, { strings });
    await tuner.programFilterCodes({ filtBw: 0, filtCode: 0, hpf: 15, filterExt: 0 });
    com.writes.length = 0;
    const state = await tuner.setBandwidth(0, { sampleRate: 2_400_000 });
    expect(state).toMatchObject({ mode: 'default', reason: 'no-table', ifHz: 3_570_000, requestedHz: 0 });
    expect(tuner.getIntermediateFrequency()).toBe(3_570_000);
    expect(tuner.getFilterCodes()).toEqual({ filtBw: 3, filtCode: 6, hpf: 11, filterExt: 1 });
    expect(writtenRegs(com)).toEqual([0x0a, 0x0b, 0x1e]);
    // Written in the datasheet's order, R10 first.
    expect(com.writes.map(([r]) => r)).toEqual([0x0a, 0x0b, 0x1e]);
  });

  it('falls back to the default filter for a manual width and says why', async () => {
    const { tuner } = await opened();
    const state = await tuner.setBandwidth(2_000_000, { sampleRate: 2_400_000, centerHz: 100e6 });
    expect(state).toMatchObject({ mode: 'default', reason: 'no-table', requestedHz: 2_000_000, passband: null });
  });

  it('writes every byte as (old & ~mask) | (new & mask) and never touches R10[7:4], R11[7], R11[4]', async () => {
    const { com, tuner } = await opened();
    for (const [x, y] of [[0x3, 0x5], [0xc, 0xa], [0x0, 0xf]]) {
      tuner.shadowRegs[0x0a - 5] = 0xf0 | x;
      tuner.shadowRegs[0x0b - 5] = 0x90 | y;
      tuner.shadowRegs[0x1e - 5] = 0xbf & ~0x40;
      const before = { 0x0a: reg(tuner, 0x0a), 0x0b: reg(tuner, 0x0b), 0x1e: reg(tuner, 0x1e) };
      com.writes.length = 0;
      const codes = { filtBw: 2, filtCode: 9, hpf: 4, filterExt: 1 };
      await tuner.programFilterCodes(codes);
      const expected = {
        0x0a: (before[0x0a] & ~0x0f) | 9,
        0x0b: (before[0x0b] & ~0x6f) | ((2 << 5) | 4),
        0x1e: (before[0x1e] & ~0x40) | 0x40,
      };
      expect(Object.fromEntries(com.writes)).toEqual(expected);
      expect(reg(tuner, 0x0a) & 0xf0).toBe(0xf0);
      expect(reg(tuner, 0x0b) & 0x90).toBe(0x90);
      expect(reg(tuner, 0x1e) & 0xbf).toBe(0xbf & ~0x40);
    }
  });

  it('puts the calibration code back when the default filter returns', async () => {
    const { tuner } = await opened();
    tuner.setFilterTable(table([{ ...CONFIGS.narrow1, filtCode: 2 }]), { eepromHash: null });
    await tuner.setBandwidth(1_000_000, { sampleRate: 2_400_000, centerHz: 100e6 });
    expect(tuner.getFilterCodes().filtCode).toBe(2);
    tuner.setFilterTable(null);
    await tuner.setBandwidth(0, { sampleRate: 2_400_000 });
    expect(tuner.getFilterCodes()).toEqual({ filtBw: 3, filtCode: 6, hpf: 11, filterExt: 1 });
  });
});

describe('R8xx IF filter: setBandwidth with an accepted table', () => {
  async function withTable(configs, overrides) {
    const { com, tuner } = await opened();
    const info = tuner.setFilterTable(table(configs, overrides), { eepromHash: '3f1c9a0b7e22d415' });
    expect(info).toEqual({ accepted: true, reason: null });
    com.writes.length = 0;
    return { com, tuner };
  }

  it('picks the narrowest configuration at least the width plus the allowance, at the IF the rule gives', async () => {
    const { tuner } = await withTable(Object.values(CONFIGS));
    const state = await tuner.setBandwidth(1_000_000, { sampleRate: 2_400_000, centerHz: 100e6 });
    expect(state.mode).toBe('manual');
    expect(state.reason).toBe(null);
    expect(state.ifHz).toBe(3_550_000);
    expect(state.codes).toEqual({ filtBw: 1, filtCode: 4, hpf: 5, filterExt: 0 });
    expect(state.passband).toEqual({ lowHz: 3_000_000, highHz: 4_100_000, widthHz: 1_100_000, low1Hz: 3_200_000, high1Hz: 3_900_000 });
    expect(tuner.getIntermediateFrequency()).toBe(3_550_000);
    expect(tuner.getFilterCodes()).toEqual({ filtBw: 1, filtCode: 4, hpf: 5, filterExt: 0 });
  });

  it('example (a): the DVB-T 6 MHz configuration at IF 3.570 MHz serves 5.9 MHz, but not 6 MHz', async () => {
    const { tuner } = await withTable([CONFIGS.dvbt6]);
    const state = await tuner.setBandwidth(5_900_000, { sampleRate: 2_400_000, centerHz: 100e6 });
    expect(state).toMatchObject({ mode: 'manual', reason: null, ifHz: 3_570_000 });
    // 6 MHz needs 6.09 MHz measured: the widest one there is, clamped.
    const six = await tuner.setBandwidth(6_000_000, { sampleRate: 2_400_000, centerHz: 100e6 });
    expect(six).toMatchObject({ mode: 'manual', reason: 'clamped', ifHz: 3_570_000 });
  });

  it('clamps a width wider than every usable configuration to the widest one', async () => {
    const { tuner } = await withTable([CONFIGS.narrow1]);
    const state = await tuner.setBandwidth(2_000_000, { sampleRate: 2_400_000, centerHz: 100e6 });
    expect(state).toMatchObject({ mode: 'manual', reason: 'clamped', ifHz: 3_550_000 });
    expect(state.codes.filtBw).toBe(1);
  });

  it('applies the default filter when nothing holds the IF at this rate (example c)', async () => {
    const { tuner } = await withTable([CONFIGS.lowCentre]);
    const state = await tuner.setBandwidth(1_000_000, { sampleRate: 2_400_000, centerHz: 100e6 });
    expect(state).toMatchObject({ mode: 'default', reason: 'no-fit', ifHz: 3_570_000 });
    // The default filter's passband is the accepted table's no-extension edges.
    expect(state.passband).toEqual({ lowHz: 580_000, highHz: 6_550_000, widthHz: 5_970_000, low1Hz: null, high1Hz: null });
    // At 0.96 MS/s the same configuration fits around IF 1.0 MHz (example d).
    const slow = await tuner.setBandwidth(1_000_000, { sampleRate: 960_000, centerHz: 100e6 });
    expect(slow).toMatchObject({ mode: 'manual', reason: null, ifHz: 1_000_000 });
  });

  it('Auto without a known rate keeps the default filter', async () => {
    const { tuner } = await withTable(Object.values(CONFIGS));
    const state = await tuner.setBandwidth(0, { sampleRate: 0, centerHz: 100e6 });
    expect(state).toMatchObject({ mode: 'default', reason: 'no-rate', ifHz: 3_570_000 });
  });

  // The measured passband ripple collapses the -1 dB edges, so
  // Auto does not narrow (AUTO_NARROWING off; the rule itself is pinned in
  // sdrTunerFilterMath.test.js with narrowing on).
  it('Auto keeps the default filter even with an accepted table', async () => {
    const { tuner } = await withTable([CONFIGS.dvbt6, CONFIGS.tight]);
    const state = await tuner.setBandwidth(0, { sampleRate: 2_400_000, centerHz: 100e6 });
    expect(state).toMatchObject({ mode: 'default', reason: null, ifHz: 3_570_000 });
    expect(state.codes).toEqual({ filtBw: 3, filtCode: 6, hpf: 11, filterExt: 1 });
  });

  it('caps the IF under the LO ceiling and warns when the request no longer fits (examples e, f)', async () => {
    const wide = { filtBw: 0, filtCode: 0, hpf: 10, lowHz: 2_000_000, highHz: 8_000_000, low1Hz: 2_400_000, high1Hz: 7_600_000 };
    const { tuner } = await withTable([wide]);
    const e = await tuner.setBandwidth(2_000_000, { sampleRate: 2_400_000, centerHz: 1_766_000_000 });
    expect(e).toMatchObject({ mode: 'manual', ifHz: 4_000_000, loLimited: true, warnings: [] });
    const f = await tuner.setBandwidth(5_900_000, { sampleRate: 2_400_000, centerHz: 1_766_000_000 });
    expect(f).toMatchObject({ mode: 'manual', ifHz: 4_000_000, loLimited: true, warnings: ['lo-limit'] });
    // Example (h): the ceiling itself rounds down, so the LO stays at or below 1770 MHz.
    const h = await tuner.setBandwidth(2_000_000, { sampleRate: 2_400_000, centerHz: 1_766_000_400 });
    expect(h.ifHz).toBe(3_999_000);
    expect(1_766_000_400 + h.ifHz).toBeLessThanOrEqual(1_770_000_000);
    // Back at 100 MHz the IF returns to the passband centre.
    const back = await tuner.setBandwidth(2_000_000, { sampleRate: 2_400_000, centerHz: 100e6 });
    expect(back).toMatchObject({ ifHz: 5_000_000, loLimited: false });
  });
});

describe('R8xx IF filter: table acceptance', () => {
  it('checks version before anything else, then tuner, fingerprint and calibration', async () => {
    const { tuner } = await opened();
    const good = table([CONFIGS.dvbt6]);
    expect(tuner.setFilterTable(null)).toEqual({ accepted: false, reason: 'none' });
    expect(tuner.setFilterTable({ v: 2, garbage: true })).toEqual({ accepted: false, reason: 'version' });
    expect(tuner.setFilterTable({ ...good, algo: 2, configs: 'broken' })).toEqual({ accepted: false, reason: 'version' });
    expect(tuner.setFilterTable({ ...good, configs: [] })).toEqual({ accepted: false, reason: 'invalid' });
    expect(tuner.setFilterTable({ ...good, tuner: 'R828D' })).toEqual({ accepted: false, reason: 'tuner' });
    expect(tuner.setFilterTable(good, { eepromHash: 'ffffffffffffffff' })).toEqual({ accepted: false, reason: 'fingerprint' });
    // An unreadable EEPROM on either side does not decide.
    expect(tuner.setFilterTable(good, { eepromHash: null })).toEqual({ accepted: true, reason: null });
    expect(tuner.setFilterTable({ ...good, calCode: 9 })).toEqual({ accepted: false, reason: 'calibration' });
    expect(tuner.setFilterTable({ ...good, calCode: 7 })).toEqual({ accepted: true, reason: null });
    expect(tuner.setFilterTable({ ...good, calCode: 5 })).toEqual({ accepted: true, reason: null });
    expect(tuner.getFilterTableInfo()).toEqual({ accepted: true, reason: null });
  });

  it('behaves as without a table when the table is not accepted', async () => {
    const { tuner } = await opened();
    tuner.setFilterTable({ ...table([CONFIGS.narrow1]), tuner: 'R828D' });
    const state = await tuner.setBandwidth(1_000_000, { sampleRate: 2_400_000, centerHz: 100e6 });
    expect(state).toMatchObject({ mode: 'default', reason: 'no-table' });
  });

  it('re-judges the table with the new calibration code on every open()', async () => {
    const com = fakeCom({ cal: 6 });
    const tuner = new R820T(com);
    await tuner.open();
    tuner.setFilterTable(table([CONFIGS.narrow1]));
    expect(tuner.getFilterTableInfo().accepted).toBe(true);
    // The next session calibrates to 9: three codes away.
    com.getI2CRegBuffer = fakeCom({ cal: 9 }).getI2CRegBuffer;
    await tuner.open();
    expect(tuner.getFilterCalCode()).toBe(9);
    expect(tuner.getFilterTableInfo()).toEqual({ accepted: false, reason: 'calibration' });
    expect(tuner.getBandwidthState()).toMatchObject({ mode: 'default', ifHz: 3_570_000 });
  });
});

describe('R8xx IF filter: refusals', () => {
  it('refuses a bad width with no I2C traffic', async () => {
    const { com, tuner } = await opened();
    for (const hz of [-1, Number.NaN, '1e6', Number.POSITIVE_INFINITY, undefined]) {
      await expect(tuner.setBandwidth(hz)).rejects.toMatchObject({ type: RadioErrorType.InvalidParameter });
    }
    expect(com.writes).toEqual([]);
  });

  it('refuses out-of-range filter codes before any write', async () => {
    const { com, tuner } = await opened();
    for (const codes of [
      { filtBw: 4, filtCode: 0, hpf: 0, filterExt: 0 },
      { filtBw: 0, filtCode: 16, hpf: 0, filterExt: 0 },
      { filtBw: 0, filtCode: 0, hpf: -1, filterExt: 0 },
      { filtBw: 0, filtCode: 0, hpf: 0, filterExt: 2 },
      { filtBw: 1.5, filtCode: 0, hpf: 0, filterExt: 0 },
      null,
    ]) {
      await expect(tuner.programFilterCodes(codes)).rejects.toMatchObject({ type: RadioErrorType.InvalidParameter });
    }
    expect(com.writes).toEqual([]);
  });

  it('refuses setBandwidth before open()', async () => {
    const tuner = new R820T(fakeCom());
    await expect(tuner.setBandwidth(0)).rejects.toMatchObject({ type: RadioErrorType.TunerError });
  });

  it('treats a bad rate or centre as unknown (0)', async () => {
    const { tuner } = await opened();
    tuner.setFilterTable(table(Object.values(CONFIGS)));
    const state = await tuner.setBandwidth(0, { sampleRate: Number.NaN, centerHz: -5 });
    expect(state).toMatchObject({ mode: 'default', reason: 'no-rate' });
  });
});

describe('R8xx IF filter: the PLL frequency behind the LO ceiling', () => {
  it('is the RF on an R820T and a classic R828D', () => {
    expect(new R820T(fakeCom()).pllFrequencyFor(7_000_000)).toBe(7_000_000);
    expect(new R828D(fakeCom()).pllFrequencyFor(7_000_000)).toBe(7_000_000);
  });

  it('adds 28.8 MHz below 28.8 MHz on a Blog V4 with its upconverter on, nothing with it off', () => {
    const tuner = new R828D(fakeCom({ strings: V4_STRINGS }));
    expect(tuner.pllFrequencyFor(10_000_000)).toBe(10_000_000 + BLOG_V4_UPCONVERTER_HZ);
    expect(tuner.pllFrequencyFor(28_800_000)).toBe(28_800_000);
    expect(tuner.pllFrequencyFor(100_000_000)).toBe(100_000_000);
    tuner.setUpconverterEnabled(false);
    expect(tuner.pllFrequencyFor(10_000_000)).toBe(10_000_000);
  });

  it('example (i): no ceiling for HF through a V4 upconverter', async () => {
    const { tuner } = await opened(KINDS[2][1], { strings: V4_STRINGS });
    tuner.setFilterTable({ ...table([{ filtBw: 0, filtCode: 1, hpf: 9, lowHz: 2_000_000, highHz: 10_000_000, low1Hz: 2_500_000, high1Hz: 9_500_000 }]), tuner: 'R828D' });
    const state = await tuner.setBandwidth(4_000_000, { sampleRate: 2_400_000, centerHz: 10_000_000 });
    expect(state).toMatchObject({ mode: 'manual', ifHz: 6_000_000, loLimited: false });
  });
});
