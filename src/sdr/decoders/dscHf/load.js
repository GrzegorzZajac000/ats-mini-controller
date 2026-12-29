// App code (not a port).
// Written from ITU-R M.493-15.
// The `dscHf` decoder's lazy module:
// MF/HF DSC on the `iq` tap at about 2 kS/s, one frequency a run, reached
// only through its registry entry's load(). Main thread. §1.3.1:
// 100 Bd, 170 Hz shift; §1.4: the higher tone is B (0), which fsk100
// reports as a positive soft value. A mirrored spectrum swaps the tones,
// so both polarities are framed.
import { createFsk100 } from '../fsk/fsk100.js';
import { createDscDecoder } from '../dsc/decoder.js';

function hfFrontEnd({ rateHz, onBit }) {
  const fsk = createFsk100({ rateHz, onBit: (soft, index) => onBit(soft > 0 ? 0 : 1, index) });
  return {
    process(block) {
      if (block && block.I instanceof Float32Array && block.Q instanceof Float32Array) fsk.process(block.I, block.Q);
    },
    setRate(r) {
      fsk.setRate(r);
    },
    reset() {
      fsk.reset();
    },
  };
}

export function createDecoder({ rateHz = 2_000, settings = {}, now } = {}) {
  return createDscDecoder({ rateHz, settings, now, frontEnd: hfFrontEnd, polarities: 2 });
}
