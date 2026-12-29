/* Contract: a control whose hardware write the
 * stick refuses (a USB error rejects it) leaves no unhandled rejection. It
 * shows ONE polite toast naming the setting, also while a slider drag or a
 * repeated press keeps failing, and the control shows the value the service
 * really holds (the old one: SdrService.writeSetting puts it back). The same
 * for the strip's "Use {rate}", the calibration's Apply and the Output rows'
 * Stop and Play. */
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import RecordingsBody from '../SdrCenterColumn/RecordingsBody';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrStatusBar from '../SdrStatusBar/SdrStatusBar';
import SourceBody from './SourceBody';

const R820T = Object.freeze({ label: 'RTL2832U', manufacturer: '', tuner: 'R820T', serialNumber: '1', vendorId: 1, productId: 2 });
const POLITE = ['warning', 6000, null, { live: 'polite' }];
const CLEAN = { stats: null, streamHealth: { dropping: false, dropped: 0, pct: 0, lostPerSec: 0 } };
const DROPPING = { stats: null, streamHealth: { dropping: true, dropped: 0, pct: 50, lostPerSec: 1 } };

const refused = () => Promise.reject(Object.assign(new Error('USB transfer failed'), { name: 'NetworkError' }));

/** A running stick that refuses every write (a dead USB transfer). */
function deadStick() {
  return {
    getSampleRate: () => 2400000,
    getFrequency: () => 100000000,
    setSampleRate: vi.fn(refused),
    setGain: vi.fn(refused),
    setLNAGain: vi.fn(refused),
    setMixerGain: vi.fn(refused),
    setVGAGain: vi.fn(refused),
    setAgcMode: vi.fn(refused),
    setFrequencyCorrection: vi.fn(refused),
    setTunerBandwidth: vi.fn(refused),
    setFrequency: vi.fn(refused),
    setDirectSamplingMethod: vi.fn(async () => {}),
    isBiasTeeEnabled: () => false,
    getDevice: () => null,
  };
}

/** Let the rejected writes and their toasts settle. */
const settle = () => act(async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
});

describe('a refused setting', () => {
  const saved = {
    settings: JSON.parse(JSON.stringify(sdrService.settings)),
    radio: sdrService.radio,
    status: sdrService.status,
    error: sdrService.error,
    deviceInfo: sdrService.deviceInfo,
    captureCenterHz: sdrService.captureCenterHz,
    profileKey: sdrService.profileKey,
    recordings: sdrService.recordings,
  };
  let radio;
  beforeEach(() => {
    radio = deadStick();
    Object.assign(sdrService, {
      radio,
      status: SDR_STATUS.RUNNING,
      error: null,
      deviceInfo: { ...R820T },
      captureCenterHz: 100000000,
      profileKey: null,
    });
    Object.assign(sdrService.settings, {
      sampleRate: 2400000,
      decimation: 1,
      gainMode: 'manual',
      gain: 20.7,
      stageGain: { lna: 8, mixer: 6, vga: 7 },
      rtlAgc: false,
      ppm: 0,
      tunerBandwidth: 1500000,
      hfMode: 'auto',
      converterOffsetMhz: 0,
    });
  });
  afterEach(() => {
    act(() => eventBus.emit('sdrHealth', CLEAN));
    Object.assign(sdrService, { ...saved, settings: JSON.parse(JSON.stringify(saved.settings)) });
    vi.restoreAllMocks();
  });

  const source = () => renderWithDevice(<SourceBody />, { wrapper: SdrProvider });

  it.each([
    ['the sample rate', 'Could not change the sample rate.', () => {
      const select = screen.getByRole('combobox', { name: 'Sample rate' });
      fireEvent.change(select, { target: { value: '1024000' } });
      return () => expect(select).toHaveValue('2400000');
    }],
    ['the decimation', 'Could not change the decimation.', () => {
      vi.spyOn(sdrService, 'rebuildDecimator').mockRejectedValue(new Error('decimator build failed'));
      const select = screen.getByRole('combobox', { name: 'Decimation' });
      fireEvent.change(select, { target: { value: '4' } });
      return () => expect(select).toHaveValue('1');
    }],
    ['the gain mode', 'Could not change the gain.', () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Auto' }));
      return () => expect(screen.getByRole('radio', { name: 'Manual' })).toHaveAttribute('aria-checked', 'true');
    }],
    ['an advanced gain stage', 'Could not change the gain.', () => {
      fireEvent.click(screen.getByRole('button', { name: /^Gain stages…/ }));
      const lna = screen.getByRole('slider', { name: 'LNA' });
      fireEvent.change(lna, { target: { value: '12' } });
      return () => expect(lna).toHaveValue('8');
    }],
    ['the RTL AGC', 'Could not switch the RTL digital AGC.', () => {
      const agc = screen.getByRole('switch', { name: 'RTL digital AGC' });
      fireEvent.click(agc);
      return () => expect(agc).toHaveAttribute('aria-checked', 'false');
    }],
    ['the PPM correction', 'Could not change the PPM correction.', () => {
      const ppm = screen.getByRole('textbox', { name: 'Correction' });
      fireEvent.change(ppm, { target: { value: '12.5' } });
      fireEvent.blur(ppm);
      return () => expect(ppm).toHaveValue('0');
    }],
    ['the tuner bandwidth', 'Could not change the tuner bandwidth.', () => {
      const select = screen.getByRole('combobox', { name: 'Tuner bandwidth' });
      fireEvent.change(select, { target: { value: '0' } });
      return () => expect(select).toHaveValue('1500000');
    }],
    ['the converter offset', 'Could not apply the converter offset.', () => {
      const offset = screen.getByRole('textbox', { name: 'Converter offset' });
      fireEvent.change(offset, { target: { value: '-125' } });
      fireEvent.blur(offset);
      return () => expect(offset).toHaveValue('0.000');
    }],
  ])('%s: one polite toast, and the control shows what the service holds', async (_what, message, act_) => {
    const { control } = source();
    const check = act_();
    await settle();
    expect(control.toast.showToast.mock.calls).toEqual([[message, ...POLITE]]);
    check();
  });

  it('a gain drag the stick keeps refusing toasts once and ends on the value it holds', async () => {
    const { control } = source();
    const slider = screen.getByRole('slider', { name: 'Gain' });
    for (const value of ['21.5', '22.9', '25.4', '28', '30.1']) fireEvent.change(slider, { target: { value } });
    await settle();
    expect(radio.setGain).toHaveBeenCalledTimes(5);
    expect(control.toast.showToast.mock.calls).toEqual([['Could not change the gain.', ...POLITE]]);
    expect(slider).toHaveValue('20.7');
    expect(sdrService.settings.gain).toBe(20.7);
  });

  it('the strip\'s "Use {rate}" on a stick that refuses it toasts instead of rejecting', async () => {
    const { control } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrHealth', CLEAN));
    act(() => eventBus.emit('sdrHealth', DROPPING));
    const [, , , action] = control.toast.showToast.mock.calls.find(([text]) => /losing samples/.test(text));
    act(() => { action.onClick(); });
    await settle();
    expect(control.toast.showToast).toHaveBeenLastCalledWith('Could not change the sample rate.', ...POLITE);
    expect(sdrService.settings.sampleRate).toBe(2400000);
  });

  it('the calibration\'s Apply on a stick that refuses it toasts instead of rejecting', async () => {
    const { control } = source();
    fireEvent.click(screen.getByRole('button', { name: 'Calibrate' }));
    const fft = 8192;
    const rate = 2400000;
    const centerHz = 169650000;
    const db = new Float32Array(fft).fill(-110);
    const peak = ((centerHz + 140 - centerHz) * fft) / rate + fft / 2;
    for (let b = Math.floor(peak) - 12; b <= Math.ceil(peak) + 12; b++) db[b] = -110 + 60 * Math.exp(-(((b - peak) / 3) ** 2));
    act(() => eventBus.emit('sdrSpectrum', { db, sampleRate: rate, centerHz, fftSize: fft }));
    fireEvent.click(screen.getByRole('button', { name: 'Measure' }));
    fireEvent.click(screen.getByRole('button', { name: /^Apply −0\.8 ppm$/ }));
    await settle();
    expect(control.toast.showToast.mock.calls).toEqual([['Could not change the PPM correction.', ...POLITE]]);
    expect(sdrService.settings.ppm).toBe(0);
  });

  describe('the Output rows', () => {
    const rows = () => renderWithDevice(<RecordingsBody />, { wrapper: SdrProvider });

    it('a Stop that rejects toasts once instead of rejecting', async () => {
      sdrService.recordings = [];
      act(() => { sdrService.addRecording({ fileName: 'a.wav', format: 'Audio' }); });
      vi.spyOn(sdrService, 'stopRecording').mockImplementation(refused);
      const { control } = rows();
      const stop = screen.getByRole('button', { name: 'Stop' });
      fireEvent.click(stop);
      fireEvent.click(stop);
      await settle();
      expect(control.toast.showToast.mock.calls).toEqual([['Could not finish the recording.', ...POLITE]]);
    });

    // An IQ row no longer plays through the stick (the filter
    // measurement's 'busy' went with that path): it opens as the source,
    // and openIqFile answers 'busy' under the measurement (pinned in the service tests).
    it('an IQ row offers no Play: it opens as the source', () => {
      sdrService.recordings = [];
      act(() => {
        const entry = sdrService.addRecording({ fileName: 'c_iq.wav', format: 'IQ', kind: 'iq' });
        sdrService.finishRecording(entry.id, { durationSec: 3, bytes: 1000 });
      });
      rows();
      expect(screen.queryByRole('button', { name: 'Play c_iq.wav' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Open c_iq.wav as source' })).toBeInTheDocument();
    });

    it('a Play that rejects on two rows names each file (one toast per row)', async () => {
      sdrService.recordings = [];
      act(() => {
        for (const fileName of ['d.wav', 'e.wav']) {
          const entry = sdrService.addRecording({ fileName, format: 'Audio' });
          sdrService.finishRecording(entry.id, { durationSec: 3, bytes: 1000 });
        }
      });
      vi.spyOn(sdrService, 'playRecording').mockImplementation(refused);
      const { control } = rows();
      fireEvent.click(screen.getByRole('button', { name: 'Play d.wav' }));
      fireEvent.click(screen.getByRole('button', { name: 'Play e.wav' }));
      fireEvent.click(screen.getByRole('button', { name: 'Play e.wav' }));
      await settle();
      expect(control.toast.showToast.mock.calls).toEqual([
        ['Could not play d.wav.', ...POLITE],
        ['Could not play e.wav.', ...POLITE],
      ]);
    });

    it('a Play that rejects toasts once instead of rejecting', async () => {
      sdrService.recordings = [];
      act(() => {
        const entry = sdrService.addRecording({ fileName: 'b.wav', format: 'Audio' });
        sdrService.finishRecording(entry.id, { durationSec: 3, bytes: 1000 });
      });
      vi.spyOn(sdrService, 'playRecording').mockImplementation(refused);
      const { control } = rows();
      fireEvent.click(screen.getByRole('button', { name: 'Play b.wav' }));
      await settle();
      expect(control.toast.showToast.mock.calls).toEqual([['Could not play b.wav.', ...POLITE]]);
    });
  });
});
