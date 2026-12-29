// Generate sample WAV files for manual browser testing (play them from a
// phone/second device into the microphone/USB audio input while the
// Decoder panel is open — no antenna needed).
//
//   node scripts/decoder-tests/make-samples.mjs
//
// Output: scripts/decoder-tests/samples/*.wav (48 kHz mono 16-bit).

import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { writeWav } from './lib/wav.mjs';
import { encodeCw } from './lib/cwEncode.mjs';
import { encodeRtty } from './lib/rttyEncode.mjs';
import { encodeSstv } from './lib/sstvEncode.mjs';
import { synthesizeFt8 } from './lib/ft8Encode.mjs';
import { messageToTones } from '../../src/decoders/ft8/encode.js';
import { makeTestPattern } from './test-sstv.mjs';
import { pad, addNoise, normalize } from './lib/gen.mjs';

const RATE = 48000;
const dir = join(dirname(fileURLToPath(import.meta.url)), 'samples');
mkdirSync(dir, { recursive: true });

function save(name, samples) {
  writeWav(join(dir, name), normalize(samples, 0.85), RATE);
  console.log(`${name} — ${(samples.length / RATE).toFixed(1)} s`);
}

// CW
save('cw-20wpm-700hz.wav',
  pad(encodeCw('CQ CQ DE SP5XYZ SP5XYZ K', { sampleRate: RATE, wpm: 20, pitch: 700 }), RATE, 1, 1));
save('cw-25wpm-700hz-noisy.wav',
  addNoise(pad(encodeCw('THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG', { sampleRate: RATE, wpm: 25, pitch: 700 }), RATE, 1, 1), 10));

// RTTY (2125/2295 Hz — the classic HF pair; decoder default center 2210 Hz)
save('rtty-4545bd-170hz.wav',
  pad(encodeRtty('CQ CQ DE SP5XYZ SP5XYZ PSE K\nRYRYRY 599 TEST', { sampleRate: RATE, centerFreq: 2210 }), RATE, 1, 1));

// SSTV
save('sstv-martin-m1.wav',
  pad(encodeSstv(makeTestPattern(320, 256), { sampleRate: RATE, modeKey: 'MARTIN_M1' }), RATE, 1, 1));
save('sstv-scottie-s1.wav',
  pad(encodeSstv(makeTestPattern(320, 256), { sampleRate: RATE, modeKey: 'SCOTTIE_S1' }), RATE, 1, 1));

// FT8 (one clean CQ + a two-signal slot)
save('ft8-cq.wav',
  pad(synthesizeFt8(messageToTones('CQ SP5XYZ KO02'), { sampleRate: RATE, baseFreq: 1200 }), RATE, 0.5, 1.5));
{
  const p1 = synthesizeFt8(messageToTones('CQ SP5XYZ KO02'), { sampleRate: RATE, baseFreq: 800, amplitude: 0.5 });
  const p2 = synthesizeFt8(messageToTones('SP5XYZ DL1ABC JO62'), { sampleRate: RATE, baseFreq: 1900, amplitude: 0.35 });
  const total = new Float32Array(RATE * 15);
  const o1 = Math.round(0.3 * RATE);
  const o2 = Math.round(0.9 * RATE);
  for (let i = 0; i < p1.length; i++) total[o1 + i] += p1[i];
  for (let i = 0; i < p2.length; i++) total[o2 + i] += p2[i];
  save('ft8-two-signals-noisy.wav', addNoise(total, 16, 11));
}

console.log(`\nSamples written to ${dir}`);
