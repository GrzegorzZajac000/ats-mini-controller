import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { resetConsentForTests, saveChoice } from '@/consent/consentStore';
import { startAnalytics } from '@/analytics/track';
import help from '@/i18n/messages/en/HelpConnect.json';
import panel from '@/i18n/messages/en/ConnectionPanel.json';
import connectCopy from '@/i18n/messages/en/Connect.json';
import { portLockName } from '@/services/portLock';
import { createFakeLocks } from '../../../../tests/unit/helpers/fakeLocks';
import { DeviceContexts, makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../../tests/utils/contexts';
import ConnectCard from './ConnectCard';
import { isLinuxBrowser } from '@/functions/linuxBrowser';
import { connectHint } from './ConnectHelp';

// What the Connect card says after a press. The wording lives in the lazy
// HelpConnect namespace (loaded by HelpMessages), so text is awaited.

const at = (object, key) => key.split('.').reduce((node, part) => node?.[part], object);
const card = (serial = {}) => renderWithDevice(<ConnectCard />, { control: makeDeviceControl({ serial }) });
const region = () => screen.getAllByRole('status').find(el => el.closest('section'));
const reportButton = () => screen.queryByRole('button', { name: 'Send a report' });
// The card under its own device contexts, so a rerender with another
// transport updates the same card instead of remounting it.
const withControl = control => <DeviceContexts status={makeDeviceStatus()} control={control}><ConnectCard /></DeviceContexts>;
const cardSection = () => document.querySelector('[data-connect-card]');
const notListedButton = () => screen.queryByRole('button', { name: help.notListed });

// A chooser closed without a choice, as ConnectionService reports it: a
// start and a failed end with no error between them.
const cancel = transport => act(() => {
  eventBus.emit('connectStart', { transport });
  eventBus.emit('connectDone', { transport, ok: false, deviceKey: null });
});
const fail = (transport, info) => act(() => {
  eventBus.emit('connectStart', { transport });
  eventBus.emit(transport === 'ble' ? 'bleConnectError' : 'usbConnectError', info);
  eventBus.emit('connectDone', { transport, ok: false, deviceKey: null });
});

const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 10); }));

const sent = () => (window.dataLayer ?? []).map(a => [...a]).filter(a => a[0] === 'event');
const features = () => sent().filter(a => a[1] === 'feature_use').map(a => a[2].feature);

beforeEach(() => {
  window.localStorage.clear();
  resetConsentForTests();
  window.dataLayer = undefined;
  window.gtag = undefined;
});

afterEach(() => {
  delete navigator.locks;
  delete navigator.userAgentData;
  vi.unstubAllEnvs();
});

describe('before the press', () => {
  it('each option names the radio setting it needs', () => {
    card();
    const group = screen.getByRole('group', { name: 'Connection' });
    expect(within(group).getByRole('radio', { name: /USB serial/ })).toHaveAccessibleDescription(/USB Port → Ad hoc/);
    expect(within(group).getByRole('radio', { name: /Bluetooth LE/ })).toHaveAccessibleDescription(/Bluetooth → Ad hoc/);
    // The browser list lives in the footer note once, not in the option.
    expect(connectCopy.bleDescription).not.toMatch(/Chrome/);
  });

  it('says when another tab of this app has a radio, and Connect stays usable', async () => {
    const locks = createFakeLocks();
    Object.defineProperty(navigator, 'locks', { value: locks.manager, configurable: true });
    locks.manager.request(portLockName({ family: 'ats', role: 'controller', device: 'usb:12346:4097', pageId: 'another-tab' }), { mode: 'shared' }, () => new Promise(() => {}));
    await settle(); // granted (the other tab has held it for a while)
    card();
    await waitFor(() => expect(region()).toHaveTextContent(help.otherTab.controller));
    expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled();
  });

  it('asks again when the tab comes back into view', async () => {
    const locks = createFakeLocks();
    Object.defineProperty(navigator, 'locks', { value: locks.manager, configurable: true });
    card();
    await settle();
    expect(region()).toBeEmptyDOMElement();
    locks.manager.request(portLockName({ family: 'ats', role: 'installer', device: 'usb', pageId: 'installer-tab' }), { mode: 'shared' }, () => new Promise(() => {}));
    await settle();
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(region()).toHaveTextContent(help.otherTab.installer));
  });

  it('says nothing without a LockManager (jsdom, older browsers)', async () => {
    card();
    await settle();
    expect(region()).toBeEmptyDOMElement();
  });
});

describe('after a chooser closed without a choice', () => {
  it.each([['usb'], ['ble']])('%s: a quiet line in the permanent live region, focus stays on Connect, help collapsed', async transport => {
    const { user } = card({ transport });
    const live = region();
    const connect = screen.getByRole('button', { name: 'Connect' });
    connect.focus();
    cancel(transport);
    await waitFor(() => expect(live).toHaveTextContent(help.cancelled[transport]));
    expect(region()).toBe(live);
    expect(document.activeElement).toBe(connect);
    expect(reportButton()).toBeNull();
    const toggle = await screen.findByRole('button', { name: help.notListed });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const steps = Object.values(help[`${transport}Steps`]);
    for (const step of steps) expect(screen.queryByText(step)).not.toBeVisible();
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const list = screen.getByRole('list');
    expect(within(list).getAllByRole('listitem').map(li => li.textContent)).toEqual(steps);
    expect(screen.getByRole('link', { name: transport === 'usb' ? help.usbGuideLink : help.bleGuideLink })).toBeInTheDocument();
  });

  it('a press that the service ends false with no error is a cancel (connect() resolves false)', async () => {
    const connect = vi.fn(async () => {
      eventBus.emit('connectStart', { transport: 'usb' });
      eventBus.emit('connectDone', { transport: 'usb', ok: false, deviceKey: null });
      return false;
    });
    const { user } = card({ connect });
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(region()).toHaveTextContent(help.cancelled.usb));
    expect(screen.getByRole('button', { name: 'Connect' })).toHaveFocus();
  });

  it('the USB help carries the charge-only cable advice and the cable link', async () => {
    const { user } = card();
    cancel('usb');
    await user.click(await screen.findByRole('button', { name: help.notListed }));
    expect(screen.getByText(help.usbSteps.cable)).toBeVisible();
    expect(screen.getByRole('link', { name: help.cableLink })).toHaveAttribute('href', expect.stringContaining('/gear/accessories'));
  });

  it('stays across the next press, goes when an error takes over, a connect, or the other transport', async () => {
    const control = makeDeviceControl();
    const { user, rerender } = renderWithDevice(withControl(control));
    cancel('usb');
    await screen.findByRole('button', { name: help.notListed });
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(notListedButton()).toBeInTheDocument();

    fail('usb', { name: 'NetworkError', stage: 'open' });
    await waitFor(() => expect(notListedButton()).toBeNull());

    cancel('usb');
    await screen.findByRole('button', { name: help.notListed });
    act(() => {
      eventBus.emit('connectStart', { transport: 'usb' });
      eventBus.emit('connectDone', { transport: 'usb', ok: true, deviceKey: 'usb:1:2', profileId: null });
    });
    expect(notListedButton()).toBeNull();

    cancel('usb');
    await screen.findByRole('button', { name: help.notListed });
    const section = cardSection();
    rerender(withControl(makeDeviceControl({ serial: { transport: 'ble' } })));
    expect(notListedButton()).toBeNull();
    expect(region()).not.toHaveTextContent(help.cancelled.usb);
    // Back to USB: the help left with the switch and does not come back.
    rerender(withControl(control));
    expect(cardSection()).toBe(section); // the same card, not a remount
    expect(notListedButton()).toBeNull();
    expect(region()).not.toHaveTextContent(help.cancelled.usb);
  });

  it('opening the help is feature_use connect_help_<transport>, once per opening, only with consent', async () => {
    vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
    const { user } = card({ transport: 'ble' });
    cancel('ble');
    const toggle = await screen.findByRole('button', { name: help.notListed });
    await user.click(toggle);
    await user.click(toggle);
    expect(window.dataLayer).toBeUndefined();

    saveChoice({ analytics: true });
    startAnalytics();
    await user.click(toggle); // open
    await user.click(toggle); // close: not use
    expect(features()).toEqual(['connect_help_ble']);
    expect(toggle).toHaveAttribute('data-track', 'connect-help');
  });
});

describe('after a failed attempt', () => {
  const CASES = [
    ['usb', { name: 'NetworkError', stage: 'open' }],
    ['usb', { name: 'busy-tab', stage: 'open' }],
    ['usb', { name: 'busy-installer', stage: 'open' }],
    ['usb', { name: 'no-usb-id', stage: 'open' }],
    ['usb', { name: 'SecurityError', stage: 'picker' }],
    ['usb', { name: 'NotSupportedError', stage: 'api' }],
    ['ble', { name: 'bt-no-adapter', stage: 'picker' }],
    ['ble', { name: 'bt-permission', stage: 'picker' }],
    ['ble', { name: 'bt-disabled', stage: 'picker' }],
    ['ble', { name: 'bt-unsupported', stage: 'picker' }],
    ['ble', { name: 'bt-vanished', stage: 'picker' }],
    ['ble', { name: 'SecurityError', stage: 'picker' }],
    ['ble', { name: 'NotAllowedError', stage: 'picker' }],
    ['ble', { name: 'TypeError', stage: 'picker' }],
    ['ble', { name: 'bt-out-of-range', stage: 'gatt' }],
    ['ble', { name: 'TimeoutError', stage: 'gatt' }],
    ['ble', { name: 'ServiceNotFound', stage: 'gatt' }],
    ['ble', { name: 'bt-notify-unsupported', stage: 'gatt' }],
    ['ble', { name: 'NotSupportedError', stage: 'gatt' }],
    ['ble', { name: 'NetworkError', stage: 'gatt' }],
    ['ble', { name: 'NotSupportedError', stage: 'api' }],
  ];

  // No report where the hint is the whole fix and nothing in the app failed:
  // another tab holds the port, the port is no radio, or the browser has no USB serial or no
  // Bluetooth at all. Written out, not read back from connectHint.
  const NO_REPORT = new Set(['busy-tab', 'busy-installer', 'no-usb-id', 'api:usb', 'api:ble', 'bt-no-adapter', 'bt-disabled', 'bt-unsupported']);
  const reportless = (transport, info) => NO_REPORT.has(info.stage === 'api' ? `api:${transport}` : info.name);

  it.each(CASES)('%s %o: its own hint, and a report offer only where something may be wrong', async (transport, info) => {
    card({ transport });
    fail(transport, info);
    const hint = connectHint({ transport, ...info });
    await waitFor(() => expect(region()).toHaveTextContent(at(help, hint.key)));
    if (reportless(transport, info)) expect(reportButton()).toBeNull();
    else expect(reportButton()).toBeInTheDocument();
    // Never the after-cancel help for a real error.
    expect(notListedButton()).toBeNull();
  });

  it('every hint names a message in all four locales', async () => {
    const locales = await Promise.all(['en', 'pl', 'de', 'it'].map(l => import(`@/i18n/messages/${l}/HelpConnect.json`)));
    for (const [transport, info] of CASES) {
      const { key } = connectHint({ transport, ...info });
      for (const messages of locales) expect(typeof at(messages.default, key), key).toBe('string');
    }
  });

  it('only the generic Bluetooth failures fall back to the generic hint', () => {
    for (const [transport, info] of CASES) {
      const generic = connectHint({ transport, ...info }).key === 'ble.link';
      expect(generic, JSON.stringify(info)).toBe(transport === 'ble' && info.name === 'NetworkError');
    }
  });

  // Chromium refuses the chooser this way when the browser's "Bluetooth
  // devices" site permission is set to never ask: a setting the person can
  // change. The hint names where it lives, not only the USB fallback.
  it('Web Bluetooth switched off in the browser names the setting that turns it back on, in all four locales', async () => {
    const SETTING = {
      en: /Site settings.*Bluetooth devices/,
      pl: /Ustawienia witryn.*Urządzenia Bluetooth/,
      de: /Website-Einstellungen.*Bluetooth-Geräte/,
      it: /Impostazioni sito.*Dispositivi Bluetooth/,
    };
    const { key } = connectHint({ transport: 'ble', name: 'bt-disabled', stage: 'picker' });
    for (const [locale, pattern] of Object.entries(SETTING)) {
      const messages = (await import(`@/i18n/messages/${locale}/HelpConnect.json`)).default;
      expect(at(messages, key), locale).toMatch(pattern);
      expect(at(messages, key), locale).toMatch(/USB/);
    }
  });

  it('a Bluetooth chooser failure never says the radio was found', () => {
    // Any class the transport may emit at the picker stage, known or not.
    for (const name of ['SecurityError', 'NotAllowedError', 'TypeError', 'InvalidStateError', 'NetworkError', 'UnknownError', undefined]) {
      const { key } = connectHint({ transport: 'ble', name, stage: 'picker' });
      expect(key, String(name)).not.toBe('ble.link');
      expect(key, String(name)).toBe('ble.picker');
    }
  });

  it('a failure on one transport offers no report once the other is chosen, and none after switching back', async () => {
    const control = makeDeviceControl();
    const { rerender } = renderWithDevice(withControl(control));
    fail('usb', { name: 'NetworkError', stage: 'open' });
    await waitFor(() => expect(reportButton()).toBeInTheDocument());
    const section = cardSection();
    rerender(withControl(makeDeviceControl({ serial: { transport: 'ble' } })));
    expect(reportButton()).toBeNull();
    rerender(withControl(control));
    expect(cardSection()).toBe(section);
    expect(reportButton()).toBeNull();
    expect(region()).not.toHaveTextContent(help.usb.busy);
  });

  it('a port held in another tab names that tab and nothing about other programs', async () => {
    card();
    fail('usb', { name: 'busy-tab', stage: 'open' });
    await waitFor(() => expect(region()).toHaveTextContent(help.usb.busyTab));
    expect(region()).not.toHaveTextContent(/Another program/);
  });

  it('the Linux line follows a busy port on Linux only', async () => {
    Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'Linux' }, configurable: true });
    const first = card();
    fail('usb', { name: 'NetworkError', stage: 'open' });
    await waitFor(() => expect(region()).toHaveTextContent(help.usb.linux));
    first.unmount();

    Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'macOS' }, configurable: true });
    card();
    fail('usb', { name: 'NetworkError', stage: 'open' });
    await waitFor(() => expect(region()).toHaveTextContent(help.usb.busy));
    expect(region()).not.toHaveTextContent(help.usb.linux);
  });

  it('the live region is one element for the life of the card, through failures and cancels', async () => {
    card();
    const live = region();
    fail('usb', { name: 'NetworkError', stage: 'open' });
    await waitFor(() => expect(live).toHaveTextContent(help.usb.busy));
    cancel('usb');
    await waitFor(() => expect(live).toHaveTextContent(help.cancelled.usb));
    fail('usb', { name: 'busy-tab', stage: 'open' });
    await waitFor(() => expect(live).toHaveTextContent(help.usb.busyTab));
    expect(region()).toBe(live);
  });

  it('the report carries the error class only', async () => {
    const opened = vi.fn();
    eventBus.on('report:open', opened);
    const { user } = card({ transport: 'ble' });
    fail('ble', { name: 'ServiceNotFound', stage: 'gatt' });
    await user.click(await screen.findByRole('button', { name: 'Send a report' }));
    expect(opened).toHaveBeenCalledWith({ source: 'connect_failed', error: { name: 'ServiceNotFound' } });
    eventBus.off('report:open', opened);
  });

  it('the short global line is the fallback the help words replace', () => {
    expect(typeof panel.connectFailed).toBe('string');
    expect(panel).not.toHaveProperty('usbBusyHint');
    expect(panel).not.toHaveProperty('bleHint');
    expect(panel).not.toHaveProperty('usbHint');
  });
});

describe('isLinuxBrowser', () => {
  it.each([
    [{ userAgentData: { platform: 'Linux' } }, true],
    [{ userAgentData: { platform: 'Android' } }, false],
    [{ userAgentData: { platform: 'Chrome OS' } }, false],
    [{ userAgentData: { platform: 'Windows' } }, false],
    [{ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/150.0 Safari/537.36' }, true],
    [{ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 Chrome/150.0 Mobile Safari/537.36' }, false],
    [{ userAgent: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/150.0 Safari/537.36' }, false],
    [{ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/150.0 Safari/537.36' }, false],
    [undefined, false],
  ])('%o -> %s', (nav, expected) => {
    expect(isLinuxBrowser(nav)).toBe(expected);
  });
});
