// RTTY decoder verification: encode text -> FSK -> decode -> compare.

import RttyDecoder from '../../src/decoders/RttyDecoder.js';
import { encodeRtty } from './lib/rttyEncode.mjs';
import { addNoise, pad } from './lib/gen.mjs';

const RATE = 12000;

function decode(samples, options) {
  const dec = new RttyDecoder({ sampleRate: RATE, ...options });
  let text = '';
  const chunk = 1111;
  for (let i = 0; i < samples.length; i += chunk) {
    text += dec.process(samples.subarray(i, Math.min(i + chunk, samples.length)));
  }
  return text.trim();
}

function runCase(name, text, { baud = 45.45, shift = 170, centerFreq = 1000, reverse = false, snrDb = null, required = true, seed = 7 }) {
  let pcm = encodeRtty(text, { sampleRate: RATE, baud, shift, centerFreq, reverse });
  pcm = pad(pcm, RATE, 0.5, 0.3);
  if (snrDb != null) pcm = addNoise(pcm, snrDb, seed);
  const decoded = decode(pcm, { baud, shift, centerFreq, reverse });
  const expected = text.toUpperCase();
  const pass = decoded === expected;
  return {
    name,
    required,
    pass,
    detail: pass ? 'ok' : `expected "${expected}" got "${decoded}"`,
  };
}

export default async function run() {
  const results = [];
  const msg = 'CQ CQ DE SP5XYZ SP5XYZ PSE K';

  results.push(runCase('RTTY 45.45Bd/170Hz clean', msg, {}));
  results.push(runCase('RTTY figures/letters clean', 'RYRY 599 QTH WARSAW TEMP -3, HI!', {}));
  results.push(runCase('RTTY 50Bd/170Hz clean', msg, { baud: 50 }));
  results.push(runCase('RTTY 75Bd/170Hz clean', msg, { baud: 75 }));
  results.push(runCase('RTTY 45.45Bd/450Hz clean', msg, { shift: 450 }));
  results.push(runCase('RTTY 45.45Bd/850Hz clean', msg, { shift: 850, centerFreq: 1500 }));
  results.push(runCase('RTTY reverse clean', msg, { reverse: true }));
  results.push(runCase('RTTY 2125/2295 Hz pair clean', msg, { centerFreq: 2210 }));
  results.push(runCase('RTTY @ 20 dB SNR', msg, { snrDb: 20 }));
  results.push(runCase('RTTY @ 10 dB SNR', msg, { snrDb: 10 }));

  for (const snr of [6, 3, 0, -3]) {
    results.push(runCase(`RTTY @ ${snr} dB SNR (informational)`, msg, { snrDb: snr, required: false }));
  }
  return results;
}
