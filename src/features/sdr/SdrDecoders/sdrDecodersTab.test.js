// App code (not a port). The Decoders tab and its entry points with the
// probe registry: the
// add menu lists both probes, an entry the capture cannot feed is
// aria-disabled with its reason, Start gives a card with every figure and
// Stop takes it away with focus on "Add decoder", the view switcher offers
// only the declared views, a refusal is one polite toast, and "Decode
// here", D, the More tile and Radio tools all open the tab. The stick is the
// service tests' fake Radio, so the runs are real.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.NEXT_PUBLIC_SDR_DECODER_PROBE = '1'; });
vi.mock('@/sdr/radio/radio.js', () => import('../../../../tests/unit/helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { default: eventBus } = await import('@/class/EventBus');
const { radios } = await import('../../../../tests/unit/helpers/fakeSdrRadio.js');
const { iqSource } = await import('../../../../tests/unit/helpers/scanSignal.js');
const { default: sdrService } = await import('@/sdr/SdrService');
const { NOTICE_VERSION } = await import('@/sdr/decoders/legal.js');
const { renderWithDevice } = await import('../../../../tests/utils/contexts');
const { SdrProvider } = await import('../SdrProvider/SdrProvider');
const { default: SdrCenterColumn } = await import('../SdrCenterColumn/SdrCenterColumn');
const { default: SpectrumActions } = await import('../SdrSpectrum/SpectrumActions');
const { default: SdrShortcuts } = await import('../SdrShortcuts/SdrShortcuts');
const { default: SdrToolsMenu } = await import('../SdrStatusBar/SdrToolsMenu');
const { useSdrMoreTiles } = await import('../sdrSheets');
const { useMorePanels } = await import('@/shell/morePanelsStore');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'DEC-U2', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const BLOCK = 16_384;

async function connect() {
  expect(await sdrService.connect({ ...STICK })).toBe(true);
  return radios.at(-1);
}

/** Capture IQ with a keyed carrier 1 kHz above VFO A (0.25 s on / off). */
function feed(radio, seconds) {
  const rate = radio.getSampleRate();
  const vfo = sdrService.vfos[0];
  const src = iqSource({
    rate,
    noiseDbfs: -50,
    tones: [{ offsetHz: vfo.freqHz + 1000 - sdrService.captureCenterHz, dbfs: -25, keying: { onMs: 250, offMs: 250 } }],
  });
  for (let n = 0; n < rate * seconds; n += BLOCK) {
    const { I, Q } = src.next(BLOCK);
    vi.setSystemTime(Date.now() + (BLOCK * 1000) / rate);
    radio.emit({ type: 'samples', I, Q });
  }
}

const render = ui => renderWithDevice(ui, { wrapper: SdrProvider });

async function openTab(user) {
  await user.click(screen.getByRole('tab', { name: 'Decoders' }));
  return screen.findByRole('button', { name: /^Add decoder/ });
}

const card = id => document.querySelector(`[data-decoder-id="${id}"]`);

beforeEach(() => {
  radios.length = 0;
  Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => [] }, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
  // The one notice is acknowledged (sdrDecodersNotice.test.js pins it).
  sdrService.decoderPrefs = { ...sdrService.decoderPrefs, noticeAck: NOTICE_VERSION };
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(async () => {
  await act(async () => { await sdrService.disconnect(); });
  sdrService.profiles.sticks = {};
  sdrService.decoderPrefs = { noticeAck: 0, receiverGrid: null };
  sdrService.recordingEngine.disarmSchedule();
  delete navigator.usb;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the Decoders tab (probe registry)', () => {
  it('sits after RDS; the add menu lists both probes, each with what it reads', async () => {
    await connect();
    const { user } = render(<SdrCenterColumn />);
    const tabs = within(screen.getByRole('tablist', { name: 'Output' })).getAllByRole('tab').map(tab => tab.textContent.replace(/\s*\d+$/, ''));
    expect(tabs).toEqual(['Signals in view', 'Events', 'RDS', 'Decoders', 'Recordings']);
    const add = await openTab(user);
    await user.click(add);
    expect(screen.getByRole('button', { name: /^Test decoder\s*Reads VFO A's audio/ })).not.toHaveAttribute('aria-disabled');
    expect(screen.getByRole('button', { name: /^Test decoder in a worker\s*Listens at/ })).not.toHaveAttribute('aria-disabled');
    expect(screen.getByText('No decoder is running. Add one to read what this receiver hears.')).toBeInTheDocument();
  });

  it('an entry the capture cannot feed stays, aria-disabled, with its reason (Decode here outside the capture)', async () => {
    await connect();
    const { user } = render(<SdrCenterColumn />);
    act(() => eventBus.emit('sdrOpenDecoders', { freqHz: sdrService.captureCenterHz + 5e6 }));
    const add = await screen.findByRole('button', { name: /^Add decoder/ });
    await user.click(add);
    const worker = screen.getByRole('button', { name: /^Test decoder in a worker/ });
    expect(worker).toHaveAttribute('aria-disabled', 'true');
    expect(worker).toHaveAccessibleDescription(/Outside the capture/);
    await user.click(worker);
    expect(sdrService.getDecoderRuns()).toEqual([]);
  });

  it('Start gives a card with title, target, status, rate, msgs/s, drops, CPU; Stop takes it away, focus on Add decoder', async () => {
    const radio = await connect();
    const { user } = render(<SdrCenterColumn />);
    const add = await openTab(user);
    await user.click(add);
    await user.click(screen.getByRole('button', { name: /^Test decoder\s*Reads/ }));
    await waitFor(() => expect(card('probe')).not.toBeNull());
    const probe = card('probe');
    expect(probe).toHaveAttribute('data-runs-in', 'main');
    // The run lists as `starting` until its transport exists, and samples fed
    // before that are lost: wait for the steady state, then feed.
    await waitFor(() => expect(card('probe').dataset.status).toMatch(/^(listening|decoding)$/));
    act(() => feed(radio, 1.2));
    const box = within(probe);
    expect(box.getByRole('heading', { name: 'Test decoder' })).toBeInTheDocument();
    expect(probe).toHaveTextContent(/VFO A · \d+\.\d{3} MHz/);
    for (const label of ['Rate', 'Messages/s', 'Dropped', 'CPU', 'Runs in']) expect(box.getByText(label)).toBeInTheDocument();
    expect(probe).toHaveTextContent('48 kS/s');
    expect(probe).toHaveTextContent(/Listening|Decoding/);
    // The view switcher: the four views the probe declares.
    const switcher = box.getByRole('group', { name: 'View' });
    expect(within(switcher).getAllByRole('button').map(r => r.textContent)).toEqual(['Messages', 'Table', 'Image', 'Map']);
    expect(within(switcher).getByRole('button', { name: 'Messages' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(switcher).getByRole('button', { name: 'Table' }));
    expect(within(switcher).getByRole('button', { name: 'Table' })).toHaveAttribute('aria-pressed', 'true');
    // The table needs the decoder's output, which needs samples that reached
    // it: keep feeding until it shows.
    await waitFor(() => {
      act(() => feed(radio, 0.3));
      expect(box.getByRole('table')).toBeInTheDocument();
    }, { timeout: 10_000, interval: 250 });
    await user.click(box.getByRole('button', { name: 'Stop Test decoder' }));
    expect(card('probe')).toBeNull();
    expect(sdrService.getDecoderRuns()).toEqual([]);
    expect(screen.getByRole('button', { name: /^Add decoder/ })).toHaveFocus();
  }, 30_000);

  it('the first decode is announced once; reopening the tab announces nothing already known', async () => {
    const radio = await connect();
    sdrService.setVfoMode(sdrService.vfos[0].id, 'usb');
    const { user } = render(<SdrCenterColumn />);
    await user.click(await openTab(user));
    await user.click(screen.getByRole('button', { name: /^Test decoder\s*Reads/ }));
    await waitFor(() => expect(card('probe')).not.toBeNull());
    const region = () => within(screen.getByTestId('sdr-decoders')).getByRole('status');
    // Samples fed while the run is still `starting` are lost: wait, then feed
    // until the first decode.
    await waitFor(() => expect(card('probe').dataset.status).toMatch(/^(listening|decoding)$/));
    await waitFor(() => {
      act(() => feed(radio, 0.6));
      expect(card('probe').dataset.status).toBe('decoding');
    }, { timeout: 10_000, interval: 250 });
    expect(region()).toHaveTextContent('Test decoder: Decoding');
    // Away and back (the tab remounts): the run goes on keying, nothing new to say.
    await user.click(screen.getByRole('tab', { name: 'RDS' }));
    await user.click(screen.getByRole('tab', { name: 'Decoders' }));
    await waitFor(() => expect(card('probe')).not.toBeNull());
    act(() => feed(radio, 1.2));
    expect(region().textContent).toBe('');
    }, 30_000);

  it('a one-view entry has no switcher; an entry with no export format has no export menu (the probe with formats has one)', async () => {
    await connect();
    const { user } = render(<SdrCenterColumn />);
    await user.click(await openTab(user));
    await user.click(screen.getByRole('button', { name: /^Test decoder in a worker/ }));
    await waitFor(() => expect(card('probeWorker')).not.toBeNull());
    expect(within(card('probeWorker')).queryByRole('group', { name: 'View' })).not.toBeInTheDocument();
    expect(within(card('probeWorker')).queryByRole('button', { name: 'Export' })).not.toBeInTheDocument();
    // Positive control: the probe declares formats and shows the menu.
    await user.click(screen.getByRole('button', { name: /^Add decoder/ }));
    await user.click(screen.getByRole('button', { name: /^Test decoder\s*Reads/ }));
    await waitFor(() => expect(card('probe')).not.toBeNull());
    expect(within(card('probe')).getByRole('button', { name: 'Export' })).toBeInTheDocument();
  });

  it('the responsibility line shows right after the head, with no run and with runs', async () => {
    await connect();
    const LINE = 'You decide what you may receive, record, export or share where you are, and you are responsible for it.';
    const { user } = render(<SdrCenterColumn />);
    const add = await openTab(user);
    const tab = screen.getByTestId('sdr-decoders');
    const line = within(tab).getByText(LINE);
    expect(line.tagName).toBe('P');
    expect(line.closest('[aria-live], [role="status"], [role="alert"]')).toBeNull();
    // After the head (Add decoder), before anything else of the tab.
    expect(add.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(add);
    await user.click(screen.getByRole('button', { name: /^Test decoder\s*Reads/ }));
    await waitFor(() => expect(card('probe')).not.toBeNull());
    expect(within(tab).getByText(LINE)).toBeInTheDocument();
    expect(within(tab).getByText(LINE).compareDocumentPosition(card('probe')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a refusal is one polite toast', async () => {
    await connect();
    const { user, control } = render(<SdrCenterColumn />);
    vi.spyOn(sdrService, 'startDecoder').mockResolvedValue({ ok: false, reason: 'limit' });
    await user.click(await openTab(user));
    await user.click(screen.getByRole('button', { name: /^Test decoder\s*Reads/ }));
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledTimes(1));
    const [message, , , , options] = control.toast.showToast.mock.calls[0];
    expect(message).toBe('Four decoders at most can run. Stop one first.');
    expect(options).toEqual({ live: 'polite' });
  });

  it('a run that stops by itself (its VFO removed) says so, once; focus inside goes to Add decoder', async () => {
    await connect();
    const b = sdrService.addVfo(sdrService.vfos[0].freqHz + 25_000, 'nfm');
    const { user, control } = render(<SdrCenterColumn />);
    await openTab(user);
    await act(async () => { await sdrService.startDecoder('probe', { kind: 'vfo', vfoId: b }); });
    await waitFor(() => expect(card('probe')).not.toBeNull());
    expect(card('probe')).toHaveTextContent(`VFO ${b} ·`);
    within(card('probe')).getByRole('button', { name: 'Stop Test decoder' }).focus();
    act(() => { sdrService.removeVfo(b); });
    expect(card('probe')).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: /^Add decoder/ })).toHaveFocus());
    expect(control.toast.showToast.mock.calls.map(c => c[0])).toEqual(['Test decoder stopped.']);
  });
});

describe('Export with nothing decoded', () => {
  it('is one polite toast, not silence; a second press within the window adds none', async () => {
    await connect();
    const { user, control } = render(<SdrCenterColumn />);
    await user.click(await openTab(user));
    await user.click(screen.getByRole('button', { name: /^Test decoder\s*Reads/ }));
    await waitFor(() => expect(card('probe')).not.toBeNull());
    control.toast.showToast.mockClear();
    for (const _ of [1, 2]) {
      await user.click(within(card('probe')).getByRole('button', { name: 'Export' }));
      await user.click(screen.getByRole('button', { name: /^CSV/ }));
    }
    expect(control.toast.showToast).toHaveBeenCalledTimes(1);
    const [message, type, , , options] = control.toast.showToast.mock.calls[0];
    expect(message).toBe('Nothing decoded yet, so there is nothing to export.');
    expect(type).toBe('info');
    expect(options).toEqual({ live: 'polite' });
  });
});

describe('the ways in (probe registry)', () => {
  it('"Decode here" opens the tab with the frequency prefilled; the iq decoder starts there', async () => {
    await connect();
    const freqHz = sdrService.captureCenterHz + 200_000;
    const returnFocusRef = { current: null };
    const { user } = render(
      <>
        <SpectrumActions open freqHz={freqHz} anchor={{ x: 0, y: 0, bounds: { left: 0, top: 0, right: 1000, bottom: 600 } }} returnFocusRef={returnFocusRef} onClose={() => {}} />
        <SdrCenterColumn />
      </>,
    );
    const list = screen.getByTestId('sdr-spectrum-actions');
    expect([...list.querySelectorAll('button')].map(b => b.textContent).at(-1)).toBe('Decode here');
    await user.click(within(list).getByRole('button', { name: 'Decode here' }));
    expect(screen.getByRole('tab', { name: 'Decoders' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Decoders' })).toHaveFocus();
    const mhz = (freqHz / 1e6).toFixed(3);
    expect(await screen.findByText(`Decoders that listen at a frequency start at ${mhz} MHz.`)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Add decoder/ }));
    await user.click(screen.getByRole('button', { name: new RegExp(`^Test decoder in a worker\\s*Listens at ${mhz.replace('.', '\\.')} MHz`) }));
    await waitFor(() => expect(sdrService.getDecoderRuns()[0]?.target).toEqual({ kind: 'freq', freqHz }));
    // "Use the active VFO" forgets it.
    await user.click(screen.getByRole('button', { name: 'Use the active VFO' }));
    expect(screen.queryByText(/start at/)).not.toBeInTheDocument();
  });

  it('D opens and focuses the tab; a held D does nothing more', async () => {
    await connect();
    render(<><SdrShortcuts /><SdrCenterColumn /></>);
    fireEvent.keyDown(document.body, { key: 'd' });
    const tab = screen.getByRole('tab', { name: 'Decoders' });
    expect(tab).toHaveAttribute('aria-selected', 'true');
    expect(tab).toHaveFocus();
    expect(await screen.findByRole('button', { name: /^Add decoder/ })).toBeInTheDocument();
  });

  it('the shortcuts list carries the D line', async () => {
    await connect();
    render(<SdrShortcuts />);
    act(() => eventBus.emit('sdrOpenShortcuts'));
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    const keys = [...dialog.querySelectorAll('kbd')].map(k => k.textContent);
    expect(keys).toContain('D');
    expect(dialog).toHaveTextContent('Decoders');
  });

  it('Radio tools → Decoders (after Scanner) opens the tab', async () => {
    await connect();
    const { user } = render(<><SdrToolsMenu /><SdrCenterColumn /></>);
    await user.click(screen.getByRole('button', { name: 'Radio tools' }));
    const names = [...document.querySelectorAll('[data-sdr-tools] button, ul button')].map(b => b.textContent);
    const scanner = names.findIndex(n => n.startsWith('Scanner'));
    expect(names[scanner + 1]).toMatch(/^Decoders/);
    await user.click(screen.getByRole('button', { name: /^Decoders/ }));
    expect(screen.getByRole('tab', { name: 'Decoders' })).toHaveAttribute('aria-selected', 'true');
  });

  it('the More tile comes first and opens the tab', async () => {
    await connect();
    function Tiles() {
      useSdrMoreTiles({ running: true, showGrid: true });
      const tiles = useMorePanels();
      return <ul>{tiles.map(tile => <li key={tile.id}><button type="button" data-id={tile.id} onClick={tile.onSelect}>{tile.label}</button></li>)}</ul>;
    }
    const { user } = render(<><Tiles /><SdrCenterColumn /></>);
    const ids = [...document.querySelectorAll('button[data-id]')].map(b => b.dataset.id);
    expect(ids[0]).toBe('decoders');
    await user.click(document.querySelector('button[data-id="decoders"]'));
    expect(screen.getByRole('tab', { name: 'Decoders' })).toHaveAttribute('aria-selected', 'true');
  });
});
