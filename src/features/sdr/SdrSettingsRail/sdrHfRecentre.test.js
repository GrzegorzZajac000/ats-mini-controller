/* Contract: an HF setting that cannot reach the centre moves the capture, and the workspace says where; a refused switch says so. */
import { act, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrWorkspace from '../SdrWorkspace/SdrWorkspace';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import SourceBody from './SourceBody';

const RECENTRED = 'The tuner cannot go that low with this HF setting, so the capture moved to 24 MHz.';

describe('HF select: a path that cannot reach the centre', () => {
  const saved = {
    settings: { ...sdrService.settings },
    radio: sdrService.radio,
    status: sdrService.status,
    deviceInfo: sdrService.deviceInfo,
    captureCenterHz: sdrService.captureCenterHz,
  };
  afterEach(() => {
    Object.assign(sdrService, { ...saved, settings: { ...saved.settings } });
    vi.restoreAllMocks();
  });

  function v4At(centerHz, radio = {}) {
    sdrService.deviceInfo = { label: 'Blog V4', manufacturer: 'RTLSDRBlog', tuner: 'R828D' };
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.captureCenterHz = centerHz;
    sdrService.settings.hfMode = 'auto';
    sdrService.settings.converterOffsetMhz = 0;
    sdrService.radio = {
      getSampleRate: () => 2400000,
      setFrequency: vi.fn(async hz => hz),
      setHfUpconverter: vi.fn(async () => ({ retuned: false, reason: 'outOfRange' })),
      setDirectSamplingMethod: async () => {},
      isBiasTeeEnabled: () => false,
      getDevice: () => null,
      ...radio,
    };
  }

  it('a V4 turned to Off at 7.1 MHz moves the capture to 24 MHz and announces it', async () => {
    v4At(7100000);
    const announced = vi.fn();
    eventBus.on('sdrHfRecentred', announced);
    const { user } = renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
    await user.selectOptions(screen.getByRole('combobox', { name: 'HF (0–28.8 MHz)' }), 'off');
    await vi.waitFor(() => expect(announced).toHaveBeenCalledWith({ centerHz: 24000000 }));
    eventBus.off('sdrHfRecentred', announced);
    expect(sdrService.captureCenterHz).toBe(24000000);
  });

  it('the workspace (mounted through a connect, unlike the rail) turns the announcement into a toast', async () => {
    const { control } = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    expect(await screen.findByTestId('sdr-connect')).toBeInTheDocument();
    act(() => eventBus.emit('sdrHfRecentred', { centerHz: 24000000 }));
    expect(control.toast.showToast).toHaveBeenCalledWith(RECENTRED, 'info');
  });

  it('a switch the stick refuses shows the HF warning instead of failing silently: politely, once while it repeats', async () => {
    v4At(145500000, { setHfUpconverter: vi.fn(async () => { throw new Error('usb gone'); }) });
    const { user, control } = renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
    const select = screen.getByRole('combobox', { name: 'HF (0–28.8 MHz)' });
    await user.selectOptions(select, 'converter');
    await vi.waitFor(() => expect(control.toast.showToast).toHaveBeenCalled());
    // Arrow keys on a select change it at every press: each one refused.
    await user.selectOptions(select, 'off');
    await user.selectOptions(select, 'converter');
    await vi.waitFor(() => expect(sdrService.radio.setHfUpconverter.mock.calls.length).toBeGreaterThanOrEqual(6));
    expect(control.toast.showToast.mock.calls).toEqual([
      ['Could not switch the HF path.', 'warning', 6000, null, { live: 'polite' }],
    ]);
    expect(select).toHaveValue('auto');
  });
});
