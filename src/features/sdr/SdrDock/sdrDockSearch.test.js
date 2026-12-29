/* Contract: on a content page the SDR dock brings the palette
 * its tuner, the bookmarks and scenes, "Open the receiver" and the
 * shortcuts list, and answers "Keyboard shortcuts" with the SDR list plus a
 * note that the keys work on the receiver page. It runs NO key handler:
 * letter keys on a guide belong to the reader and their assistive tech
 * (WCAG 2.1.4); R, M and digits act only on the receiver page. */
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { SDR_STATUS } from '@/sdr/status';
import { getSearchSources, getSearchTuneHandler, getSearchTuneOptions } from '@/shell/search/searchSources';
import { resetMedia } from '../../../../tests/setup/browserStubs';
import { makeDockHost } from '../../../../tests/unit/helpers/sdrDockHost';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrShortcuts from '../SdrShortcuts/SdrShortcuts';
import { resetLostStore } from '../useReconnectLost';
import { resetMasterVolumeMemory } from '../masterVolumeMemory';
import { resetDockState } from './dockState';
import SdrDock from './SdrDock';

const STICK = { label: 'Blog V4', tuner: 'R828D', serialNumber: '00000001', vendorId: 0x0bda, productId: 0x2838 };

function renderDock(host, extra = null) {
  return renderWithDevice(
    <>
      <main id="main-content"><a href="#x">page link</a></main>
      <SdrDock host={host} state="live" />
      {extra}
    </>,
    { wrapper: SdrProvider },
  );
}

/** Every method of the service, replaced by a spy that does nothing. */
function spyOnEveryMethod() {
  const names = new Set();
  for (let proto = Object.getPrototypeOf(sdrService); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === 'constructor') continue;
      const descriptor = Object.getOwnPropertyDescriptor(proto, name);
      if (typeof descriptor.value === 'function') names.add(name);
    }
  }
  return [...names].map(name => vi.spyOn(sdrService, name).mockImplementation(() => Promise.resolve({ ok: true, started: false })));
}

describe('the SDR dock and the site chrome on a content page', () => {
  const saved = {
    status: sdrService.status,
    error: sdrService.error,
    deviceInfo: sdrService.deviceInfo,
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    active: sdrService.activeVfoId,
    volume: sdrService.settings.volume,
  };
  beforeEach(() => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: STICK });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    act(() => eventBus.emit('sdrLevels', {}));
    Object.assign(sdrService, { status: saved.status, error: saved.error, deviceInfo: saved.deviceInfo });
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.activeVfoId = saved.active;
    sdrService.settings.volume = saved.volume;
    resetMedia();
    resetLostStore();
    resetDockState();
    resetMasterVolumeMemory();
  });

  it('registers the dock scope in the palette while mounted: the tuner, "Open the receiver" through the router, no tools', () => {
    const { host, push } = makeDockHost();
    const { unmount } = renderDock(host);
    expect(getSearchTuneOptions()?.parse('145.5 nfm')).toMatchObject({ freqHz: 145_500_000, mode: 'nfm' });
    const actions = getSearchSources().find(source => source.group === 'actions');
    expect(actions.items.map(item => item.id)).toEqual(['sdr-dock:open', 'sdr-tool:shortcuts']);
    act(() => actions.items[0].onSelect());
    expect(push).toHaveBeenCalledWith('/');
    unmount();
    expect(getSearchTuneHandler()).toBeNull();
    expect(getSearchSources()).toEqual([]);
  });

  it('answers sdrOpenShortcuts with the SDR list and the note; closing it leaves the dock', () => {
    const { host } = makeDockHost();
    renderDock(host);
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull();
    act(() => eventBus.emit('sdrOpenShortcuts'));
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(dialog).toHaveAttribute('open');
    expect(dialog).toHaveAccessibleDescription('These keys work on the receiver page.');
    expect(dialog).toHaveTextContent('Record / stop');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(dialog).not.toHaveAttribute('open');
    expect(screen.getByRole('complementary', { name: 'Receiver' })).toBeInTheDocument();
  });

  it('pressing r, m, 5, arrows on the page calls no service method (no SDR key handler on a content page)', () => {
    const { host } = makeDockHost();
    renderDock(host);
    const spies = spyOnEveryMethod();
    for (const key of ['r', 'R', 'm', 'M', '5', 'b', 's', 'ArrowUp', 'ArrowRight', ' ', '[', ']']) {
      fireEvent.keyDown(document.body, { key });
      fireEvent.keyUp(document.body, { key });
    }
    const called = spies.filter(spy => spy.mock.calls.length > 0).map(spy => spy.getMockName());
    expect(called).toEqual([]);
  });

  it('positive control: with the receiver page’s key handler mounted, the same press reaches the service', () => {
    const { host } = makeDockHost();
    renderDock(host, <SdrShortcuts />);
    const spies = spyOnEveryMethod();
    fireEvent.keyDown(document.body, { key: 'r' });
    expect(spies.some(spy => spy.mock.calls.length > 0)).toBe(true);
  });
});
