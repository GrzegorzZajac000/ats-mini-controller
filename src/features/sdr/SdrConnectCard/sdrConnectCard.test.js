/* Contract (no rtl_tcp anywhere): the connect card offers
 * USB receivers and an IQ file from this device, and promises no
 * network source. The Linux driver advice still names rtl_tcp: it is one of
 * the programs that can hold the stick open. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MOBILE_QUERY, TABLET_QUERY } from '@/hooks/useMediaQuery';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { setMedia } from '../../../../tests/setup/browserStubs';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrWorkspace from '../SdrWorkspace/SdrWorkspace';
import SdrConnectCard from './SdrConnectCard';
import CS from './SdrConnectCard.module.scss';

const LOCALES = ['en', 'pl', 'de', 'it'];
const connectMessages = locale => JSON.parse(readFileSync(path.join(process.cwd(), `src/i18n/messages/${locale}/SdrConnect.json`), 'utf8'));

describe('the connect card and rtl_tcp', () => {
  const saved = { status: sdrService.status, error: sdrService.error };
  afterEach(() => {
    Object.assign(sdrService, saved);
    vi.restoreAllMocks();
  });

  it('has no rtl_tcp button and no rtl_tcp text', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.IDLE, error: null });
    renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });
    expect(screen.queryByRole('button', { name: /rtl_tcp/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/rtl_tcp/i)).not.toBeInTheDocument();
  });

  it.each(LOCALES)('%s: rtl_tcp appears only in the Linux "device busy" advice', locale => {
    const messages = connectMessages(locale);
    expect(messages).not.toHaveProperty('rtlTcp');
    const mentions = [];
    const walk = (node, at) => {
      if (typeof node === 'string') {
        if (/rtl_tcp/i.test(node)) mentions.push(at);
        return;
      }
      for (const [key, value] of Object.entries(node)) walk(value, at ? `${at}.${key}` : key);
    };
    walk(messages, '');
    expect(mentions).toEqual(['errors.linuxBusyBody']);
  });
});

/* Contract: a connect in progress never disables the
 * button the user pressed under their focus. The pressed button is busy
 * (Button `loading`: focusable, aria-busy, presses ignored), the others
 * are aria-disabled; when the stick opens, the card gives way to the
 * receiver and focus goes to the frequency field, unless it was somewhere
 * else on the page. */
describe('the connect card while a stick opens', () => {
  const RADIO = { getSampleRate: () => 2400000, isBiasTeeEnabled: () => false, getDevice: () => null };
  const STICK = { label: 'Blog V4', manufacturer: 'RTLSDRBlog', tuner: 'R828D', serialNumber: '7', vendorId: 0x0bda, productId: 0x2838 };
  // The same stick as the browser lists it once granted (USBDevice fields).
  const GRANTED = { productName: 'Blog V4', serialNumber: '7', vendorId: 0x0bda, productId: 0x2838 };
  const saved = { status: sdrService.status, error: sdrService.error, deviceInfo: sdrService.deviceInfo, radio: sdrService.radio };
  let finish;
  beforeEach(() => {
    Object.defineProperty(navigator, 'usb', {
      value: { getDevices: async () => [], addEventListener() {}, removeEventListener() {} },
      configurable: true,
    });
    Object.assign(sdrService, { status: SDR_STATUS.IDLE, error: null, deviceInfo: null, radio: null });
    // A connect that starts, then waits for the test to open the stick.
    vi.spyOn(sdrService, 'connect').mockImplementation(() => {
      sdrService.setStatus(SDR_STATUS.STARTING, null);
      return new Promise(resolve => {
        finish = () => {
          Object.assign(sdrService, { radio: RADIO, deviceInfo: { ...STICK } });
          sdrService.setStatus(SDR_STATUS.RUNNING, null);
          resolve(true);
        };
      });
    });
  });
  afterEach(() => {
    delete navigator.usb;
    Object.assign(sdrService, saved);
    vi.restoreAllMocks();
  });

  it('keeps the pressed button focusable and busy, the others aria-disabled, and starts one connect', async () => {
    navigator.usb.getDevices = async () => [GRANTED];
    renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });
    const pair = await screen.findByRole('button', { name: 'Pair another receiver' });
    pair.focus();
    fireEvent.click(pair);
    await act(async () => {});
    expect(pair).toHaveFocus();
    expect(pair).not.toBeDisabled();
    expect(pair).toHaveAttribute('aria-busy', 'true');
    expect(pair).toHaveAttribute('aria-disabled', 'true');
    const other = screen.getByRole('button', { name: 'Connect Blog V4' });
    expect(other).not.toBeDisabled();
    expect(other).toHaveAttribute('aria-disabled', 'true');
    expect(other).not.toHaveAttribute('aria-busy');
    fireEvent.click(pair);
    fireEvent.click(other);
    expect(sdrService.connect).toHaveBeenCalledTimes(1);
    await act(async () => finish());
  });

  it('moves focus from the card to the frequency field once the receiver shows', async () => {
    renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    const pair = await screen.findByRole('button', { name: 'Choose your receiver' });
    pair.focus();
    fireEvent.click(pair);
    await act(async () => {});
    await act(async () => finish());
    expect(await screen.findByTestId('sdr-workspace')).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveFocus();
  });

  it('leaves focus alone when it is elsewhere on the page as the receiver shows', async () => {
    renderWithDevice(<><button type="button">Elsewhere</button><SdrWorkspace /></>, { wrapper: SdrProvider });
    fireEvent.click(await screen.findByRole('button', { name: 'Choose your receiver' }));
    await act(async () => {});
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    elsewhere.focus();
    await act(async () => finish());
    expect(await screen.findByTestId('sdr-workspace')).toBeInTheDocument();
    expect(elsewhere).toHaveFocus();
  });
});

/* Contract: on a phone the card's lead says how a
 * stick reaches a phone (a USB-C OTG adapter) instead of the desktop lead;
 * the driver help stays tabs at every width (one pattern; the tab row
 * scrolls sideways), and under it a footnote says that iPhone and iPad
 * cannot use the receiver (Safari has no WebUSB), at every width. */
describe('the connect card on phones', () => {
  const DESKTOP_LEAD = /^Plug the stick in, then choose it in the browser's USB dialog\./;
  const PHONE_LEAD = 'Plug the receiver into the phone with a USB-C OTG adapter, then choose it in the dialog.';
  const IOS = 'iPhone and iPad: Safari has no WebUSB, so a USB receiver cannot be used there. You can still open an IQ file.';
  const saved = { status: sdrService.status, error: sdrService.error };
  afterEach(() => Object.assign(sdrService, saved));

  const render = () => {
    Object.assign(sdrService, { status: SDR_STATUS.IDLE, error: null });
    return renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });
  };
  const helpCard = () => document.getElementById('sdr-driver-help');

  it('a phone gets the OTG lead instead of the desktop one', () => {
    setMedia({ [MOBILE_QUERY]: true });
    render();
    const card = screen.getByTestId('sdr-connect');
    expect(within(card).getByText(PHONE_LEAD)).toBeInTheDocument();
    expect(within(card).queryByText(DESKTOP_LEAD)).not.toBeInTheDocument();
  });

  it.each([['desktop', {}], ['tablet', { [TABLET_QUERY]: true }]])('a %s keeps the desktop lead', (_, media) => {
    setMedia(media);
    render();
    const card = screen.getByTestId('sdr-connect');
    expect(within(card).getByText(DESKTOP_LEAD)).toBeInTheDocument();
    expect(within(card).queryByText(PHONE_LEAD)).not.toBeInTheDocument();
  });

  it.each([['phone', { [MOBILE_QUERY]: true }], ['tablet', { [TABLET_QUERY]: true }], ['desktop', {}]])('on a %s the help is tabs, with the iOS note under them', (_, media) => {
    setMedia(media);
    render();
    const help = helpCard();
    const tablist = within(help).getByRole('tablist', { name: 'Before you connect' });
    const note = within(help).getByText(IOS);
    // After the tabs and their panels, in reading order.
    expect(tablist.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const panel of help.querySelectorAll('[role="tabpanel"]')) {
      expect(panel.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });
});

/* Contract: the card's choice is explicit (WCAG
 * 3.3.2). With no stick granted to this browser there is one primary
 * button, "Choose your receiver" (the browser's USB dialog). With sticks
 * granted, the list "Receivers this browser may use" has a Connect button on
 * each plugged-in row (named after its stick: "Connect Blog V4") and a
 * secondary "Pair another receiver" opens the dialog for a new one; a
 * remembered stick that is not plugged in is a row without a button. On a
 * desktop the page is two columns: connect and what-is at the start, "Before
 * you connect" at the end, so the help is above the fold. */
describe('the connect card: one explicit way in', () => {
  const saved = { status: sdrService.status, error: sdrService.error };
  const stick = (serialNumber, productName) => ({ productName, serialNumber, vendorId: 0x0bda, productId: 0x2838 });
  let granted = [];
  beforeEach(() => {
    granted = [];
    Object.defineProperty(navigator, 'usb', {
      value: { getDevices: async () => granted, addEventListener() {}, removeEventListener() {} },
      configurable: true,
    });
    Object.assign(sdrService, { status: SDR_STATUS.IDLE, error: null });
  });
  afterEach(() => {
    delete navigator.usb;
    Object.assign(sdrService, saved);
    window.localStorage.removeItem('ats-mini-sdr-paired');
    vi.restoreAllMocks();
  });

  const render = () => renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });

  it('no stick granted: one primary "Choose your receiver", no list, no second button', async () => {
    const connect = vi.spyOn(sdrService, 'connect').mockResolvedValue(false);
    const { user } = render();
    const card = screen.getByTestId('sdr-connect');
    await act(async () => {});
    const choose = within(card).getByRole('button', { name: 'Choose your receiver' });
    expect(within(card).queryByRole('list', { name: 'Receivers this browser may use' })).not.toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Pair another receiver' })).not.toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: /^Connect/ })).not.toBeInTheDocument();
    await user.click(choose);
    expect(connect).toHaveBeenCalledWith(null, undefined);
  });

  // The sample rate is chosen on
  // the connect card, preselected to 1.8 MS/s (measured stable on the real
  // stick), and the choice travels with the connect.
  it('offers a sample-rate select preselected to 1.8 MS/s and connects with the chosen rate', async () => {
    const connect = vi.spyOn(sdrService, 'connect').mockResolvedValue(false);
    const { user } = render();
    const select = within(screen.getByTestId('sdr-connect')).getByRole('combobox', { name: 'Sample rate' });
    expect(select).toHaveValue('1800000');
    expect(within(select).getByRole('option', { name: '1.8 MS/s' })).toBeInTheDocument();
    await user.selectOptions(select, '2400000');
    await user.click(screen.getByRole('button', { name: 'Choose your receiver' }));
    expect(connect).toHaveBeenCalledWith(null, { sampleRate: 2_400_000 });
  });

  // A known stick keeps its stored rate.
  it('preselects the stored rate of a known stick and sends no rate unless the user changes it', async () => {
    granted = [stick('1', 'Blog V4')];
    vi.spyOn(sdrService, 'storedSampleRate').mockReturnValue(2_400_000);
    const connect = vi.spyOn(sdrService, 'connect').mockResolvedValue(false);
    const { user } = render();
    const select = await screen.findByRole('combobox', { name: 'Sample rate' });
    await vi.waitFor(() => expect(select).toHaveValue('2400000'));
    await user.click(screen.getByRole('button', { name: 'Connect Blog V4' }));
    expect(connect.mock.calls[0][1]).toBeUndefined();
    await user.selectOptions(select, '1024000');
    await user.click(screen.getByRole('button', { name: 'Connect Blog V4' }));
    expect(connect.mock.calls[1][1]).toEqual({ sampleRate: 1_024_000 });
  });

  it('two sticks granted: a Connect per row, named after its stick, and "Pair another receiver"', async () => {
    granted = [stick('1', 'Blog V4'), stick('2', 'NESDR Smart')];
    const connect = vi.spyOn(sdrService, 'connect').mockResolvedValue(false);
    const { user } = render();
    const list = await screen.findByRole('list', { name: 'Receivers this browser may use' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByRole('button', { name: 'Connect Blog V4' })).toBeInTheDocument();
    expect(within(rows[1]).getByRole('button', { name: 'Connect NESDR Smart' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pair another receiver' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Choose your receiver' })).not.toBeInTheDocument();
    await user.click(within(rows[1]).getByRole('button', { name: 'Connect NESDR Smart' }));
    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect.mock.calls[0][0]).toBe(granted[1]);
    await user.click(screen.getByRole('button', { name: 'Pair another receiver' }));
    expect(connect).toHaveBeenLastCalledWith(null, undefined);
  });

  it('a remembered stick that is not plugged in is a row without a button; the choice stays "Choose your receiver"', async () => {
    window.localStorage.setItem('ats-mini-sdr-paired', JSON.stringify({
      sticks: [{ vendorId: 0x0bda, productId: 0x2838, serialNumber: '9', label: 'Old V3', tuner: 'R820T', lastUsed: null }],
    }));
    render();
    const list = await screen.findByRole('list', { name: 'Receivers this browser may use' });
    const row = within(list).getByRole('listitem');
    expect(row).toHaveTextContent('Old V3');
    expect(row).toHaveTextContent('Not plugged in');
    expect(within(row).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose your receiver' })).toBeInTheDocument();
  });

  it('desktop: two columns, the connect and what-is cards at the start, the driver help at the end', () => {
    render();
    const page = screen.getByTestId('sdr-connect');
    expect(page).toHaveClass(CS.page);
    const [start, end] = [page.querySelector(`.${CS.startColumn}`), page.querySelector(`.${CS.endColumn}`)];
    expect(start).not.toBeNull();
    expect(end).not.toBeNull();
    expect(within(start).getByRole('heading', { name: 'Connect an RTL-SDR' })).toBeInTheDocument();
    expect(within(start).getByRole('heading', { name: 'What is the RTL-SDR mode?' })).toBeInTheDocument();
    expect(end.contains(document.getElementById('sdr-driver-help'))).toBe(true);
    // Reading order: connecting first, the help after it (WCAG 1.3.2).
    expect(start.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

/* Contract (WCAG 3.3.2): the driver help never tells the user
 * to press a button the card does not show. With no stick granted there is
 * no "Connect", so no help text names the locale's Connect label. While a
 * stick opens without a press on the card (the lost banner's reopen; an
 * error banner's Try again is the card's own, its
 * button busy), no row says it is the one opening: none is busy, every way
 * in waits (aria-disabled). */
describe('the connect card: what the help and the waiting state say', () => {
  it.each(LOCALES)('%s: the driver help names no Connect button', locale => {
    const m = connectMessages(locale);
    const windows = Object.keys(m).filter(key => /^windowsStep\d+$/.test(key));
    expect(windows.length).toBeGreaterThanOrEqual(5);
    for (const key of [...windows, 'macosBody', 'androidBody', 'chromeosBody']) {
      expect(m[key], key).not.toContain(m.connect);
    }
  });

  const saved = { status: sdrService.status, error: sdrService.error };
  afterEach(() => {
    delete navigator.usb;
    Object.assign(sdrService, saved);
  });

  it('a connect started elsewhere marks no row busy; every way in waits', async () => {
    const granted = [{ productName: 'Blog V4', serialNumber: 'A 1', vendorId: 0x0bda, productId: 0x2838 }, { productName: 'NESDR', serialNumber: null, vendorId: 0x0bda, productId: 0x2838 }];
    Object.defineProperty(navigator, 'usb', {
      value: { getDevices: async () => granted, addEventListener() {}, removeEventListener() {} },
      configurable: true,
    });
    Object.assign(sdrService, { status: SDR_STATUS.IDLE, error: null });
    renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });
    const list = await screen.findByRole('list', { name: 'Receivers this browser may use' });
    act(() => sdrService.setStatus(SDR_STATUS.STARTING, null));
    const card = screen.getByTestId('sdr-connect');
    expect(card.querySelector('[aria-busy="true"]')).toBeNull();
    for (const button of [...within(list).getAllByRole('button'), screen.getByRole('button', { name: 'Pair another receiver' })]) {
      expect(button).toHaveAttribute('aria-disabled', 'true');
    }
    // A serial with a space and a stick without one still give each row a
    // valid, unique name.
    expect(within(list).getByRole('button', { name: 'Connect Blog V4' })).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: 'Connect NESDR' })).toBeInTheDocument();
    const ids = [...card.querySelectorAll('[id]')].map(el => el.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every(id => !/\s/.test(id))).toBe(true);
  });
});

/* Contract: Zadig is a Windows tool, so its guide
 * button sits on the Windows tab only, never in another system's panel. */
describe('the driver help: Zadig only on the Windows tab', () => {
  const saved = { status: sdrService.status, error: sdrService.error };
  afterEach(() => Object.assign(sdrService, saved));

  // The Windows tab's guide is the app's own getting-started
  // guide (a plain link in the page's locale), Zadig's page the download.
  it('the Windows tab links the app\'s own guide and Zadig\'s download page', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.IDLE, error: null });
    const { user } = renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });
    const help = document.getElementById('sdr-driver-help');
    await user.click(within(help).getByRole('tab', { name: 'Windows' }));
    const panel = within(help).getByRole('tabpanel', { name: 'Windows' });
    expect(within(panel).getByRole('link', { name: 'Step-by-step guide' })).toHaveAttribute('href', '/en/guides/rtl-sdr-getting-started');
    expect(within(panel).getByRole('link', { name: /Download Zadig/ })).toHaveAttribute('href', 'https://zadig.akeo.ie/');
    expect(within(panel).getAllByRole('listitem').map(li => li.textContent).join(' ')).toMatch(/Interface 0.*0BDA 2838/);
  });

  it.each(['Linux', 'macOS', 'Android', 'ChromeOS'])('the %s tab shows no Zadig button', async name => {
    Object.assign(sdrService, { status: SDR_STATUS.IDLE, error: null });
    const { user } = renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });
    const help = document.getElementById('sdr-driver-help');
    await user.click(within(help).getByRole('tab', { name }));
    expect(within(help).queryByRole('link', { name: /Zadig/ })).not.toBeInTheDocument();
    await user.click(within(help).getByRole('tab', { name: 'Windows' }));
    expect(within(help).getByRole('link', { name: /Zadig/ })).toBeInTheDocument();
  });
});

/* Contract: the connect card's second way
 * in is "Open an IQ file", a secondary button under the receivers block,
 * described by what it opens and where the file stays. Dropping files on the
 * card opens them through the same flow (an extra: the button stays the
 * way in, 2.5.7). The file needs no WebUSB: without navigator.usb the stick
 * buttons stay unavailable with their note while the file button works.
 * While a connect runs it waits like every other way in (aria-disabled,
 * focusable). A refusal is one alert in the card; a file that opened
 * explains its own failure, so the card's stick error is not shown too. */
describe('the connect card: Open an IQ file', () => {
  const saved = { status: sdrService.status, error: sdrService.error };
  const HINT = 'WAV, RF64, SigMF or raw IQ. The file stays on this device.';
  beforeEach(() => {
    Object.defineProperty(navigator, 'usb', {
      value: { getDevices: async () => [], addEventListener() {}, removeEventListener() {} },
      configurable: true,
    });
    Object.assign(sdrService, { status: SDR_STATUS.IDLE, error: null });
  });
  afterEach(() => {
    delete navigator.usb;
    Object.assign(sdrService, saved);
    vi.restoreAllMocks();
  });

  const render = () => renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });

  it('offers "Open an IQ file" after the receivers block, described by its formats and privacy', async () => {
    render();
    const card = screen.getByTestId('sdr-connect');
    const button = within(card).getByRole('button', { name: 'Open an IQ file' });
    expect(button).toHaveAccessibleDescription(HINT);
    expect(within(card).getByText(HINT)).toBeInTheDocument();
    const choose = within(card).getByRole('button', { name: 'Choose your receiver' });
    expect(choose.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const input = card.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    const click = vi.spyOn(input, 'click');
    fireEvent.click(button);
    expect(click).toHaveBeenCalledOnce();
  });

  it('files dropped on the card go to the same flow', async () => {
    const probe = vi.spyOn(sdrService, 'probeIqFile').mockResolvedValue({ ok: false, reason: 'notIq' });
    render();
    const card = screen.getByTestId('sdr-connect');
    const dropped = new File([new Uint8Array(8)], 'notes.txt');
    fireEvent.dragOver(card, { dataTransfer: { files: [dropped], types: ['Files'] } });
    await act(async () => {
      fireEvent.drop(card, { dataTransfer: { files: [dropped], types: ['Files'] } });
    });
    expect(probe).toHaveBeenCalledWith([dropped]);
    const alerts = await within(card).findAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent('notes.txt is not an IQ recording');
    expect(within(card).getByRole('button', { name: 'Choose again' })).toBeInTheDocument();
  });

  it('cancels a file dropped anywhere else on the page while the card shows (the tab would open it)', () => {
    const { unmount } = render();
    const stray = new Event('drop', { bubbles: true, cancelable: true });
    document.body.dispatchEvent(stray);
    expect(stray.defaultPrevented).toBe(true);
    unmount();
    const after = new Event('drop', { bubbles: true, cancelable: true });
    document.body.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it('without WebUSB the file button works while the stick button keeps its note', async () => {
    delete navigator.usb;
    const probe = vi.spyOn(sdrService, 'probeIqFile').mockResolvedValue({ ok: false, reason: 'empty' });
    render();
    const card = screen.getByTestId('sdr-connect');
    expect(within(card).getByRole('button', { name: 'Choose your receiver' })).toBeDisabled();
    expect(screen.getByText(/A USB receiver needs WebUSB:/)).toBeInTheDocument();
    const button = within(card).getByRole('button', { name: 'Open an IQ file' });
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute('aria-disabled');
    const input = card.querySelector('input[type="file"]');
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File([], 'empty.cu8')] } });
    });
    expect(probe).toHaveBeenCalledOnce();
  });

  it('waits like the other ways in while a connect runs (aria-disabled, focusable, presses ignored)', async () => {
    render();
    const button = screen.getByRole('button', { name: 'Open an IQ file' });
    const input = screen.getByTestId('sdr-connect').querySelector('input[type="file"]');
    const click = vi.spyOn(input, 'click');
    act(() => sdrService.setStatus(SDR_STATUS.STARTING, null));
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    fireEvent.click(button);
    expect(click).not.toHaveBeenCalled();
  });

  it('a failed open is said once, by the file flow, not again by the stick error banner', async () => {
    const probe = { container: 'wav', name: 'x.wav', complete: true, sampleRate: 1e6, centreHz: 1e8, sampleFormat: 'cu8', data: {} };
    vi.spyOn(sdrService, 'probeIqFile').mockResolvedValue({ ok: true, probe });
    vi.spyOn(sdrService, 'openIqFile').mockImplementation(async () => {
      sdrService.setStatus(SDR_STATUS.ERROR, { code: 'transfer', detail: 'read failed' });
      return { ok: false, reason: 'failed' };
    });
    render();
    const card = screen.getByTestId('sdr-connect');
    await act(async () => {
      fireEvent.change(card.querySelector('input[type="file"]'), { target: { files: [new File([], 'x.wav')] } });
    });
    const alerts = await within(card).findAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent('x.wav would not play');
    expect(screen.queryByTestId('sdr-error-transfer')).toBeNull();
  });
});

/* Contract:
 * an error banner's Try again opens the stick the failed attempt chose AS
 * THE BROWSER HOLDS IT NOW (a replug or Zadig's driver swap leaves the old
 * handle failing for ever), and the banner stays through the reopen with
 * that button busy and focused. A repeat failure keeps focus where it was
 * and says something new (the attempt; for WinUSB the other causes). "Show
 * me how" lands focus on the Windows steps. A device list the browser
 * refuses leaves no unhandled rejection. Focus never ends on <body>. */
describe('the connect card: a retry from an error banner', () => {
  const saved = { status: sdrService.status, error: sdrService.error };
  const winusb = () => ({ code: 'winusb', detail: 'USB transfer failed during open device', cause: 'NetworkError' });
  const FRESH = Object.freeze({ productName: 'Blog V4', serialNumber: '7', vendorId: 0x0bda, productId: 0x2838 });
  let usbListeners;
  beforeEach(() => {
    usbListeners = {};
    Object.defineProperty(navigator, 'usb', {
      value: {
        getDevices: async () => [],
        addEventListener(type, fn) { usbListeners[type] = fn; },
        removeEventListener() {},
      },
      configurable: true,
    });
  });
  afterEach(() => {
    delete navigator.usb;
    Object.assign(sdrService, saved);
    window.localStorage.removeItem('ats-mini-sdr-paired');
    vi.restoreAllMocks();
  });

  // A connect that starts, then ends as the test says (fail with a fresh
  // error of the same code, or end idle as a closed picker does).
  const reopening = () => {
    const end = {};
    const connect = vi.spyOn(sdrService, 'connect').mockImplementation(() => {
      sdrService.setStatus(SDR_STATUS.STARTING, null);
      return new Promise(resolve => {
        end.fail = error => { sdrService.setStatus(SDR_STATUS.ERROR, error); resolve(false); };
        end.cancel = () => { sdrService.setStatus(SDR_STATUS.IDLE, null); resolve(false); };
      });
    });
    return { connect, end };
  };
  const showing = error => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error });
    return renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });
  };

  it('Try again connects with the stick as the browser holds it now, and with nothing (the picker) when there is none', async () => {
    const resolve = vi.spyOn(sdrService, 'resolvePendingDevice').mockResolvedValueOnce(FRESH).mockResolvedValueOnce(null);
    const connect = vi.spyOn(sdrService, 'connect').mockResolvedValue(false);
    const { user } = showing(winusb());
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenLastCalledWith(FRESH, undefined);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(connect).toHaveBeenLastCalledWith(null, undefined);
    // Never the stale string 'pending': connect gets a device or null.
    expect(connect.mock.calls.every(([device]) => device !== 'pending')).toBe(true);
  });

  it('Continue with basic mode reopens the same way, in basic mode', async () => {
    vi.spyOn(sdrService, 'resolvePendingDevice').mockResolvedValue(FRESH);
    const connect = vi.spyOn(sdrService, 'connect').mockResolvedValue(false);
    const { user } = showing({ code: 'unknown-tuner', detail: 'Unsupported tuner' });
    await user.click(screen.getByRole('button', { name: 'Continue with basic mode' }));
    expect(connect).toHaveBeenLastCalledWith(FRESH, { basicMode: true });
  });

  it('keeps the banner, its Try again busy and focused, through the reopen; a repeat failure keeps focus and says something new', async () => {
    vi.spyOn(sdrService, 'resolvePendingDevice').mockResolvedValue(FRESH);
    const { end } = reopening();
    showing(winusb());
    const banner = await screen.findByTestId('sdr-error-winusb');
    const retry = within(banner).getByRole('button', { name: 'Try again' });
    const first = banner.textContent;
    expect(banner).not.toHaveTextContent(/Attempt \d/);
    retry.focus();
    fireEvent.click(retry);
    await act(async () => {});
    // Through the reopen: the same banner, the pressed button busy and focused.
    expect(screen.getByTestId('sdr-error-winusb')).toBe(banner);
    expect(retry).toHaveFocus();
    expect(retry).toHaveAttribute('aria-busy', 'true');
    // Every other way in waits (aria-disabled, focusable).
    expect(screen.getByRole('button', { name: 'Choose your receiver' })).toHaveAttribute('aria-disabled', 'true');

    await act(async () => end.fail(winusb()));
    expect(screen.getByTestId('sdr-error-winusb')).toBe(banner);
    expect(retry).toHaveFocus();
    expect(retry).not.toHaveAttribute('aria-busy');
    // The alert's text changed, so it is announced again (it is the same
    // element now, no remount to do it).
    expect(banner).toHaveAttribute('role', 'alert');
    expect(banner.textContent).not.toBe(first);
    expect(banner).toHaveTextContent('Attempt 2 failed as well.');
    expect(banner).toHaveTextContent('Only one program can open the stick');
    expect(banner).toHaveTextContent('Interface 0 (not Interface 1)');
    expect(within(banner).getByRole('button', { name: 'Copy details' })).toBeInTheDocument();

    fireEvent.click(retry);
    await act(async () => {});
    await act(async () => end.fail(winusb()));
    expect(banner).toHaveTextContent('Attempt 3 failed as well.');
    expect(retry).toHaveFocus();
  });

  it('Copy details copies the message and the browser error class', async () => {
    const { user } = showing({ code: 'transfer', detail: 'USB transfer failed during start', cause: 'InvalidStateError' });
    // user-event puts its own clipboard on navigator at setup.
    const writeText = vi.spyOn(navigator.clipboard, 'writeText');
    await user.click(screen.getByRole('button', { name: 'Copy details' }));
    expect(writeText).toHaveBeenCalledWith('USB transfer failed during start (InvalidStateError)');
  });

  // Production 2026-12-14 (linux-busy-SecurityError): on Linux Chromium
  // rejects USBDevice.open() with SecurityError "Access denied" when the
  // user may not open the device node (no udev rule, or a snap Chromium
  // without raw-usb). Blacklisting the DVB driver does not fix that: the
  // banner names the permission and copies the udev rule instead.
  it('linux-busy from a SecurityError: the access advice and the udev rule, not the blacklist', async () => {
    const { user } = showing({ code: 'linux-busy', detail: 'Access denied.', cause: 'SecurityError' });
    const banner = screen.getByTestId('sdr-error-linux-busy');
    expect(banner).toHaveTextContent('Linux does not let the browser open the stick');
    expect(banner).toHaveTextContent('snap connect chromium:raw-usb');
    expect(banner).not.toHaveTextContent('dvb_usb_rtl28xxu');
    expect(within(banner).queryByRole('button', { name: 'Copy the blacklist command' })).toBeNull();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText');
    await user.click(within(banner).getByRole('button', { name: 'Copy the udev rule' }));
    expect(writeText).toHaveBeenCalledWith('SUBSYSTEM=="usb", ATTRS{idVendor}=="0bda", ATTRS{idProduct}=="2838", MODE="0660", TAG+="uaccess"');
    expect(within(banner).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(within(banner).getByRole('button', { name: 'Send a report' })).toBeInTheDocument();
  });

  // The banner shows no rule, only its Copy button: the copy must not point
  // at a rule "below" that is not there.
  it.each(LOCALES)('%s: the access advice does not point at a rule shown below', locale => {
    expect(connectMessages(locale).errors.linuxAccessBody).not.toMatch(/below|poniż|unten|sotto/i);
  });

  it('linux-busy from any other class keeps the busy advice and the blacklist command', () => {
    showing({ code: 'linux-busy', detail: 'Unable to claim interface.', cause: 'NetworkError' });
    const banner = screen.getByTestId('sdr-error-linux-busy');
    expect(banner).toHaveTextContent('dvb_usb_rtl28xxu');
    expect(within(banner).getByRole('button', { name: 'Copy the blacklist command' })).toBeInTheDocument();
  });

  // Production 2026-12-13: one Linux user pressed Try again five times after
  // the blacklist alone. A blacklist only stops the next autoload: the
  // dvb_usb_rtl28xxu module already loaded keeps the stick until it is
  // unloaded (or the machine reboots), so the copied command unloads it too
  // and the banner says so.
  it('the Linux busy banner copies a command that also unloads the loaded DVB driver', async () => {
    const { user } = showing({ code: 'linux-busy', detail: 'Unable to claim interface.', cause: 'NetworkError' });
    const banner = await screen.findByTestId('sdr-error-linux-busy');
    expect(banner).toHaveTextContent('sudo modprobe -r dvb_usb_rtl28xxu');
    const writeText = vi.spyOn(navigator.clipboard, 'writeText');
    await user.click(within(banner).getByRole('button', { name: 'Copy the blacklist command' }));
    expect(writeText).toHaveBeenCalledWith(
      "echo 'blacklist dvb_usb_rtl28xxu' | sudo tee /etc/modprobe.d/rtl-sdr.conf && sudo modprobe -r dvb_usb_rtl28xxu",
    );
  });

  it.each(LOCALES)('%s: the Linux busy advice names the unload command', locale => {
    expect(connectMessages(locale).errors.linuxBusyBody).toContain('sudo modprobe -r dvb_usb_rtl28xxu');
  });

  it('a different code starts the count again', async () => {
    vi.spyOn(sdrService, 'resolvePendingDevice').mockResolvedValue(FRESH);
    const { end } = reopening();
    showing(winusb());
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await act(async () => {});
    await act(async () => end.fail({ code: 'transfer', detail: 'x' }));
    const banner = screen.getByTestId('sdr-error-transfer');
    expect(banner).not.toHaveTextContent(/Attempt \d/);
  });

  it('a reopen that ends without a stick (the picker closed) leaves focus on the card, never on <body>', async () => {
    vi.spyOn(sdrService, 'resolvePendingDevice').mockResolvedValue(null);
    const { end } = reopening();
    showing(winusb());
    const retry = screen.getByRole('button', { name: 'Try again' });
    retry.focus();
    fireEvent.click(retry);
    await act(async () => {});
    await act(async () => end.cancel());
    expect(screen.queryByTestId('sdr-error-winusb')).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByRole('button', { name: 'Choose your receiver' })).toHaveFocus();
    expect(screen.getByRole('status')).toHaveTextContent('No stick chosen.');
  });

  it('"Show me how" moves focus to the Windows steps, from another tab and when Windows is already shown', async () => {
    const { user } = showing(winusb());
    const help = document.getElementById('sdr-driver-help');
    await user.click(within(help).getByRole('tab', { name: 'Linux' }));
    await user.click(screen.getByRole('button', { name: 'Show me how' }));
    const panel = within(help).getByRole('tabpanel', { name: 'Windows' });
    expect(panel).toBeVisible();
    expect(panel).toHaveFocus();
    screen.getByRole('button', { name: 'Show me how' }).focus();
    await user.click(screen.getByRole('button', { name: 'Show me how' }));
    expect(panel).toHaveFocus();
  });

  it('the banner passes axe, busy or not', async () => {
    const { default: axe } = await import('axe-core');
    vi.spyOn(sdrService, 'resolvePendingDevice').mockResolvedValue(FRESH);
    const { end } = reopening();
    showing(winusb());
    const scan = async () => (await axe.run(screen.getByTestId('sdr-error-winusb'), { rules: { 'color-contrast': { enabled: false } } })).violations.map(v => v.id);
    expect(await scan()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await act(async () => {});
    expect(await scan()).toEqual([]);
    await act(async () => end.fail(winusb()));
    expect(await scan()).toEqual([]);
  });

  it('a device list the browser refuses (SecurityError) leaves no unhandled rejection; remembered sticks and the way in stay', async () => {
    window.localStorage.setItem('ats-mini-sdr-paired', JSON.stringify({
      sticks: [{ vendorId: 0x0bda, productId: 0x2838, serialNumber: '9', label: 'Old V3', tuner: 'R820T', lastUsed: null }],
    }));
    const paired = vi.spyOn(sdrService, 'getPairedDevices').mockRejectedValue(new DOMException('Access to the feature "usb" is disallowed by permissions policy.', 'SecurityError'));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      Object.assign(sdrService, { status: SDR_STATUS.IDLE, error: null });
      renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });
      const list = await screen.findByRole('list', { name: 'Receivers this browser may use' });
      expect(within(list).getByRole('listitem')).toHaveTextContent('Old V3');
      expect(screen.getByRole('button', { name: 'Choose your receiver' })).toBeEnabled();
      // A USB plug event asks again, and is refused again.
      await act(async () => { usbListeners.connect(); });
      await new Promise(resolve => { setTimeout(resolve, 0); });
      expect(paired).toHaveBeenCalledTimes(2);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});
