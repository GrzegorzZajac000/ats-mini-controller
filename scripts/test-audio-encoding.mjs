// Verifies the exact browser encoding code path (src/functions/audioEncoding.js)
// without hardware: generates sine-wave PCM, runs it chunked through the
// MP3 (lamejs) and WAV encoders, and sanity-checks the output bytes.
//
// Run from the repo root:  node scripts/test-audio-encoding.mjs

import { createEncoder, buildRecordingFilename } from '../src/functions/audioEncoding.js';

const SAMPLE_RATE = 48000;
const DURATION_S = 3;
const CHUNK = 4096; // same chunk size the AudioWorklet posts

let failures = 0;
const check = (label, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ` (${detail})` : ''}`);
  if (!cond) failures++;
};

const sine = (freq, phase = 0) => {
  const n = SAMPLE_RATE * DURATION_S;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = 0.6 * Math.sin(2 * Math.PI * freq * i / SAMPLE_RATE + phase);
  return out;
};

const runEncoder = async (format, channels) => {
  const enc = await createEncoder(format, { channels, sampleRate: SAMPLE_RATE });
  const ch0 = sine(440);
  const ch1 = channels === 2 ? sine(880) : null;
  for (let off = 0; off < ch0.length; off += CHUNK) {
    const slice0 = ch0.subarray(off, off + CHUNK);
    enc.encode(channels === 2 ? [slice0, ch1.subarray(off, off + CHUNK)] : [slice0]);
  }
  const { parts, byteLength } = enc.finish();
  // Assemble exactly like `new Blob(parts)` would.
  const buf = Buffer.concat(parts.map(p => Buffer.from(p.buffer ?? p, p.byteOffset ?? 0, p.byteLength ?? p.length)));
  check(`${format} ${channels}ch: reported byteLength matches assembled bytes`, buf.length === byteLength, `${buf.length}`);
  return buf;
};

// --- MP3 ---
for (const channels of [1, 2]) {
  const buf = await runEncoder('mp3', channels);
  // MPEG frame sync: 11 set bits; lamejs emits MPEG-1 Layer III (0xFF 0xFA/0xFB).
  check(`mp3 ${channels}ch: frame sync at byte 0`, buf[0] === 0xff && (buf[1] & 0xf6) === 0xf2, `0x${buf[0].toString(16)} 0x${buf[1].toString(16)}`);
  const versionBits = (buf[1] >> 3) & 0x03; // 3 = MPEG-1
  const layerBits = (buf[1] >> 1) & 0x03; // 1 = Layer III
  check(`mp3 ${channels}ch: MPEG-1 Layer III header`, versionBits === 3 && layerBits === 1);
  const srBits = (buf[2] >> 2) & 0x03; // MPEG-1: 0=44100 1=48000
  check(`mp3 ${channels}ch: 48 kHz sample-rate field`, srBits === 1, `bits=${srBits}`);
  const bitrateBits = (buf[2] >> 4) & 0x0f; // MPEG-1 L3: 9 = 128 kbps
  check(`mp3 ${channels}ch: 128 kbps bitrate field`, bitrateBits === 9, `bits=${bitrateBits}`);
  const expected = DURATION_S * 128000 / 8; // 48 000 bytes for 3 s CBR
  const ratio = buf.length / expected;
  check(`mp3 ${channels}ch: plausible size`, ratio > 0.8 && ratio < 1.2, `${buf.length} bytes vs ~${expected}`);
}

// --- WAV ---
for (const channels of [1, 2]) {
  const buf = await runEncoder('wav', channels);
  check(`wav ${channels}ch: RIFF/WAVE magic`, buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE');
  check(`wav ${channels}ch: RIFF size field`, buf.readUInt32LE(4) === buf.length - 8);
  check(`wav ${channels}ch: PCM fmt, channels, rate`,
    buf.readUInt16LE(20) === 1 && buf.readUInt16LE(22) === channels && buf.readUInt32LE(24) === SAMPLE_RATE);
  const expectedData = SAMPLE_RATE * DURATION_S * channels * 2;
  check(`wav ${channels}ch: data chunk size exact`, buf.readUInt32LE(40) === expectedData && buf.length === 44 + expectedData, `${buf.length} bytes`);
  // First non-zero sample of a 440 Hz 0.6-amplitude sine should be small and positive.
  const s1 = buf.readInt16LE(44 + channels * 2); // sample index 1, channel 0
  const expectS1 = Math.round(0.6 * Math.sin(2 * Math.PI * 440 / SAMPLE_RATE) * 0x7fff);
  check(`wav ${channels}ch: PCM content matches sine`, Math.abs(s1 - expectS1) <= 1, `${s1} vs ${expectS1}`);
}

// --- Filename builder ---
const at = new Date('2026-07-23T14:05:30.123Z');
const name1 = buildRecordingFilename({ frequencyHz: 9420000, mode: 'AM' }, 'mp3', at);
check('filename AM', name1 === '9420kHz_AM_2026-07-23T14-05-30Z.mp3', name1);
const name2 = buildRecordingFilename({ frequencyHz: 93300000, mode: 'FM' }, 'wav', at);
check('filename FM', name2 === '93.30MHz_FM_2026-07-23T14-05-30Z.wav', name2);
const name3 = buildRecordingFilename({ frequencyHz: 7038500, mode: 'LSB' }, 'mp3', at);
check('filename SSB', name3 === '7038.500kHz_LSB_2026-07-23T14-05-30Z.mp3', name3);
const name4 = buildRecordingFilename(null, 'mp3', at);
check('filename fallback', name4 === 'recording_2026-07-23T14-05-30Z.mp3', name4);

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
