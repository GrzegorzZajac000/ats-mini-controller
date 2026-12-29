/* Contract: hidden surfaces stop ticking. With the panel folded,
 * the 10 Hz levels render nothing of the meter; the rail and the bar read
 * only session state, so a level tick renders neither. Each count has a
 * positive control
 * (a counter that never moves proves
 * nothing). Counted through pass-through module mocks, not a <Profiler>. */
import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import sdrService from '@/sdr/SdrService';
import { SDR_STATUS } from '@/sdr/status';
import { resetMedia, setMedia } from '../../../../tests/setup/browserStubs';
import { makeDockHost } from '../../../../tests/unit/helpers/sdrDockHost';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { resetLostStore } from '../useReconnectLost';
import { resetDockState } from './dockState';
import SdrDock from './SdrDock';

const counts = vi.hoisted(() => ({ meter: 0, rail: 0, bar: 0 }));

vi.mock('../SdrTuning/SignalMeter', async importOriginal => {
  const real = await importOriginal();
  return { ...real, default: props => { counts.meter += 1; return real.default(props); } };
});
vi.mock('./DockRail', async importOriginal => {
  const real = await importOriginal();
  return { ...real, default: props => { counts.rail += 1; return real.default(props); } };
});
vi.mock('./DockBar', async importOriginal => {
  const real = await importOriginal();
  return { ...real, default: props => { counts.bar += 1; return real.default(props); } };
});

const STICK = { label: 'Blog V4', tuner: 'R828D', serialNumber: '00000001', vendorId: 0x0bda, productId: 0x2838 };

const tick = n => {
  for (let i = 0; i < n; i++) {
    act(() => eventBus.emit('sdrLevels', { A: { dbfs: -60 - i, open: i % 2 === 0, floor: -100, stereo: false, outside: false } }));
  }
};
const reset = () => { for (const key of Object.keys(counts)) counts[key] = 0; };

describe('the SDR dock renders only what is shown', () => {
  const saved = { status: sdrService.status, error: sdrService.error, deviceInfo: sdrService.deviceInfo, volume: sdrService.settings.volume };
  beforeEach(() => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: STICK });
    reset();
  });
  afterEach(() => {
    act(() => eventBus.emit('sdrLevels', {}));
    Object.assign(sdrService, { status: saved.status, error: saved.error, deviceInfo: saved.deviceInfo });
    sdrService.settings.volume = saved.volume;
    resetMedia();
    resetLostStore();
    resetDockState();
  });

  it('folded: 10 level ticks render no meter and no rail; open: the meter follows them', () => {
    const { host } = makeDockHost({ collapsed: true });
    renderWithDevice(<SdrDock host={host} state="live" />, { wrapper: SdrProvider });
    expect(screen.getByTestId('sdr-dock-rail')).toBeInTheDocument();
    reset();
    tick(10);
    expect(counts.meter).toBe(0);
    expect(counts.rail).toBe(0);
    // Positive controls: a session change renders the rail; unfolded, the
    // meter renders on the ticks.
    act(() => sdrService.setVolume(sdrService.settings.volume === 0 ? 40 : 0));
    expect(counts.rail).toBeGreaterThan(0);
    act(() => host.setCollapsed(false));
    reset();
    tick(10);
    expect(counts.meter).toBeGreaterThan(0);
  });

  it('phone: level ticks render no bar while the sheet is closed; a tune does', () => {
    setMedia({ [MOBILE_QUERY]: true });
    const { host } = makeDockHost();
    renderWithDevice(<SdrDock host={host} state="live" />, { wrapper: SdrProvider });
    reset();
    tick(10);
    expect(counts.bar).toBe(0);
    expect(counts.meter).toBe(0);
    act(() => sdrService.setVolume(sdrService.settings.volume === 0 ? 40 : 0));
    expect(counts.bar).toBeGreaterThan(0);
  });
});
