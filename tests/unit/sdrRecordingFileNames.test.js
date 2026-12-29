import { describe, expect, it } from 'vitest';
import {
  MAX_NAME_TRIES,
  captureExtensions,
  planFileNames,
  suffixedBase,
} from '@/sdr/recording/fileNames';

// The one place the recording engine and the Recording section's preview
// learn which files a capture writes: they used to disagree (the preview
// said .rf64, the engine wrote .wav).

describe('captureExtensions', () => {
  it('writes WAV for audio and for every WAV-family IQ format, RF64 included', () => {
    expect(captureExtensions('audio')).toEqual(['wav']);
    expect(captureExtensions('iq', 'wav-u8')).toEqual(['wav']);
    expect(captureExtensions('iq', 'wav-s16')).toEqual(['wav']);
    // RF64 keeps .wav: players that read RF64 look for it there.
    expect(captureExtensions('iq', 'rf64')).toEqual(['wav']);
  });

  it('writes SigMF as a data + meta pair, data first', () => {
    expect(captureExtensions('iq', 'sigmf')).toEqual(['sigmf-data', 'sigmf-meta']);
  });
});

describe('suffixedBase', () => {
  it('numbers a taken name from (2), up to the cap', () => {
    expect(suffixedBase('cap', 1)).toBe('cap');
    expect(suffixedBase('cap', 2)).toBe('cap (2)');
    expect(suffixedBase('cap', MAX_NAME_TRIES)).toBe('cap (99)');
  });
});

describe('planFileNames', () => {
  it('names every file a capture writes into an empty folder, in the engine\'s order', () => {
    expect(planFileNames('cap', { recordMode: 'audio', iqFormat: 'rf64' })).toEqual(['cap.wav']);
    expect(planFileNames('cap', { recordMode: 'iq', iqFormat: 'rf64' })).toEqual(['cap.wav']);
    expect(planFileNames('cap', { recordMode: 'iq', iqFormat: 'sigmf' })).toEqual(['cap.sigmf-data', 'cap.sigmf-meta']);
    // Audio and WAV IQ share a name and an extension: the IQ file moves on.
    expect(planFileNames('cap', { recordMode: 'both', iqFormat: 'wav-u8' })).toEqual(['cap.wav', 'cap (2).wav']);
    expect(planFileNames('cap', { recordMode: 'both', iqFormat: 'sigmf' }))
      .toEqual(['cap.wav', 'cap.sigmf-data', 'cap.sigmf-meta']);
  });
});
