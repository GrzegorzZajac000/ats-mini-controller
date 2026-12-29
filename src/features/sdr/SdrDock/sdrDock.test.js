/* Contract: the SDR dock on content pages has the ATS
 * dock's three shapes by presentation — docked 400 px at ≥ 1280 (folded to
 * the rail, remembered through host.useCollapsed), the rail with a
 * non-modal overlay on tablets, the mini bar with a sheet on phones. It
 * publishes <html data-radio-dock>, tells the header it is present only
 * while mounted, and its phone sheet closes on any tune that starts
 * (the dock's own tunes emit none). */
import { act, fireEvent, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { MOBILE_QUERY, TABLET_QUERY } from '@/hooks/useMediaQuery';
import plGlobal from '@/i18n/messages/pl/index.js';
import plSdr from '@/i18n/messages/pl/sdr.js';
import sdrService from '@/sdr/SdrService';
import { SDR_STATUS } from '@/sdr/status';
import { resetMedia, setMedia } from '../../../../tests/setup/browserStubs';
import { makeDockHost } from '../../../../tests/unit/helpers/sdrDockHost';
import { DeviceContexts, makeDeviceControl, renderWithDevice } from '../../../../tests/utils/contexts';
import { render } from '@testing-library/react';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { resetLostStore } from '../useReconnectLost';
import { resetDockState } from './dockState';
import { resetMasterVolumeMemory } from '../masterVolumeMemory';
import SdrDock from './SdrDock';
import SdrDockEntry from './SdrDockEntry';
import StripVolume from '../SdrStatusBar/StripVolume';
import { useLayoutEffect } from 'react';

const STICK = { label: 'Blog V4', tuner: 'R828D', serialNumber: '00000001', vendorId: 0x0bda, productId: 0x2838 };

function renderDock(host, state = 'live') {
  return renderWithDevice(
    <>
      <main id="main-content"><a href="#x">page link</a></main>
      <SdrDock host={host} state={state} />
    </>,
    { wrapper: SdrProvider },
  );
}

describe('the SDR dock', () => {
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
    window.history.replaceState(null, '');
  });
  afterEach(() => {
    act(() => eventBus.emit('sdrLevels', {}));
    Object.assign(sdrService, { status: saved.status, error: saved.error, deviceInfo: saved.deviceInfo });
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.activeVfoId = saved.active;
    sdrService.settings.volume = saved.volume;
    resetMedia();
    resetLostStore();
    resetDockState();
    resetMasterVolumeMemory();
    vi.restoreAllMocks();
  });

  it('is docked at 1440 px: an aside with the panel open, the attribute set, presence while mounted', () => {
    const { host } = makeDockHost();
    const view = renderDock(host);
    const dock = screen.getByRole('complementary', { name: 'Receiver' });
    expect(dock).toHaveAttribute('id', 'radio-dock');
    expect(dock).toHaveAttribute('data-sdr-dock-shape', 'docked');
    expect(screen.queryByTestId('sdr-dock-rail')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Receiver', level: 2 })).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'VFO A frequency' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the receiver' })).toHaveAttribute('href', '/');
    expect(document.documentElement).toHaveAttribute('data-radio-dock', 'docked');
    expect(host.setPresent).toHaveBeenLastCalledWith(true);
    view.unmount();
    expect(document.documentElement).not.toHaveAttribute('data-radio-dock');
    expect(host.setPresent).toHaveBeenLastCalledWith(false);
  });

  it('folds to the rail and back, focus on the counterpart toggle each time', async () => {
    const { host, isCollapsed } = makeDockHost();
    const { user } = renderDock(host);
    await user.click(screen.getByRole('button', { name: 'Receiver panel', expanded: true }));
    expect(isCollapsed()).toBe(true);
    expect(document.documentElement).toHaveAttribute('data-radio-dock', 'rail');
    const railToggle = screen.getByRole('button', { name: 'Receiver panel', expanded: false });
    expect(railToggle).toHaveFocus();
    expect(screen.getByTestId('sdr-dock-panel')).not.toBeVisible();
    await user.click(railToggle);
    expect(isCollapsed()).toBe(false);
    expect(screen.getByRole('button', { name: 'Receiver panel', expanded: true })).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('starts as the rail when the fold is remembered', () => {
    const { host } = makeDockHost({ collapsed: true });
    renderDock(host);
    expect(screen.getByTestId('sdr-dock-rail')).toBeInTheDocument();
    expect(screen.getByRole('complementary')).toHaveAttribute('data-sdr-dock-shape', 'rail');
    // The rail's frequency group says it in words.
    expect(screen.getByTestId('sdr-dock-rail')).toHaveTextContent(/VFO A: \d+\.\d{3} MHz, \w+/);
    expect(screen.getByRole('link', { name: 'Open the receiver' })).toHaveAttribute('href', '/');
  });

  describe('tablet (834 px): the rail and a non-modal overlay', () => {
    beforeEach(() => setMedia({ [TABLET_QUERY]: true }));

    const openOverlay = async user => {
      await user.click(screen.getByRole('button', { name: 'Receiver panel' }));
      expect(screen.getByTestId('sdr-dock-panel')).toBeVisible();
      expect(screen.getByRole('heading', { name: 'Receiver' })).toHaveFocus();
    };

    it('is the rail, the panel closed', () => {
      const { host } = makeDockHost();
      renderDock(host);
      expect(document.documentElement).toHaveAttribute('data-radio-dock', 'rail');
      expect(screen.getByTestId('sdr-dock-panel')).not.toBeVisible();
    });

    it('Escape closes it and puts focus on the rail toggle', async () => {
      const { host } = makeDockHost();
      const { user } = renderDock(host);
      await openOverlay(user);
      await user.keyboard('{Escape}');
      expect(screen.getByTestId('sdr-dock-panel')).not.toBeVisible();
      expect(screen.getByRole('button', { name: 'Receiver panel' })).toHaveFocus();
    });

    it('a press outside closes it', async () => {
      const { host } = makeDockHost();
      const { user } = renderDock(host);
      await openOverlay(user);
      await user.click(screen.getByRole('link', { name: 'page link' }));
      expect(screen.getByTestId('sdr-dock-panel')).not.toBeVisible();
      expect(document.activeElement).not.toBe(document.body);
    });

    it('focus leaving it closes it, and focus stays where it went', async () => {
      const { host } = makeDockHost();
      renderDock(host);
      fireEvent.click(screen.getByRole('button', { name: 'Receiver panel' }));
      const panel = screen.getByTestId('sdr-dock-panel');
      const pageLink = screen.getByRole('link', { name: 'page link' });
      act(() => {
        fireEvent.blur(screen.getByRole('heading', { name: 'Receiver' }), { relatedTarget: pageLink });
        pageLink.focus();
      });
      expect(panel).not.toBeVisible();
      expect(pageLink).toHaveFocus();
    });
  });

  describe('phone (390 px): the mini bar and the sheet', () => {
    beforeEach(() => setMedia({ [MOBILE_QUERY]: true }));

    it('names the bar by what it shows and opens the sheet; Escape and X close it', async () => {
      const { host } = makeDockHost();
      const { user } = renderDock(host);
      expect(document.documentElement).toHaveAttribute('data-radio-dock', 'bar');
      const bar = screen.getByRole('region', { name: 'Receiver' });
      expect(bar).toHaveAttribute('data-sdr-dock-shape', 'bar');
      const open = within(bar).getByRole('button', { name: /^Open the receiver panel: \d+\.\d{3} MHz, \w+, VFO A$/ });
      expect(open).toHaveAttribute('aria-haspopup', 'dialog');
      expect(within(bar).getByRole('button', { name: 'Mute the receiver' })).toHaveAttribute('aria-pressed');
      await user.click(open);
      expect(open).toHaveAttribute('aria-expanded', 'true');
      const sheet = screen.getByRole('dialog', { name: 'Receiver' });
      expect(within(sheet).getByRole('spinbutton', { name: 'VFO A frequency' })).toBeInTheDocument();
      expect(within(sheet).getByRole('slider', { name: 'Master volume' })).toBeInTheDocument();
      // Escape (the native dialog's cancel → close).
      act(() => { sheet.close(); sheet.dispatchEvent(new Event('close')); });
      expect(open).toHaveAttribute('aria-expanded', 'false');
      await user.click(open);
      await user.click(within(screen.getByRole('dialog', { name: 'Receiver' })).getByRole('button', { name: 'Close' }));
      expect(open).toHaveAttribute('aria-expanded', 'false');
    });

    it('Back closes the sheet (one history entry while it is open)', async () => {
      const { host } = makeDockHost();
      const { user } = renderDock(host);
      const open = screen.getByRole('button', { name: /^Open the receiver panel/ });
      await user.click(open);
      expect(window.history.state?.sdrDockSheet).toBe(true);
      act(() => {
        window.history.replaceState(null, '');
        window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
      });
      expect(open).toHaveAttribute('aria-expanded', 'false');
    });

    it('closes on any tune that starts (radio:tuneStarted)', async () => {
      const { host } = makeDockHost();
      const { user } = renderDock(host);
      const open = screen.getByRole('button', { name: /^Open the receiver panel/ });
      await user.click(open);
      act(() => eventBus.emit('radio:tuneStarted', { freqHz: 145500000 }));
      expect(open).toHaveAttribute('aria-expanded', 'false');
    });

    // jsdom lands a history.back() a task or two later.
    const backLanded = () => new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }));

    it('X, Escape and a loss leave no marked entry, and the history does not grow', async () => {
      const { host } = makeDockHost();
      const { user, rerender } = renderDock(host);
      const base = window.history.length;
      const open = screen.getByRole('button', { name: /^Open the receiver panel/ });
      // X
      await user.click(open);
      let landed = backLanded();
      await user.click(within(screen.getByRole('dialog', { name: 'Receiver' })).getByRole('button', { name: 'Close' }));
      await act(() => landed);
      expect(window.history.state?.sdrDockSheet).toBeFalsy();
      // Escape
      await user.click(open);
      landed = backLanded();
      const sheet = screen.getByRole('dialog', { name: 'Receiver' });
      act(() => { sheet.close(); sheet.dispatchEvent(new Event('close')); });
      await act(() => landed);
      expect(window.history.state?.sdrDockSheet).toBeFalsy();
      // A loss
      await user.click(open);
      landed = backLanded();
      act(() => sdrService.setStatus(SDR_STATUS.ERROR, { code: 'lost', at: '2026-10-24T12:00:00.000Z' }));
      rerender(<><main id="main-content" /><SdrDock host={host} state="lost" /></>);
      await act(() => landed);
      expect(window.history.state?.sdrDockSheet).toBeFalsy();
      expect(window.history.length).toBeLessThanOrEqual(base + 1);
    });

    it('"Open the receiver" in the sheet takes the mark off its entry before the link navigates', async () => {
      const { host } = makeDockHost();
      const { user } = renderDock(host);
      await user.click(screen.getByRole('button', { name: /^Open the receiver panel/ }));
      const length = window.history.length;
      expect(window.history.state?.sdrDockSheet).toBe(true);
      await user.click(within(screen.getByRole('dialog', { name: 'Receiver' })).getByRole('link', { name: 'Open the receiver' }));
      expect(window.history.state?.sdrDockSheet).toBeFalsy();
      expect(window.history.length).toBe(length);
    });

    it('the bar alert is keyed on the loss: a second loss is a new alert node', () => {
      sdrService.status = SDR_STATUS.ERROR;
      sdrService.error = { code: 'lost', at: '2026-10-24T12:00:00.000Z' };
      const { host } = makeDockHost();
      renderDock(host, 'lost');
      const bar = () => screen.getByRole('region', { name: 'Receiver' });
      const first = within(bar()).getByRole('alert');
      act(() => sdrService.setStatus(SDR_STATUS.ERROR, { code: 'lost', at: '2026-10-24T12:00:00.000Z' }));
      expect(within(bar()).getByRole('alert')).toBe(first);
      act(() => sdrService.setStatus(SDR_STATUS.ERROR, { code: 'lost', at: '2026-10-24T13:00:00.000Z' }));
      expect(within(bar()).getByRole('alert')).not.toBe(first);
    });

    it('says the frequency with the page\'s decimal sign (pl: 145,500 MHz)', () => {
      sdrService.vfos[0].freqHz = 145500000;
      const { host } = makeDockHost();
      render(
        <NextIntlClientProvider locale="pl" messages={{ ...plGlobal, ...plSdr }} timeZone="UTC">
          <DeviceContexts control={makeDeviceControl()}>
            <SdrProvider><SdrDock host={host} state="live" /></SdrProvider>
          </DeviceContexts>
        </NextIntlClientProvider>,
      );
      expect(screen.getByRole('button', { name: /^Otwórz panel odbiornika: 145,500 MHz/ })).toBeInTheDocument();
    });
  });

  it('SdrTuning layout "dock": no Preset menu, no recording settings, the VFO actions with Mute', () => {
    const { host } = makeDockHost();
    renderDock(host);
    const panel = screen.getByTestId('sdr-dock-panel');
    expect(within(panel).queryByRole('button', { name: /Preset/ })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Recording settings' })).toBeNull();
    const actions = within(panel).getByRole('group', { name: 'VFO A actions' });
    expect(within(actions).getByRole('button', { name: 'Record' })).toBeInTheDocument();
    expect(within(actions).getByRole('button', { name: /^Mute/ })).toBeInTheDocument();
    expect(within(panel).getByRole('tablist', { name: 'VFOs' })).toBeInTheDocument();
  });

  it('the entry is an SdrMessages root: an unseen frame first, then the dock', async () => {
    const { host } = makeDockHost();
    renderWithDevice(<SdrDockEntry host={host} state="live" />, { wrapper: SdrProvider });
    expect(await screen.findByRole('complementary', { name: 'Receiver' })).toBeInTheDocument();
  });

  it('presence is set by the time a later sibling\'s layout effect runs', () => {
    const { host, present } = makeDockHost();
    const seen = [];
    function Probe() {
      useLayoutEffect(() => { seen.push(present.value); }, []);
      return null;
    }
    renderWithDevice(<><SdrDock host={host} state="live" /><Probe /></>, { wrapper: SdrProvider });
    expect(seen[0]).toBe(true);
  });

  describe('one master mute', () => {
    const both = host => renderWithDevice(
      <><div data-testid="strip"><StripVolume /></div><SdrDock host={host} state="live" /></>,
      { wrapper: SdrProvider },
    );
    const muteIn = id => within(screen.getByTestId(id)).getByRole('button', { name: 'Mute the receiver' });

    it('muted in the strip, unmuted in the dock rail: the level comes back', async () => {
      act(() => sdrService.setVolume(37));
      const { host } = makeDockHost({ collapsed: true });
      const { user } = both(host);
      await user.click(muteIn('strip'));
      expect(sdrService.settings.volume).toBe(0);
      await user.click(muteIn('sdr-dock-rail'));
      expect(sdrService.settings.volume).toBe(37);
    });

    it('muted in the dock rail, unmuted in the strip: the level comes back', async () => {
      act(() => sdrService.setVolume(64));
      const { host } = makeDockHost({ collapsed: true });
      const { user } = both(host);
      await user.click(muteIn('sdr-dock-rail'));
      expect(sdrService.settings.volume).toBe(0);
      await user.click(muteIn('strip'));
      expect(sdrService.settings.volume).toBe(64);
    });
  });
});

/* Contract: a file session in the dock. The chip reads
 * "File"; one Play/Pause in the panel and in the phone sheet, none on the
 * rail or the mini bar; a loss is "The recording can no longer be read",
 * with no Reconnect, in the panel, the bar and the rail's name. */
describe('the SDR dock in a file session', () => {
  const PLAYING = {
    playing: true, ended: false, durationSec: 60, loop: false, speed: 1, speeds: [1],
    canSeek: true, seekReason: null, speedReason: null, seekEpoch: 0, positionSec: 5,
  };
  const LOST = { code: 'lost', at: '2026-10-24T12:44:10.000Z', recordingSaved: false };
  const saved = { status: sdrService.status, error: sdrService.error, deviceInfo: sdrService.deviceInfo, driver: sdrService.driver };
  let state;
  beforeEach(() => {
    const caps = Object.freeze({ ...sdrService.capabilities, transport: 'file', label: 'capture-145.wav' });
    sdrService.driver = Object.freeze({ ...saved.driver, transport: 'file', capabilitiesFor: () => caps, staticCapabilities: caps });
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: { driverId: 'iqfile', label: 'capture-145.wav' } });
    state = { ...PLAYING };
    vi.spyOn(sdrService, 'getPlaybackState').mockImplementation(() => (sdrService.status === SDR_STATUS.RUNNING ? { ...state } : null));
    window.history.replaceState(null, '');
  });
  afterEach(() => {
    Object.assign(sdrService, saved);
    resetMedia();
    resetLostStore();
    resetDockState();
    vi.restoreAllMocks();
  });

  it('desktop panel: the chip says File, one Play/Pause by the file name, it calls the façade', async () => {
    const toggle = vi.spyOn(sdrService, 'togglePlayback').mockImplementation(async () => {
      state.playing = !state.playing;
      eventBus.emit('sdrPlayback', { ...state });
      return { ok: true };
    });
    const { host } = makeDockHost();
    const { user } = renderDock(host);
    const dock = screen.getByRole('complementary', { name: 'Receiver' });
    const header = within(dock).getByRole('heading', { name: 'Receiver', level: 2 }).parentElement;
    expect(within(header).getByText('File')).toBeInTheDocument();
    expect(within(header).queryByText('USB')).toBeNull();
    const buttons = within(dock).getAllByRole('button', { name: /^(Play|Pause)$/ });
    expect(buttons).toHaveLength(1);
    expect(within(dock).getByText('capture-145.wav')).toBeInTheDocument();
    await user.click(buttons[0]);
    expect(toggle).toHaveBeenCalledOnce();
    expect(buttons[0]).toHaveAccessibleName('Play');
    expect(buttons[0]).toHaveFocus();
    // No slider, no speed: the transport bar lives on the receiver page.
    expect(within(dock).queryByRole('slider', { name: 'Position' })).toBeNull();
  });

  it('the rail has no Play/Pause', () => {
    const { host } = makeDockHost({ collapsed: true });
    renderDock(host);
    expect(within(screen.getByTestId('sdr-dock-rail')).queryByRole('button', { name: /^(Play|Pause)$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^(Play|Pause)$/ })).toBeNull();
  });

  it('phone: none on the mini bar, one in the sheet, whose chip says File', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    const { host } = makeDockHost();
    const { user } = renderDock(host);
    const bar = screen.getByRole('region', { name: 'Receiver' });
    expect(within(bar).queryByRole('button', { name: /^(Play|Pause)$/ })).toBeNull();
    await user.click(within(bar).getByRole('button', { name: /^Open the receiver panel/ }));
    const sheet = screen.getByRole('dialog', { name: 'Receiver' });
    expect(within(sheet).getAllByRole('button', { name: /^(Play|Pause)$/ })).toHaveLength(1);
    expect(within(sheet).getByText('File')).toBeInTheDocument();
  });

  it('lost: the file copy in the panel, no Reconnect', () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST });
    const { host } = makeDockHost();
    renderDock(host, 'lost');
    const dock = screen.getByRole('complementary', { name: 'Receiver' });
    const alert = within(dock).getByRole('alert');
    expect(alert).toHaveTextContent('The recording can no longer be read');
    expect(alert).toHaveTextContent('Reading the file stopped at 12:44:10 UTC.');
    expect(within(dock).queryByRole('button', { name: 'Reconnect' })).toBeNull();
    expect(within(dock).getByRole('button', { name: 'Close panel' })).toBeInTheDocument();
    expect(within(dock).getByRole('link', { name: 'Open the receiver' })).toBeInTheDocument();
  });

  it('lost with a capture saved: says so', () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: { ...LOST, recordingSaved: true } });
    const { host } = makeDockHost();
    renderDock(host, 'lost');
    expect(within(screen.getByRole('complementary', { name: 'Receiver' })).getByRole('alert')).toHaveTextContent('Your recording was saved up to that moment.');
  });

  it('lost: the rail names the unreadable file', () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST });
    const { host } = makeDockHost({ collapsed: true });
    renderDock(host, 'lost');
    expect(screen.getByTestId('sdr-dock-rail')).toHaveTextContent(/File unreadable\. Last: VFO A/);
  });

  it('phone, lost: the bar says the file can no longer be read, Close only', () => {
    setMedia({ [MOBILE_QUERY]: true });
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST });
    const { host } = makeDockHost();
    renderDock(host, 'lost');
    const bar = screen.getByRole('region', { name: 'Receiver' });
    expect(within(bar).getByRole('alert')).toHaveTextContent('The recording can no longer be read');
    expect(within(bar).queryByRole('button', { name: 'Reconnect' })).toBeNull();
    expect(within(bar).getByRole('button', { name: 'Close panel' })).toBeInTheDocument();
  });
});
