// The fake microphone for the remote bridge specs. Chromium's default fake
// capture device beeps briefly and is silent in between, so a level meter
// can read "silence" and a guest's audioLevel can read 0 at the moment it is
// sampled. This writes a steady tone that Chromium loops instead
// (--use-file-for-fake-audio-capture): 440 Hz at −12 dBFS peak (never "silent"
// at −60, never "clipping" at −1), 2 s of 48 kHz 16-bit mono PCM, an exact
// number of cycles so the loop has no click.
import { renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const TONE_HZ = 440;
export const TONE_PEAK = 0.25; // −12.04 dBFS

export function toneWav({ hz = TONE_HZ, peak = TONE_PEAK, seconds = 2, rate = 48000 } = {}) {
  const samples = rate * seconds;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16); // PCM header size
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28); // bytes per second
  wav.writeUInt16LE(2, 32); // block align
  wav.writeUInt16LE(16, 34); // bits per sample
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1) {
    wav.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * peak * 32767), 44 + i * 2);
  }
  return wav;
}

/** Writes the tone to the OS temp directory and returns its path (atomic: every Playwright worker loads the config). */
export function fakeAudioFile(dir = os.tmpdir()) {
  const file = path.join(dir, 'ats-mini-e2e-tone-440.wav');
  const partial = `${file}.${process.pid}.part`;
  writeFileSync(partial, toneWav());
  renameSync(partial, file);
  return file;
}
