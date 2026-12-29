import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectTuner } from '@/sdr/tuner/tuner';
import '@/sdr/tuner/r820t';

// A tuner on the bus whose first `misses` reads fail, as an I2C NAK does.
function bus({ misses = 0, address = 0x34 } = {}) {
  let left = misses;
  return {
    openI2C: vi.fn(async () => {}),
    closeI2C: vi.fn(async () => {}),
    getDeviceStrings: () => ({}),
    getI2CReg: vi.fn(async addr => {
      if (addr !== address) throw new Error('stall');
      if (left > 0) { left -= 1; throw new Error('stall'); }
      return 0x69;
    }),
  };
}

afterEach(() => vi.useRealTimers());

describe('detectTuner', () => {
  it('finds a tuner whose first read failed', async () => {
    const com = bus({ misses: 1 });
    expect(await detectTuner(com)).not.toBeNull();
    expect(com.closeI2C).toHaveBeenCalledTimes(com.openI2C.mock.calls.length);
  });

  it('a tuner that answers at once is asked once', async () => {
    const com = bus();
    expect(await detectTuner(com)).not.toBeNull();
    expect(com.getI2CReg).toHaveBeenCalledTimes(1);
  });

  it('gives up on a tuner nobody knows', async () => {
    expect(await detectTuner(bus({ address: 0x10 }))).toBeNull();
  });
});
