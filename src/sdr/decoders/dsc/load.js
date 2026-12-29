// App code (not a port).
// Written from ITU-R M.493-15.
// The `dsc` decoder's lazy module:
// VHF channel 70 on the `fm` tap at 48 kHz, reached only through its
// registry entry's load(). Main thread. §1.3.2: 1200 Bd, 1300 and
// 2100 Hz; §1.4: the higher tone is B (0). createAfskDemod calls 2100 Hz
// `mark` and reports it as level 1, so the bit is 1 − level.
import { createAfskDemod } from '../aprs/afsk.js';
import { createDscDecoder } from './decoder.js';

export const DSC_VHF_BAUD = 1200;
export const DSC_VHF_B_HZ = 2100;
export const DSC_VHF_Y_HZ = 1300;

// Engineering constant: the tones sit below 2.2 kHz, so the
// 48 kHz audio is halved by averaging sample pairs (a gentle low-pass)
// before the correlators, which halves their cost.
const HALVE_ABOVE_HZ = 24_000;

function vhfFrontEnd({ rateHz, onBit }) {
  let halve;
  let demod;
  let scratch = new Float32Array(0);
  let carry = NaN;
  const make = r => {
    halve = r >= HALVE_ABOVE_HZ * 2;
    carry = NaN;
    demod = createAfskDemod({
      rateHz: halve ? r / 2 : r, baud: DSC_VHF_BAUD, markHz: DSC_VHF_B_HZ, spaceHz: DSC_VHF_Y_HZ,
      onLevel: level => onBit(1 - level, -1),
    });
  };
  make(rateHz);
  return {
    process(block) {
      if (!(block instanceof Float32Array)) return;
      if (!halve) {
        demod.process(block);
        return;
      }
      const need = (block.length >> 1) + 1;
      if (scratch.length < need) scratch = new Float32Array(need * 2);
      let n = 0;
      let i = 0;
      if (!Number.isNaN(carry) && block.length > 0) {
        scratch[n++] = 0.5 * (carry + block[0]);
        i = 1;
        carry = NaN;
      }
      for (; i + 1 < block.length; i += 2) scratch[n++] = 0.5 * (block[i] + block[i + 1]);
      if (i < block.length) carry = block[i];
      demod.process(scratch.subarray(0, n));
    },
    setRate(r) {
      make(r);
    },
    reset() {
      carry = NaN;
      demod.reset();
    },
  };
}

export function createDecoder({ rateHz = 48_000, settings = {}, now } = {}) {
  return createDscDecoder({ rateHz, settings, now, frontEnd: vhfFrontEnd });
}
