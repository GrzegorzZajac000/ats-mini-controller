/* Contract (a manual Chrome test, 2026-10-16): every
 * non-obvious rail setting in Source, Radio, Audio, Display and Recording
 * carries an (i) tip with a short plain-language explanation, at most 40
 * words, in all four locales. The tip is the control's description,
 * so a screen reader hears it without opening anything, and it never shows
 * as a visible line (the help budgets stay). */
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { RTLSDR_STATIC_CAPABILITIES, rtlsdrCapabilities } from '@/sdr/sources/rtlsdr/rtlsdrCapabilities';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import AudioBody from './AudioBody';
import DisplayBody from './DisplayBody';
import RadioBody from './RadioBody';
import RecordingBody from './RecordingBody';
import SourceBody from './SourceBody';

const mocks = vi.hoisted(() => ({ caps: null }));
vi.mock('../useSdrCapabilities', () => ({
  useSdrCapabilities: () => mocks.caps,
  default: () => mocks.caps,
}));

const LOCALES = ['en', 'pl', 'de', 'it'];
const load = async (locale, ns) => (await import(`@/i18n/messages/${locale}/${ns}.json`)).default;
const at = (obj, key) => key.split('.').reduce((o, k) => o?.[k], obj);
const words = text => text.trim().split(/\s+/).filter(Boolean).length;

// [namespace, message key, row id] for each new tip.
const SOURCE = [
  ['SdrSource', 'sampleRate.tip', 'sdr-sample-rate'],
  ['SdrSource', 'decimation.tip', 'sdr-decimation'],
  ['SdrSource', 'gain.tip', 'sdr-gain'],
  ['SdrSource', 'advanced.lnaTip', 'sdr-stage-lna'],
  ['SdrSource', 'advanced.mixerTip', 'sdr-stage-mixer'],
  ['SdrSource', 'advanced.vgaTip', 'sdr-stage-vga'],
  ['SdrSource', 'correction.tip', 'sdr-correction'],
  ['SdrSource', 'dcTip', 'sdr-dc'],
  ['SdrSource', 'iqTip', 'sdr-iq'],
  ['SdrSource', 'swapTip', 'sdr-swap'],
];
const RADIO = [
  ['SdrRadio', 'hp.tip', 'sdr-radio-highpass'],
  ['SdrRadio', 'agc.tip', 'sdr-radio-agc'],
  ['SdrRadio', 'custom.thresholdTip', 'sdr-radio-threshold'],
  ['SdrRadio', 'custom.decayTip', 'sdr-radio-decay'],
  ['SdrRadio', 'custom.hangTip', 'sdr-radio-hang'],
  ['SdrRadio', 'manual.tip', 'sdr-radio-manual'],
];
const AUDIO = [
  ['SdrAudio', 'bass.tip', 'sdr-audio-bass'],
  ['SdrAudio', 'treble.tip', 'sdr-audio-treble'],
];
const DISPLAY = [
  ['SdrDisplay', 'fft.tip', 'sdr-display-fft'],
  ['SdrDisplay', 'window.tip', 'sdr-display-window'],
  ['SdrDisplay', 'avg.tip', 'sdr-display-avg'],
  ['SdrDisplay', 'fps.tip', 'sdr-display-fps'],
  ['SdrDisplay', 'peak.tip', 'sdr-display-peak'],
  ['SdrDisplay', 'min.tip', 'sdr-display-min'],
  ['SdrDisplay', 'waterfall.tip', 'sdr-display-waterfall'],
  ['SdrDisplay', 'time.tip', 'sdr-display-time'],
  ['SdrDisplay', 'height.tip', 'sdr-display-height'],
  ['SdrDisplay', 'band.tip', 'sdr-display-band'],
  ['SdrDisplay', 'region.tip', 'sdr-display-region'],
  ['SdrDisplay', 'bookmarks.tip', 'sdr-display-bookmarks'],
];
const RECORDING = [
  ['SdrRecording', 'mode.tip', 'sdr-rec-mode'],
  ['SdrRecording', 'audio.tip', 'sdr-rec-audio'],
  ['SdrRecording', 'folder.tip', 'sdr-rec-folder'],
  ['SdrRecording', 'stop.tip', 'sdr-rec-stop'],
];
const ALL = [...SOURCE, ...RADIO, ...AUDIO, ...DISPLAY, ...RECORDING];

const V4 = { label: 'Blog V4', manufacturer: 'RTLSDRBlog', tuner: 'R828D', serialNumber: '00000001', vendorId: 0x0bda, productId: 0x2838 };
const R820T = { label: 'RTL2838UHIDIR', manufacturer: 'Realtek', tuner: 'R820T', serialNumber: '00000001', vendorId: 0x0bda, productId: 0x2838 };
const STICK = { getSampleRate: () => 2400000, isBiasTeeEnabled: () => false, getDevice: () => null };
const saved = {
  status: sdrService.status,
  error: sdrService.error,
  deviceInfo: sdrService.deviceInfo,
  radio: sdrService.radio,
  settings: { ...sdrService.settings },
  vfos: sdrService.vfos.map(v => ({ ...v })),
};

beforeEach(() => {
  mocks.caps = RTLSDR_STATIC_CAPABILITIES;
});
afterEach(() => {
  Object.assign(sdrService, saved, { settings: { ...saved.settings }, vfos: saved.vfos.map(v => ({ ...v })) });
  vi.restoreAllMocks();
});

const render = body => renderWithDevice(body, { wrapper: SdrProvider });

/** The row's tip holds the en text, is the description of the control it explains, has its (i), and is not a visible line. */
async function expectTip([ns, key, id]) {
  const text = at(await load('en', ns), key);
  expect(text, `${ns}.${key}`).toEqual(expect.any(String));
  const tip = document.getElementById(`${id}-tip`);
  expect(tip, `${id}: no tip`).not.toBeNull();
  expect(tip, id).toHaveTextContent(text);
  expect(tip.closest('[data-rail-help]'), id).toBeNull();
  const described = document.querySelector(`[aria-describedby~="${id}-tip"]`);
  expect(described, `${id}: the control is not described by its tip`).not.toBeNull();
  expect(described.getAttribute('aria-describedby').split(/\s+/)).toContain(`${id}-tip`);
  expect(document.querySelector(`button[aria-controls="${id}-tip-pop"]`), `${id}: no (i)`).not.toBeNull();
}

describe('rail tips: every non-obvious setting has one', () => {
  it('Source', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: R820T, radio: STICK });
    mocks.caps = rtlsdrCapabilities(R820T, { hfMode: 'auto', converterOffsetMhz: 0 });
    act(() => { sdrService.settings.gainMode = 'manual'; });
    render(<SourceBody />);
    // The stages' tips are in their dialog.
    fireEvent.click(screen.getByRole('button', { name: /^Gain stages…/ }));
    for (const row of SOURCE) await expectTip(row);
  });

  it('Source on a TCXO stick: the correction tip keeps its TCXO sentence', async () => {
    const en = await load('en', 'SdrSource');
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: V4, radio: STICK });
    mocks.caps = rtlsdrCapabilities(V4, { hfMode: 'auto', converterOffsetMhz: 0 });
    render(<SourceBody />);
    const tip = document.getElementById('sdr-correction-tip');
    expect(tip).toHaveTextContent(en.correction.tip);
    expect(tip).toHaveTextContent(en.correction.tcxoNote);
  });

  it('Source without the unstable-rate note still explains the sample rate', async () => {
    const en = await load('en', 'SdrSource');
    mocks.caps = { ...RTLSDR_STATIC_CAPABILITIES, unstableAboveHz: null };
    render(<SourceBody />);
    expect(document.getElementById('sdr-sample-rate-tip')).toHaveTextContent(en.sampleRate.tip);
  });

  it('Radio (NFM, the custom AGC open)', async () => {
    act(() => sdrService.setVfoMode(sdrService.activeVfoId, 'nfm'));
    render(<RadioBody />);
    fireEvent.click(screen.getByRole('button', { name: 'Custom AGC' }));
    for (const row of RADIO) await expectTip(row);
  });

  it('Audio', async () => {
    render(<AudioBody />);
    for (const row of AUDIO) await expectTip(row);
  });

  it('Display', async () => {
    render(<DisplayBody />);
    for (const row of DISPLAY) await expectTip(row);
  });

  it('Recording (both kinds recorded)', async () => {
    act(() => sdrService.setRecordMode('both'));
    render(<RecordingBody />);
    for (const row of RECORDING) await expectTip(row);
  });
});

describe('rail tips: copy', () => {
  it.each(LOCALES)('%s: every new tip exists, is at most 40 words and is not left in English', async locale => {
    for (const [ns, key] of ALL) {
      const text = at(await load(locale, ns), key);
      expect(typeof text, `${locale} ${ns}.${key}`).toBe('string');
      expect(words(text), `${locale} ${ns}.${key}: ${text}`).toBeLessThanOrEqual(40);
      if (locale !== 'en') expect(text, `${locale} ${ns}.${key}`).not.toBe(at(await load('en', ns), key));
    }
  });

  it('Polish names the device "odbiornik", never "stick"', async () => {
    for (const [ns, key] of ALL) {
      expect(at(await load('pl', ns), key), `${ns}.${key}`).not.toMatch(/stick/i);
    }
  });

  it('German names the device "Empfänger", never "Stick"', async () => {
    for (const [ns, key] of ALL) {
      expect(at(await load('de', ns), key), `${ns}.${key}`).not.toMatch(/stick/i);
    }
  });
});
