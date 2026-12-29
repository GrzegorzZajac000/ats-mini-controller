import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { usePathname } from '@/i18n/navigation';
import { resetBridgeStore, setBridgeState } from '@/shell/bridgeStore';
import { makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../tests/utils/contexts';
import useBridgeHost, { setHostControllerForTests } from './useBridgeHost';

const FRAME = { version: 242, frequencyHz: 9_580_000, frequency: 9580, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k', agcIdx: 0, volume: 47, rssi: 42, snr: 18, bandCal: 0, voltage: '4.02' };
const status = () => makeDeviceStatus({ version: 242, deviceStatus: FRAME, detectorStatus: 'confirmed' });
const control = (extra = {}) => makeDeviceControl({ serial: { connected: true, transport: 'usb' }, ...extra });
beforeEach(() => resetBridgeStore());
afterEach(() => {
  setHostControllerForTests(null);
  usePathname.mockReturnValue('/');
});

describe('useBridgeHost', () => {
  function fakeController(stage = 'active') {
    const snapshot = { stage, dialogOpen: false, panelOpen: false, confirm: null, session: null };
    return {
      subscribe: () => () => {}, getSnapshot: () => snapshot, bind: vi.fn(),
      statusFrame: vi.fn(), connectionChanged: vi.fn(), volumeRefused: vi.fn(), openDialog: vi.fn(), togglePanel: vi.fn(),
      audioChanged: vi.fn(), askFirmware: vi.fn(), pageHide: vi.fn(), stop: vi.fn(async () => {}), askStop: vi.fn(), captureEnded: vi.fn(),
    };
  }

  it('binds the context and turns notices into toasts with their tone', () => {
    const fake = fakeController();
    setHostControllerForTests(fake);
    const c = control();
    renderWithDevice(<Probe />, { status: status(), control: c });
    const deps = fake.bind.mock.calls.at(-1)[0];
    expect(deps).toMatchObject({ tuneToFreqHz: c.tuning.tuneToFreqHz, recallSlot: c.memory.recallSlot, locale: 'en', versionLabel: '2.42' });
    deps.notify('joined', { n: 2 });
    deps.notify('signalingLost');
    deps.notify('audioLost');
    expect(c.toast.showToast.mock.calls).toEqual([
      ['Guest 2 joined.', 'success', 6000, null, null],
      ['Can’t reach the sharing server. New guests can’t join; current guests keep listening.', 'warning', 6000, null, { live: 'polite' }],
      ['No sound from the audio input. Check the cable, then pick the input again.', 'error', 6000, null, null],
    ]);
  });

  it('tells the controller when a memory read would overwrite the list, and when a screenshot ends', () => {
    const fake = fakeController();
    setHostControllerForTests(fake);
    const idle = control();
    const { unmount } = renderWithDevice(<Probe />, { status: status(), control: idle });
    expect(fake.bind.mock.calls.at(-1)[0]).toMatchObject({ memoryBusy: false, memoryEditing: false });
    act(() => eventBus.emit('screenshotEnd', new Uint8Array(0)));
    expect(fake.captureEnded).toHaveBeenCalledTimes(1);
    unmount();
    const busy = control();
    busy.memory = { ...busy.memory, isUploading: true, editingSlot: 3 };
    renderWithDevice(<Probe />, { status: status(), control: busy });
    expect(fake.bind.mock.calls.at(-1)[0]).toMatchObject({ memoryBusy: true, memoryEditing: true });
  });

  it('announces a lost and a returned radio politely', () => {
    const fake = fakeController();
    setHostControllerForTests(fake);
    const c = control();
    renderWithDevice(<Probe />, { status: status(), control: c });
    const { notify } = fake.bind.mock.calls.at(-1)[0];
    notify('radioLost');
    notify('radioBack');
    expect(c.toast.showToast.mock.calls).toEqual([
      ['Radio disconnected. Guests keep the audio; frequency and controls pause until it is back.', 'warning', 6000, null, { live: 'polite' }],
      ['Radio back. Guests see its state again.', 'info', 6000, null, null],
    ]);
  });

  it('says politely that the audio input works again', () => {
    const fake = fakeController();
    setHostControllerForTests(fake);
    const c = control();
    renderWithDevice(<Probe />, { status: status(), control: c });
    fake.bind.mock.calls.at(-1)[0].notify('audioBack');
    expect(c.toast.showToast).toHaveBeenCalledWith('The audio input works again. Guests hear the radio.', 'success', 6000, null, null);
  });

  it('the lockout notice offers Stop', () => {
    const fake = fakeController();
    setHostControllerForTests(fake);
    const c = control();
    renderWithDevice(<Probe />, { status: status(), control: c });
    fake.bind.mock.calls.at(-1)[0].notify('lockedOut');
    const [message, type, duration, action, options] = c.toast.showToast.mock.calls.at(-1);
    expect([message, type, duration, options]).toEqual(['Too many wrong passwords. Nobody else can join this session.', 'warning', 6000, { live: 'polite' }]);
    expect(action.label).toBe('Stop sharing');
    action.onClick();
    expect(fake.askStop).toHaveBeenCalledTimes(1);
    // The toast can outlive the share: then its Stop has nothing to ask about.
    fake.getSnapshot = () => ({ stage: 'setup', dialogOpen: false, panelOpen: false, confirm: null, session: null });
    action.onClick();
    expect(fake.askStop).toHaveBeenCalledTimes(1);
  });

  it('forwards the app’s events', () => {
    const fake = fakeController();
    setHostControllerForTests(fake);
    renderWithDevice(<Probe />, { status: status(), control: control() });
    act(() => {
      eventBus.emit('serialLog', FRAME);
      eventBus.emit('connectionChange', false);
      eventBus.emit('volumeLocked', { name: 'volumeUp', level: 47 });
      eventBus.emit('bridge:open');
      eventBus.emit('bridge:togglePanel', true);
    });
    expect(fake.statusFrame).toHaveBeenCalledWith(FRAME);
    expect(fake.connectionChanged).toHaveBeenCalledWith(false);
    expect(fake.volumeRefused).toHaveBeenCalled();
    expect(fake.openDialog).toHaveBeenCalled();
    expect(fake.togglePanel).toHaveBeenCalledWith(true);
  });

  it('while sharing: a link to the installer asks first, and leaving the page asks too', () => {
    const fake = fakeController('active');
    setHostControllerForTests(fake);
    renderWithDevice(<Probe />, { status: status(), control: control() });
    // Plain DOM anchors: what next-intl's <Link> renders.
    const anchors = [['/en/firmware', 'Firmware installer'], ['/en/guides', 'Guides']].map(([href, text]) => {
      const a = document.createElement('a');
      a.href = href;
      a.textContent = text;
      return document.body.appendChild(a);
    });
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    screen.getByRole('link', { name: 'Firmware installer' }).dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(fake.askFirmware).toHaveBeenCalledWith('/firmware');
    // jsdom would try to navigate: what an app route change does instead.
    const stopNavigation = event => event.preventDefault();
    document.addEventListener('click', stopNavigation);
    const other = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    screen.getByRole('link', { name: 'Guides' }).dispatchEvent(other);
    expect(fake.askFirmware).toHaveBeenCalledTimes(1);
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    window.dispatchEvent(new Event('pagehide'));
    expect(fake.pageHide).toHaveBeenCalled();
    document.removeEventListener('click', stopNavigation);
    anchors.forEach(a => a.remove());
  });

  it('leaving the document tells guests at once, bfcache or not; a page restored from the bfcache ends the share', () => {
    const fake = fakeController('active');
    setHostControllerForTests(fake);
    renderWithDevice(<Probe />, { status: status(), control: control() });
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
    expect(fake.pageHide).toHaveBeenCalledTimes(1);
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }));
    expect(fake.pageHide).toHaveBeenCalledTimes(2);
    expect(fake.stop).not.toHaveBeenCalled();
    // A normal load's pageshow ends nothing.
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
    expect(fake.stop).not.toHaveBeenCalled();
    // Back from the bfcache: guests were told "stopped"; now it really is.
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    expect(fake.stop).toHaveBeenCalledTimes(1);
  });

  it('arriving at the installer by any other route (router.push, Back) asks first', () => {
    const fake = fakeController('active');
    setHostControllerForTests(fake);
    usePathname.mockReturnValue('/guides');
    const { rerender } = renderWithDevice(<Probe />, { status: status(), control: control() });
    expect(fake.askFirmware).not.toHaveBeenCalled();
    usePathname.mockReturnValue('/firmware');
    rerender(<Probe />);
    // Arrived by Back/Forward/push: "Stay here" must land on the page before it.
    expect(fake.askFirmware).toHaveBeenCalledWith(null, '/guides');
  });

  it('a second Share radio while one is starting or the dialog is open is ignored', () => {
    const fake = fakeController('setup');
    setHostControllerForTests(fake);
    renderWithDevice(<Probe />, { status: status(), control: control() });
    act(() => setBridgeState({ busy: true }));
    act(() => { eventBus.emit('bridge:open'); });
    expect(fake.openDialog).not.toHaveBeenCalled();
    act(() => setBridgeState({ busy: false }));
    fake.getSnapshot = () => ({ stage: 'setup', dialogOpen: true });
    act(() => { eventBus.emit('bridge:open'); });
    expect(fake.openDialog).not.toHaveBeenCalled();
    fake.getSnapshot = () => ({ stage: 'setup', dialogOpen: false });
    act(() => { eventBus.emit('bridge:open'); });
    expect(fake.openDialog).toHaveBeenCalledTimes(1);
  });

  it('not sharing: no guards', () => {
    const fake = fakeController('setup');
    setHostControllerForTests(fake);
    renderWithDevice(<Probe />, { status: status(), control: control() });
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
  });
});

function Probe() {
  useBridgeHost();
  return null;
}
