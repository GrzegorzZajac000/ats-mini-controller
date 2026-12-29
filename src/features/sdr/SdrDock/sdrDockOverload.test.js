/* Contract: the ADC overload in the dock. While the stick
 * streams and the input is overloaded, the open panel shows a warning block
 * ("Overload", in words, never colour alone: 1.4.1) with what to do and a
 * link to the receiver's settings; the rail and the phone bar show a mark
 * and say it in their names. It is said once, politely, when it starts,
 * never when it ends or while it lasts, and not when the dock mounts on an
 * overload already found (the strip said it). Everything renders on a
 * change of verdict only: counted through pass-through module mocks, each
 * count with its positive control. */
import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { MOBILE_QUERY, TABLET_QUERY } from '@/hooks/useMediaQuery';
import sdrService from '@/sdr/SdrService';
import { SDR_STATUS } from '@/sdr/status';
import { resetMedia, setMedia } from '../../../../tests/setup/browserStubs';
import { makeDockHost } from '../../../../tests/unit/helpers/sdrDockHost';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { resetLostStore } from '../useReconnectLost';
import { resetMasterVolumeMemory } from '../masterVolumeMemory';
import { resetDockState } from './dockState';
import SdrDock from './SdrDock';
import { takePendingSettings } from '../pendingSettings';

const counts = vi.hoisted(() => ({ rail: 0, bar: 0, badge: 0 }));

vi.mock('./DockRail', async importOriginal => {
  const real = await importOriginal();
  return { ...real, default: props => { counts.rail += 1; return real.default(props); } };
});
vi.mock('./DockBar', async importOriginal => {
  const real = await importOriginal();
  return { ...real, default: props => { counts.bar += 1; return real.default(props); } };
});
vi.mock('./DockOverload', async importOriginal => {
  const real = await importOriginal();
  return { ...real, default: props => { counts.badge += 1; return real.default(props); } };
});

const STICK = { label: 'Blog V4', tuner: 'R828D', serialNumber: '00000001', vendorId: 0x0bda, productId: 0x2838 };
const health = clipped => ({ stats: null, streamHealth: { dropping: false, dropped: 0, pct: 0, lostPerSec: 0 }, clipped });
const poll = (clipped, n = 1) => {
  for (let i = 0; i < n; i++) act(() => eventBus.emit('sdrHealth', health(clipped)));
};
const reset = () => { for (const key of Object.keys(counts)) counts[key] = 0; };
const announcer = () => document.querySelector('[data-sdr-dock-overload-news]');
const block = () => screen.queryByTestId('sdr-dock-overload');

function renderDock(host, state = 'live') {
  return renderWithDevice(
    <>
      <main id="main-content" />
      <SdrDock host={host} state={state} />
    </>,
    { wrapper: SdrProvider },
  );
}

describe('the overload in the SDR dock', () => {
  const saved = { status: sdrService.status, error: sdrService.error, deviceInfo: sdrService.deviceInfo, volume: sdrService.settings.volume, lastHealth: sdrService.lastHealth };
  beforeEach(() => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: STICK });
    reset();
  });
  afterEach(() => {
    poll(0, 3);
    Object.assign(sdrService, { status: saved.status, error: saved.error, deviceInfo: saved.deviceInfo, lastHealth: saved.lastHealth });
    sdrService.settings.volume = saved.volume;
    resetMedia();
    resetLostStore();
    resetDockState();
    resetMasterVolumeMemory();
  });

  it('open panel: the warning block with the word, the advice and a link to the receiver settings', () => {
    const { host } = makeDockHost();
    renderDock(host);
    poll(0);
    expect(block()).toBeNull();
    poll(0.3);
    expect(block()).toHaveTextContent('Overload');
    expect(block()).toHaveTextContent('The input is overloaded: lower the gain');
    const link = screen.getByRole('link', { name: 'Open the receiver settings' });
    expect(link).toHaveAttribute('href', '/');
    // The receiver page opens its settings at Source on arrival.
    expect(takePendingSettings()).toBeNull();
    act(() => link.click());
    expect(takePendingSettings()).toBe('source');
    expect(takePendingSettings()).toBeNull();
    poll(0, 3);
    expect(block()).toBeNull();
  });

  it('is said once, politely, when it starts; nothing while it lasts or when it ends', () => {
    const { host } = makeDockHost();
    renderDock(host);
    poll(0);
    expect(announcer()).toHaveTextContent('');
    expect(announcer()).toHaveAttribute('aria-live', 'polite');
    poll(0.3);
    expect(announcer()).toHaveTextContent('Input overloaded: lower the gain.');
    const before = announcer().textContent;
    poll(0.4, 2);
    expect(announcer().textContent).toBe(before);
    poll(0, 3);
    expect(announcer()).toHaveTextContent('');
  });

  it('a dock mounted on an overload already found shows it and says nothing', () => {
    sdrService.lastHealth = health(0.3);
    const { host } = makeDockHost();
    renderDock(host);
    expect(block()).toBeInTheDocument();
    expect(announcer()).toHaveTextContent('');
  });

  it('lost: no overload anywhere', () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: { code: 'lost', at: '2026-10-24T10:00:00.000Z' } });
    const { host } = makeDockHost({ collapsed: true });
    renderDock(host, 'lost');
    poll(0.3);
    expect(document.querySelector('[data-sdr-dock-overload-mark]')).toBeNull();
    expect(announcer()).toHaveTextContent('');
  });

  it('rail (desktop folded and tablet): a mark, and the name says it', () => {
    const { host } = makeDockHost({ collapsed: true });
    renderDock(host);
    const rail = screen.getByTestId('sdr-dock-rail');
    poll(0);
    expect(rail.querySelector('[data-sdr-dock-overload-mark]')).toBeNull();
    poll(0.3);
    expect(rail.querySelector('[data-sdr-dock-overload-mark]')).toHaveAttribute('aria-hidden', 'true');
    expect(rail).toHaveTextContent(/MHz, \w+, input overloaded/);
  });

  it('phone bar: a mark, and the button name says it', () => {
    setMedia({ [MOBILE_QUERY]: true });
    const { host } = makeDockHost();
    renderDock(host);
    poll(0.3);
    expect(screen.getByRole('button', { name: /^Open the receiver panel: .*, input overloaded$/ })).toBeInTheDocument();
    expect(screen.getByTestId('sdr-dock').querySelector('[data-sdr-dock-overload-mark]')).toBeInTheDocument();
  });

  it.each([
    ['rail', { collapsed: true }, {}, 'rail'],
    ['tablet rail', {}, { [TABLET_QUERY]: true }, 'rail'],
    ['phone bar', {}, { [MOBILE_QUERY]: true }, 'bar'],
    ['open panel', {}, {}, 'badge'],
  ])('%s renders on transitions only (positive control: on renders once)', (_, hostOptions, media, counter) => {
    setMedia(media);
    const { host } = makeDockHost(hostOptions);
    renderDock(host);
    poll(0);
    reset();
    poll(0, 5);
    expect(counts[counter]).toBe(0);
    poll(0.3);
    expect(counts[counter]).toBeGreaterThan(0);
    reset();
    poll(0.3, 4);
    poll(0.0005, 2);
    expect(counts[counter]).toBe(0);
  });

  // Defence in depth: the folded panel does not mount its body at all, and
  // the badge's own read is gated by useSurfaceShown as well, so a
  // panel that kept its body mounted while hidden would still read nothing.
  it('folded panel: the badge is not rendered at all on an overload (unmounted, and gated besides)', () => {
    const { host } = makeDockHost({ collapsed: true });
    renderDock(host);
    reset();
    poll(0.3);
    poll(0, 3);
    expect(counts.badge).toBe(0);
  });
});
