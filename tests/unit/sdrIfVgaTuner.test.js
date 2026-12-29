// App code (not a port).
//
// R8xxBase#setIfVgaCode: the software IF loop's one
// register write, R12[3:0] VGA_CODE with VGA_MODE (bit 4) left at 0, and
// only while the tuner runs its AGC (Auto). Facts from the R820T2 register
// description p.8.
import { describe, expect, it } from 'vitest';
import { R820T, R828D } from '@/sdr/tuner/r820t.js';

const bitrev = b => Number.parseInt(b.toString(2).padStart(8, '0').split('').reverse().join(''), 2);
function fakeCom() {
  const writes = [];
  return {
    writes,
    openI2C: async () => {}, closeI2C: async () => {},
    setDemodReg: async () => {},
    setGpioOutput: async () => {}, setGpioBit: async () => {},
    setI2CReg: async (addr, reg, value) => { writes.push([reg, value]); },
    setI2CRegBuffer: async (addr, reg, data) => { data.forEach((v, i) => writes.push([reg + i, v])); },
    getI2CReg: async () => 0x69,
    getI2CRegBuffer: async (addr, reg, len) => {
      const logical = new Uint8Array(len);
      if (len >= 3) logical[2] = 0x40;
      if (len >= 5) logical[4] = 6;
      return logical.map(bitrev);
    },
    getDeviceStrings: () => ({ manufacturerName: 'Realtek', productName: 'RTL2838UHIDIR' }),
  };
}

const R12 = 0x0c;
const shadow = tuner => tuner.shadowRegs[R12 - 0x05];

describe.each([['R820T', com => new R820T(com)], ['R828D', com => new R828D(com)]])('%s setIfVgaCode', (_name, make) => {
  async function auto() {
    const com = fakeCom();
    const tuner = make(com);
    await tuner.open();
    await tuner.setAutoGain();
    com.writes.length = 0;
    return { com, tuner };
  }

  it('Auto leaves R12 at VGA_MODE 0, code 11', async () => {
    const { tuner } = await auto();
    expect(shadow(tuner) & 0x1f).toBe(0x0b);
  });

  it('writes only R12, only the code nibble, and keeps VGA_MODE 0 and the other bits', async () => {
    const { com, tuner } = await auto();
    const before = shadow(tuner);
    expect(await tuner.setIfVgaCode(4)).toBe(true);
    expect(com.writes).toEqual([[R12, (before & 0xf0) | 4]]);
    expect(shadow(tuner) & 0x10).toBe(0);
    expect(tuner.getVGAGain()).toBe(4);
    expect(tuner.getGain()).toBeNull();
  });

  it('clamps to 0…15 and rounds', async () => {
    const { tuner } = await auto();
    await tuner.setIfVgaCode(-3);
    expect(shadow(tuner) & 0x0f).toBe(0);
    await tuner.setIfVgaCode(99);
    expect(shadow(tuner) & 0x0f).toBe(15);
    await tuner.setIfVgaCode(6.6);
    expect(shadow(tuner) & 0x0f).toBe(7);
  });

  it('refuses (no write) outside Auto: a manual gain or a manual stage', async () => {
    const { com, tuner } = await auto();
    await tuner.setManualGain(19.7);
    com.writes.length = 0;
    expect(await tuner.setIfVgaCode(3)).toBe(false);
    expect(com.writes).toEqual([]);
    await tuner.setAutoGain();
    await tuner.setLNAGain(5);
    com.writes.length = 0;
    expect(await tuner.setIfVgaCode(3)).toBe(false);
    expect(com.writes).toEqual([]);
  });

  it('setAutoGain puts code 11 back after the loop moved it', async () => {
    const { tuner } = await auto();
    await tuner.setIfVgaCode(2);
    await tuner.setAutoGain();
    expect(shadow(tuner) & 0x1f).toBe(0x0b);
  });
});
