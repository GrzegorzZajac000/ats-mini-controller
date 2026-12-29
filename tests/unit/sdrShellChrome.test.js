// App code (not a port).
//
// The site chrome in RTL-SDR mode: useSdrChrome() is the one
// thing the shell reads of the stick (two primitives over sdrStore), and the
// mobile header's connection chip follows it. The BottomBar and the More
// sheet's heading are pinned in src/shell/shell.test.js.
import { act, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import ConnectionChip from '@/shell/ConnectionChip/ConnectionChip';
import { DEVICE_FAMILY_ATS, DEVICE_FAMILY_RTL_SDR, setDeviceFamily } from '@/shell/deviceFamilyStore';
import { resetDeviceIdentity } from '@/shell/deviceIdentityStore';
import { useSdrChrome } from '@/shell/sdrChrome';
import useDeviceSummary from '@/shell/useDeviceSummary';
import { renderWithIntl } from '../utils/render';

const saved = { status: sdrService.status, error: sdrService.error, deviceInfo: sdrService.deviceInfo };

afterEach(() => {
  act(() => {
    Object.assign(sdrService, saved);
    sdrService.setStatus(saved.status, saved.error);
    setDeviceFamily(DEVICE_FAMILY_ATS);
  });
  resetDeviceIdentity();
});

describe('useSdrChrome', () => {
  it('follows the family and the stick\'s status, and re-renders only when one of its two booleans changes', () => {
    let renders = 0;
    let last = null;
    function Probe() {
      renders += 1;
      last = useSdrChrome();
      return null;
    }
    renderWithIntl(<Probe />);
    expect(last).toEqual({ sdr: false, streaming: false, file: false });

    act(() => setDeviceFamily(DEVICE_FAMILY_RTL_SDR));
    expect(last).toEqual({ sdr: true, streaming: false, file: false });

    act(() => {
      sdrService.deviceInfo = { label: 'RTL-SDR Blog V4', tuner: 'R828D' };
      sdrService.setStatus(SDR_STATUS.STARTING, null);
    });
    expect(last).toEqual({ sdr: true, streaming: false, file: false });

    act(() => sdrService.setStatus(SDR_STATUS.RUNNING, null));
    expect(last).toEqual({ sdr: true, streaming: true, file: false });

    // Settings and VFOs move at user-action rate, and a status that stays
    // RUNNING changes neither boolean: nothing renders.
    const before = renders;
    act(() => {
      for (let i = 0; i < 5; i++) eventBus.emit('sdrSettings', sdrService.snapshotSettings());
      eventBus.emit('sdrVfos', { vfos: sdrService.getVfos(), activeVfoId: sdrService.activeVfoId });
      sdrService.setStatus(SDR_STATUS.RUNNING, null);
    });
    expect(renders).toBe(before);

    act(() => sdrService.setStatus(SDR_STATUS.ERROR, { code: 'lost', at: '2026-10-15T12:00:00Z', recordingSaved: false }));
    expect(last).toEqual({ sdr: true, streaming: false, file: false });

    act(() => setDeviceFamily(DEVICE_FAMILY_ATS));
    expect(last).toEqual({ sdr: false, streaming: false, file: false });
  });
});

describe('ConnectionChip in RTL-SDR mode', () => {
  it('reads "USB" while the stick streams and "Offline" without one or when it is lost', () => {
    act(() => setDeviceFamily(DEVICE_FAMILY_RTL_SDR));
    renderWithIntl(<ConnectionChip />);
    expect(screen.getByText('Offline')).toBeInTheDocument();

    act(() => sdrService.setStatus(SDR_STATUS.RUNNING, null));
    expect(screen.getByText('USB')).toBeInTheDocument();
    expect(screen.queryByText('Offline')).toBeNull();

    act(() => sdrService.setStatus(SDR_STATUS.ERROR, { code: 'lost', at: '2026-10-15T12:00:00Z', recordingSaved: false }));
    expect(screen.getByText('Offline')).toBeInTheDocument();
  });

  it('reads "File" while an IQ file plays, never "USB"', () => {
    act(() => {
      setDeviceFamily(DEVICE_FAMILY_RTL_SDR);
      sdrService.deviceInfo = { label: 'capture.wav', tuner: null, file: { container: 'wav', sampleRate: 1_024_000 } };
      sdrService.setStatus(SDR_STATUS.RUNNING, null);
    });
    renderWithIntl(<ConnectionChip />);
    expect(screen.getByText('File')).toBeInTheDocument();
    expect(screen.queryByText('USB')).toBeNull();
  });

  it('ignores the ATS port in RTL-SDR mode, and the stick in ATS mode', () => {
    act(() => setDeviceFamily(DEVICE_FAMILY_RTL_SDR));
    renderWithIntl(<ConnectionChip />);
    // (The identity store listens once the chip subscribes.)
    act(() => {
      eventBus.emit('connectionChange', true);
      eventBus.emit('deviceIdentity', { transport: 'ble' });
    });
    expect(screen.getByText('Offline')).toBeInTheDocument();

    act(() => {
      sdrService.setStatus(SDR_STATUS.RUNNING, null);
      setDeviceFamily(DEVICE_FAMILY_ATS);
    });
    expect(screen.getByText('Bluetooth')).toBeInTheDocument();
  });
});

describe('useDeviceSummary in RTL-SDR mode', () => {
  function subtitleFor(deviceInfo) {
    let last = null;
    function Probe() {
      last = useDeviceSummary().sdrSubtitle;
      return null;
    }
    act(() => {
      setDeviceFamily(DEVICE_FAMILY_RTL_SDR);
      sdrService.deviceInfo = deviceInfo;
      sdrService.setStatus(SDR_STATUS.RUNNING, null);
    });
    const view = renderWithIntl(<Probe />);
    view.unmount();
    return last;
  }

  it('names a stick by its USB transport and a file as an IQ file, never as WebUSB', () => {
    expect(subtitleFor({ label: 'RTL-SDR Blog V4', tuner: 'R828D' })).toBe('Blog V4 · R828D · WebUSB');
    const file = subtitleFor({ label: 'capture.wav', tuner: null, file: { container: 'wav', sampleRate: 1_024_000 } });
    expect(file).toContain('capture.wav');
    expect(file).not.toContain('WebUSB');
    expect(file).toContain('IQ file');
  });
});
