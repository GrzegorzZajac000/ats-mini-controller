/* Contract: the ATS EiBi reader starts the EiBi service,
 * which downloads about 1 MB by itself when the cache is empty or a week old.
 * On the RTL-SDR side the schedule comes only from a press (the Stations
 * tab), so the reader never starts it while the device family is `rtlsdr`,
 * the one ATS frame a fresh load hydrates included, and starts it once when
 * the family turns to `ats`. The ATS behaviour is otherwise the same. */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import config from '@/const/config';
import eibiService from '@/services/EibiService';
import {
  DEVICE_FAMILY_ATS,
  DEVICE_FAMILY_RTL_SDR,
  resetDeviceFamilyStore,
  setDeviceFamily,
} from '@/shell/deviceFamilyStore';
import useEibi from './useEibi';

const STATION = { freqKHz: 6070, freqHz: 6_070_000, station: 'CFRX Toronto', startMin: -1, endMin: -1, days: '' };

describe('useEibi and the device family', () => {
  let init;
  let refresh;
  beforeEach(() => {
    resetDeviceFamilyStore();
    window.localStorage.removeItem(config.sdr.familyStorageKey);
    init = vi.spyOn(eibiService, 'init').mockResolvedValue();
    refresh = vi.spyOn(eibiService, 'refresh').mockResolvedValue();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetDeviceFamilyStore();
    window.localStorage.removeItem(config.sdr.familyStorageKey);
  });

  it('on the ATS side it starts the EiBi service once, as before', () => {
    const { rerender } = renderHook(() => useEibi());
    expect(init).toHaveBeenCalledTimes(1);
    rerender();
    expect(init).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('on the RTL-SDR side it never starts the service, and still follows the schedule a press brings', () => {
    setDeviceFamily(DEVICE_FAMILY_RTL_SDR);
    vi.spyOn(eibiService, 'getAll').mockReturnValue([STATION]);
    const { result, rerender } = renderHook(() => useEibi());
    rerender();
    expect(init).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    act(() => eventBus.emit('eibi:loaded', { count: 1, meta: null }));
    expect(result.current.stations).toEqual([STATION]);
    expect(init).not.toHaveBeenCalled();
  });

  // A fresh load with RTL-SDR stored hydrates the server's ATS page first
  // (the store's server snapshot is `ats`), and that frame's effects run
  // before the re-render that shows the SDR page.
  it('a hydrated ATS frame with RTL-SDR stored does not start it either', () => {
    window.localStorage.setItem(config.sdr.familyStorageKey, DEVICE_FAMILY_RTL_SDR);
    const container = document.createElement('div');
    document.body.appendChild(container);
    const { unmount } = renderHook(() => useEibi(), { container, hydrate: true });
    expect(init).not.toHaveBeenCalled();
    unmount();
    container.remove();
  });

  it('a switch from RTL-SDR to ATS starts it once; a switch back and forth adds no download', () => {
    setDeviceFamily(DEVICE_FAMILY_RTL_SDR);
    const { rerender } = renderHook(() => useEibi());
    expect(init).not.toHaveBeenCalled();
    act(() => setDeviceFamily(DEVICE_FAMILY_ATS));
    expect(init).toHaveBeenCalledTimes(1);
    rerender();
    act(() => eventBus.emit('eibi:loaded', { count: 0, meta: null }));
    expect(init).toHaveBeenCalledTimes(1);
    act(() => setDeviceFamily(DEVICE_FAMILY_RTL_SDR));
    expect(init).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
  });
});
