// CW decoder verification: encode text -> keyed tone -> decode -> compare.

import CwDecoder from '../../src/decoders/CwDecoder.js';
import { encodeCw } from './lib/cwEncode.mjs';
import { addNoise, pad } from './lib/gen.mjs';

const RATE = 12000;

function decode(samples, pitch) {
  const dec = new CwDecoder({ sampleRate: RATE, pitch });
  let text = '';
  // Feed in odd-sized chunks to exercise the streaming path
  const chunk = 1000;
  for (let i = 0; i < samples.length; i += chunk) {
    text += dec.process(samples.subarray(i, Math.min(i + chunk, samples.length)));
  }
  text += dec.flush();
  return { text: text.trim(), wpm: dec.wpm };
}

function runCase(name, text, { wpm, pitch, snrDb = null, required = true, seed = 42 }) {
  let pcm = encodeCw(text, { sampleRate: RATE, wpm, pitch });
  pcm = pad(pcm, RATE, 0.5, 0.5);
  if (snrDb != null) pcm = addNoise(pcm, snrDb, seed);
  const { text: decoded, wpm: estWpm } = decode(pcm, pitch);
  const pass = decoded === text.toUpperCase();
  return {
    name,
    required,
    pass,
    detail: pass
      ? `ok (est ${estWpm} WPM)`
      : `expected "${text.toUpperCase()}" got "${decoded}" (est ${estWpm} WPM)`,
  };
}

export default async function run() {
  const results = [];
  const msg = 'CQ CQ DE SP5XYZ SP5XYZ K';

  results.push(runCase('CW 20 WPM / 700 Hz clean', msg, { wpm: 20, pitch: 700 }));
  results.push(runCase('CW 12 WPM / 600 Hz clean', msg, { wpm: 12, pitch: 600 }));
  results.push(runCase('CW 35 WPM / 800 Hz clean', msg, { wpm: 35, pitch: 800 }));
  results.push(runCase('CW punctuation clean', 'TEST 599 5NN = UR RST 599 ?', { wpm: 25, pitch: 700 }));
  results.push(runCase('CW 20 WPM @ 20 dB SNR', msg, { wpm: 20, pitch: 700, snrDb: 20 }));
  results.push(runCase('CW 20 WPM @ 10 dB SNR', msg, { wpm: 20, pitch: 700, snrDb: 10 }));

  // Informational: find the SNR floor (full-band SNR, see lib/gen.mjs)
  for (const snr of [6, 3, 0, -3, -6, -9]) {
    results.push(runCase(`CW 20 WPM @ ${snr} dB SNR (informational)`, msg, {
      wpm: 20, pitch: 700, snrDb: snr, required: false,
    }));
  }
  return results;
}
