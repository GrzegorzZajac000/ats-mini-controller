// Minimal 16-bit PCM WAV writer/reader for the decoder test harness.

import { writeFileSync, readFileSync } from 'node:fs';

/**
 * Write a Float32Array as a mono 16-bit PCM WAV file.
 * @param {string} path Output file path
 * @param {Float32Array} samples PCM in [-1, 1]
 * @param {number} sampleRate Sample rate in Hz
 */
export function writeWav(path, samples, sampleRate) {
  const dataLength = samples.length * 2;
  const buf = Buffer.alloc(44 + dataLength);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataLength, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataLength, 40);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }
  writeFileSync(path, buf);
}

/**
 * Read a mono 16-bit PCM WAV file into a Float32Array.
 * @param {string} path Input file path
 * @returns {{samples: Float32Array, sampleRate: number}} Decoded audio
 */
export function readWav(path) {
  const buf = readFileSync(path);
  const sampleRate = buf.readUInt32LE(24);
  // Find the data chunk (skip any extra chunks)
  let offset = 12;
  while (offset < buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'data') {
      const n = size / 2;
      const samples = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        samples[i] = buf.readInt16LE(offset + 8 + i * 2) / 32768;
      }
      return { samples, sampleRate };
    }
    offset += 8 + size;
  }
  throw new Error(`No data chunk in ${path}`);
}
