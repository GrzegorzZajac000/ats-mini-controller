// App code (not a port). The ATS CwDecoder must decode a keyed beacon
// whatever the moment it starts: a run started during a
// key-down used to learn the mark as its noise floor and never decode.
import { describe, expect, it } from 'vitest';
import CwDecoder from '@/decoders/CwDecoder.js';
import { encodeCw } from '../../scripts/decoder-tests/lib/cwEncode.mjs';
import { addNoise } from '../../scripts/decoder-tests/lib/gen.mjs';

const RATE = 12_000;
const MSG = 'CQ TEST DE SP0ATS';

// One transmission, then 1 s of quiet: the decoder must catch the words
// still to come in the transmission it starts in, not wait for the next.
function transmission(snrDb) {
  const mark = encodeCw(MSG, { sampleRate: RATE, wpm: 20, pitch: 700 });
  const pcm = new Float32Array(mark.length + RATE);
  pcm.set(mark);
  return { pcm: snrDb == null ? pcm : addNoise(pcm, snrDb, 7), keyed: mark.length };
}

function decodeFrom(pcm, start) {
  const dec = new CwDecoder({ sampleRate: RATE, pitch: 700 });
  let text = '';
  for (let i = start; i < pcm.length; i += 1000) text += dec.process(pcm.subarray(i, Math.min(i + 1000, pcm.length)));
  return (text + dec.flush()).trim();
}

describe('CwDecoder start phase', () => {
  for (const snrDb of [null, 20, 10]) {
    it(`decodes the rest of a transmission from every start phase (${snrDb == null ? 'clean' : `${snrDb} dB SNR`})`, () => {
      const { pcm, keyed } = transmission(snrDb);
      // A start on the first key-down loses only the first mark to the 200 ms warm-up.
      expect(decodeFrom(pcm, 0)).toMatch(/^.Q TEST DE SP0ATS$/);
      // Starts through the first 40 % of the keying (before "DE") all end in "DE SP0ATS".
      const failed = [];
      for (let k = 0; k <= 9; k++) {
        const text = decodeFrom(pcm, Math.round((keyed * k) / 24));
        if (!text.endsWith('DE SP0ATS')) failed.push(`${k}: ${JSON.stringify(text)}`);
      }
      expect(failed).toEqual([]);
    });
  }
});
