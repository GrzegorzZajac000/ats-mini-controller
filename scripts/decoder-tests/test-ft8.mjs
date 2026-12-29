// FT8 verification: pack -> unpack round trips, LDPC/CRC self-checks, and
// full encoder -> PCM -> decoder round trips (incl. noise and multi-signal).

import { packMessage, unpackMessage } from '../../src/decoders/ft8/message.js';
import { payloadToTones, messageToTones } from '../../src/decoders/ft8/encode.js';
import { addCrc, computeCrc, extractCrc } from '../../src/decoders/ft8/crc.js';
import { encode174, ldpcCheck, bpDecode } from '../../src/decoders/ft8/ldpc.js';
import { decodeFt8 } from '../../src/decoders/ft8/decode.js';
import { synthesizeFt8 } from './lib/ft8Encode.mjs';
import { addNoise, pad, mulberry32 } from './lib/gen.mjs';

const RATE = 12000;

function packRoundTrip(name, text, expected = text) {
  const payload = packMessage(text);
  if (!payload) return { name, required: true, pass: false, detail: 'pack failed' };
  const msg = unpackMessage(payload);
  const pass = msg && msg.text === expected;
  return {
    name,
    required: true,
    pass,
    detail: pass ? `ok (${msg.type})` : `expected "${expected}" got "${msg?.text}"`,
  };
}

function ldpcSelfCheck() {
  // encode174 output must satisfy every parity check, bit-exactly
  const payload = packMessage('CQ SP5XYZ KO02');
  const a91 = addCrc(payload);
  const codeword = encode174(a91);
  const bits = new Uint8Array(174);
  for (let i = 0; i < 174; i++) bits[i] = (codeword[i >> 3] >> (7 - (i & 7))) & 1;
  const errors = ldpcCheck(bits);

  // CRC extract must match compute
  const crcOk = extractCrc(a91) === (() => {
    const c = a91.slice();
    c[9] &= 0xf8;
    c[10] = 0;
    c[11] = 0;
    return computeCrc(c, 96 - 14);
  })();

  // BP decoder must recover the codeword from clean LLRs with a few flips
  const llr = new Float32Array(174);
  for (let i = 0; i < 174; i++) llr[i] = bits[i] ? 4 : -4;
  const rng = mulberry32(99);
  for (let f = 0; f < 12; f++) {
    const i = Math.floor(rng() * 174);
    llr[i] = -llr[i]; // flip 12 random bits hard
  }
  const { plain, errors: bpErrors } = bpDecode(llr, 30);
  let same = bpErrors === 0;
  if (same) for (let i = 0; i < 174; i++) if (plain[i] !== bits[i]) { same = false; break; }

  return [
    { name: 'FT8 LDPC encode parity self-check', required: true, pass: errors === 0, detail: `${errors} failed checks` },
    { name: 'FT8 CRC extract/compute agreement', required: true, pass: crcOk, detail: crcOk ? 'ok' : 'mismatch' },
    { name: 'FT8 BP decode corrects 12 flipped bits', required: true, pass: same, detail: same ? 'ok' : `errors=${bpErrors}` },
  ];
}

function rfRoundTrip(name, text, { snrDb = null, baseFreq = 1200, dt = 0.5, required = true, seed = 5 } = {}) {
  const tones = messageToTones(text);
  if (!tones) return { name, required, pass: false, detail: 'encode failed' };
  let pcm = synthesizeFt8(tones, { sampleRate: RATE, baseFreq });
  pcm = pad(pcm, RATE, dt, 15 - dt - 12.64 > 0 ? 15 - dt - 12.64 : 0.2);
  if (snrDb != null) pcm = addNoise(pcm, snrDb, seed);
  const results = decodeFt8(pcm, RATE);
  const hit = results.find(r => r.text === text.toUpperCase());
  const pass = Boolean(hit);
  return {
    name,
    required,
    pass,
    detail: pass
      ? `ok (score ${hit.score.toFixed(1)}, f=${hit.freqHz.toFixed(0)} Hz, dt=${hit.dtSec.toFixed(2)} s)`
      : `not decoded (${results.length} other decode(s): ${results.map(r => r.text).join(' | ') || 'none'})`,
  };
}

function multiSignal() {
  // Two overlapping transmissions at different audio frequencies
  const t1 = messageToTones('CQ SP5XYZ KO02');
  const t2 = messageToTones('SP5XYZ DL1ABC JO62');
  const p1 = synthesizeFt8(t1, { sampleRate: RATE, baseFreq: 800, amplitude: 0.4 });
  const p2 = synthesizeFt8(t2, { sampleRate: RATE, baseFreq: 1900, amplitude: 0.3 });
  const total = new Float32Array(RATE * 15);
  const off1 = Math.round(0.3 * RATE);
  const off2 = Math.round(0.9 * RATE);
  for (let i = 0; i < p1.length; i++) total[off1 + i] += p1[i];
  for (let i = 0; i < p2.length; i++) total[off2 + i] += p2[i];
  const noisy = addNoise(total, 16, 11);
  const results = decodeFt8(noisy, RATE);
  const hit1 = results.some(r => r.text === 'CQ SP5XYZ KO02');
  const hit2 = results.some(r => r.text === 'SP5XYZ DL1ABC JO62');
  const pass = hit1 && hit2;
  return {
    name: 'FT8 two overlapping signals @ 16 dB SNR',
    required: true,
    pass,
    detail: pass ? 'both decoded' : `got: ${results.map(r => r.text).join(' | ') || 'none'}`,
  };
}

export default async function run() {
  const results = [];

  // Message codec round trips (no RF)
  results.push(packRoundTrip('FT8 pack/unpack CQ + grid', 'CQ SP5XYZ KO02'));
  results.push(packRoundTrip('FT8 pack/unpack std reply', 'SP5XYZ DL1ABC JO62'));
  results.push(packRoundTrip('FT8 pack/unpack report', 'DL1ABC SP5XYZ -08'));
  results.push(packRoundTrip('FT8 pack/unpack R+report', 'SP5XYZ DL1ABC R+03'));
  results.push(packRoundTrip('FT8 pack/unpack RR73', 'DL1ABC SP5XYZ RR73'));
  results.push(packRoundTrip('FT8 pack/unpack 73', 'SP5XYZ DL1ABC 73'));
  results.push(packRoundTrip('FT8 pack/unpack /P suffix', 'CQ SP5XYZ/P KO02'));
  results.push(packRoundTrip('FT8 pack/unpack CQ modifier', 'CQ DX SP5XYZ KO02'));
  results.push(packRoundTrip('FT8 pack/unpack free text', 'TNX 73 GL'));

  // Coding-layer self-checks
  results.push(...ldpcSelfCheck());

  // Full RF round trips
  results.push(rfRoundTrip('FT8 RF round-trip clean', 'CQ SP5XYZ KO02'));
  results.push(rfRoundTrip('FT8 RF round-trip clean @ 400 Hz', 'SP5XYZ DL1ABC JO62', { baseFreq: 400 }));
  results.push(rfRoundTrip('FT8 RF round-trip clean @ 2500 Hz', 'DL1ABC SP5XYZ RR73', { baseFreq: 2500 }));
  results.push(rfRoundTrip('FT8 RF @ 10 dB SNR', 'CQ SP5XYZ KO02', { snrDb: 10 }));
  results.push(rfRoundTrip('FT8 RF @ 5 dB SNR', 'CQ SP5XYZ KO02', { snrDb: 5 }));
  results.push(rfRoundTrip('FT8 RF @ 0 dB SNR', 'CQ SP5XYZ KO02', { snrDb: 0 }));
  for (const snr of [-3, -6, -9, -12]) {
    results.push(rfRoundTrip(`FT8 RF @ ${snr} dB SNR (informational)`, 'CQ SP5XYZ KO02', { snrDb: snr, required: false }));
  }
  results.push(multiSignal());

  return results;
}
