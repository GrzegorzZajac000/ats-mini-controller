// App code (not a port). The RTTY decoder adapter: 45.45 Bd / 170 Hz FSK at 48 kHz in VFO-loop blocks decodes to
// rows; the settings (baud, shift, centre, reverse) reach the decoder at
// start and later; rows carry the stream time.
import { describe, expect, it } from 'vitest';
import { createDecoder } from '@/sdr/decoders/rtty/decoder.js';
import { AUDIO_RATE, STREAM_START, cut, feed, rttyAudio } from './helpers/decoderAudio.js';

const MSG = 'CQ CQ DE SP5XYZ PSE K';
const make = (settings = {}) => createDecoder({ rateHz: AUDIO_RATE, settings: { freqHz: 14_083_000, ...settings }, now: () => 1 });
const texts = d => d.snapshot()?.list.rows.map(r => r.text).join(' ') ?? '';

describe('the RTTY adapter', () => {
  it('decodes 45.45 Bd / 170 Hz at the default centre, rows stamped with the stream time', () => {
    const d = make();
    feed(d, cut(rttyAudio(MSG)));
    expect(texts(d)).toBe(MSG);
    const row = d.snapshot().list.rows[0];
    expect(row.freqHz).toBe(14_083_000);
    expect(row.atMs).toBeGreaterThan(STREAM_START);
    expect(d.stats().messages).toBeGreaterThanOrEqual(1);
  });

  it('decodes at 10 dB SNR', () => {
    const d = make();
    feed(d, cut(rttyAudio(MSG, { snrDb: 10 })));
    expect(texts(d)).toBe(MSG);
  });

  it.each([
    [{ baud: 50 }, { baud: 50 }],
    [{ baud: 75, shiftHz: 850, centreHz: 1500 }, { baud: 75, shift: 850, centerFreq: 1500 }],
    [{ shiftHz: 425 }, { shift: 425 }],
    [{ reverse: true }, { reverse: true }],
  ])('settings %o at start and through setSettings', (settings, signal) => {
    const audio = cut(rttyAudio(MSG, signal));
    const atStart = make(settings);
    feed(atStart, audio);
    expect(texts(atStart)).toBe(MSG);
    const later = make();
    later.setSettings(settings);
    feed(later, audio);
    expect(texts(later)).toBe(MSG);
  });

  it('a mismatched setting decodes nothing like it (positive control for the settings tests)', () => {
    const d = make({ reverse: true });
    feed(d, cut(rttyAudio(MSG)));
    expect(texts(d)).not.toBe(MSG);
  });
});

// Amateur RTTY puts mark on the HIGHER RF frequency
// (the fsk2 does too), so a USB VFO hears mark as the higher audio tone and
// an LSB VFO as the lower one (the ATS decoder's own convention). The host
// passes the VFO's mode as `vfoMode`; `reverse` means "the signal is the
// other way round" on either sideband, so neither needs flipping by hand.
describe('the sideband (vfoMode)', () => {
  const markHigh = cut(rttyAudio(MSG, { reverse: true }));
  const markLow = cut(rttyAudio(MSG));

  it('USB: mark-high audio decodes with the default reverse; LSB: mark-low audio does', () => {
    const usb = make({ vfoMode: 'usb' });
    feed(usb, markHigh);
    expect(texts(usb)).toBe(MSG);
    const lsb = make({ vfoMode: 'lsb' });
    feed(lsb, markLow);
    expect(texts(lsb)).toBe(MSG);
  });

  it('reverse flips it on either sideband; a mode change through setSettings follows', () => {
    const usbRev = make({ vfoMode: 'usb', reverse: true });
    feed(usbRev, markLow);
    expect(texts(usbRev)).toBe(MSG);
    const later = make({ vfoMode: 'lsb' });
    later.setSettings({ vfoMode: 'usb' });
    feed(later, markHigh);
    expect(texts(later)).toBe(MSG);
    // Positive control: USB with the default on mark-low audio is wrong.
    const wrong = make({ vfoMode: 'usb' });
    feed(wrong, markLow);
    expect(texts(wrong)).not.toBe(MSG);
  });
});
