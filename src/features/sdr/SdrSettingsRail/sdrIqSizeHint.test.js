// App code (not a port). The Recording section's IQ size hint ("About
// 4.8 MB/s at 2.4 MS/s.") is the bytes a second of the CHOSEN container
// takes from this receiver (sources/formats.js bytesPerFrame): 2 for the u8
// WAV, 4 for the 16-bit WAV and RF64 whatever the source sends, the source's
// own sample size for SigMF. A stored container the receiver's format does
// not offer (the u8 WAV with a 16-bit source) counts as that format's
// default, SigMF, as the profile sanitiser will make it.
import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sdrService from '@/sdr/SdrService';
import { RTLSDR_STATIC_CAPABILITIES } from '@/sdr/sources/rtlsdr/rtlsdrCapabilities';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import RecordingBody from './RecordingBody';

const mocks = vi.hoisted(() => ({ caps: null }));
vi.mock('../useSdrCapabilities', () => ({
  useSdrCapabilities: () => mocks.caps,
  default: () => mocks.caps,
}));

const saved = JSON.parse(JSON.stringify(sdrService.settings));

beforeEach(() => {
  act(() => {
    sdrService.settings.sampleRate = 2_400_000;
    sdrService.setRecordMode('iq');
  });
});

afterEach(() => {
  sdrService.settings = JSON.parse(JSON.stringify(saved));
  vi.restoreAllMocks();
});

function hintFor(sampleFormat, iqFormat) {
  mocks.caps = { ...RTLSDR_STATIC_CAPABILITIES, sampleFormat };
  act(() => {
    sdrService.settings.iqFormat = iqFormat;
  });
  const { unmount } = renderWithDevice(<RecordingBody />, { wrapper: SdrProvider });
  const text = screen.getByText(/^About [\d.]+ MB\/s at 2\.4 MS\/s\.$/).textContent;
  unmount();
  return text;
}

describe('the IQ size hint follows the chosen container', () => {
  it.each([
    ['cu8', 'wav-u8', '4.8'],
    ['cu8', 'wav-s16', '9.6'],
    ['cu8', 'rf64', '9.6'],
    ['cu8', 'sigmf', '4.8'],
    ['cs16', 'sigmf', '9.6'],
    ['cs16', 'wav-u8', '9.6'], // not offered: SigMF, the cs16 default
    ['cf32', 'sigmf', '19.2'],
    ['cf32', 'rf64', '9.6'],
  ])('%s into %s: %s MB/s', (sampleFormat, iqFormat, mb) => {
    expect(hintFor(sampleFormat, iqFormat)).toBe(`About ${mb} MB/s at 2.4 MS/s.`);
  });
});
