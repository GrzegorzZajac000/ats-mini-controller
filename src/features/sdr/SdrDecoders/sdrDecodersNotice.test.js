// App code (not a port). The responsibility notice: the first start
// of ANY decoder opens a modal (focus trapped inside, Escape cancels and
// starts nothing, focus back on "Add decoder"); "I understand" stores the
// acknowledgement once and starts; no later start of any decoder asks. The
// notice names no law. The stick is the service tests' fake Radio.
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.NEXT_PUBLIC_SDR_DECODER_PROBE = '1'; });
vi.mock('@/sdr/radio/radio.js', () => import('../../../../tests/unit/helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { radios } = await import('../../../../tests/unit/helpers/fakeSdrRadio.js');
const { readFileSync } = await import('node:fs');
const { default: sdrService } = await import('@/sdr/SdrService');
const { NOTICE_VERSION } = await import('@/sdr/decoders/legal.js');
const { default: config } = await import('@/const/config');
const { renderWithDevice } = await import('../../../../tests/utils/contexts');
const { SdrProvider } = await import('../SdrProvider/SdrProvider');
const { default: SdrCenterColumn } = await import('../SdrCenterColumn/SdrCenterColumn');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'DEC-U2', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });

async function connect() {
  expect(await sdrService.connect({ ...STICK })).toBe(true);
  return radios.at(-1);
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

const TITLE = 'Your responsibility';
// A law citation of the old L1 notice (Polish act, its articles), in any locale.
const LAW = /\bart\.|Prawo komunikacji|\b38[67]\b|§/i;
const LOCALES = ['en', 'pl', 'de', 'it'];

describe('the responsibility notice', () => {
  it('the first start of an ordinary decoder asks; no law cited; Escape cancels with nothing started and focus back on Add decoder', async () => {
    await connect();
    const { user } = render(<SdrCenterColumn />);
    const add = await openTab(user);
    await user.click(add);
    await user.click(screen.getByRole('button', { name: /^Test decoder\s*Reads/ }));
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    expect(dialog).toHaveTextContent('ATS Mini Controller is a tool for receiving radio signals.');
    expect(dialog).toHaveTextContent('you are responsible');
    expect(dialog.textContent).not.toMatch(LAW);
    // Focus starts inside the modal (its native showModal traps it there).
    const accept = within(dialog).getByRole('button', { name: 'I understand' });
    expect(accept).toHaveFocus();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: TITLE })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /^Add decoder/ })).toHaveFocus();
    expect(sdrService.getDecoderRuns()).toEqual([]);
    expect(sdrService.decoderPrefs.noticeAck).toBe(0);
  });

  it('"I understand" acknowledges once, stores it and starts; no later start of any decoder shows the modal', async () => {
    await connect();
    const ack = vi.spyOn(sdrService, 'acknowledgeDecoderNotice');
    const { user } = render(<SdrCenterColumn />);
    await user.click(await openTab(user));
    await user.click(screen.getByRole('button', { name: /^Test decoder in a worker/ }));
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    await user.click(within(dialog).getByRole('button', { name: 'I understand' }));
    await waitFor(() => expect(card('probeWorker')).not.toBeNull());
    expect(ack).toHaveBeenCalledTimes(1);
    expect(sdrService.decoderPrefs.noticeAck).toBe(NOTICE_VERSION);
    // Stored for the next visit (decoders.noticeAck of the settings key).
    sdrService.flushSettings();
    expect(JSON.parse(localStorage.getItem(config.sdr.settingsStorageKey)).decoders.noticeAck).toBe(NOTICE_VERSION);
    expect(screen.queryByRole('dialog', { name: TITLE })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Add decoder/ })).toHaveFocus();
    // Another decoder starts without asking, and so does the same one again.
    await user.click(screen.getByRole('button', { name: /^Add decoder/ }));
    await user.click(screen.getByRole('button', { name: /^Test decoder\s*Reads/ }));
    await waitFor(() => expect(card('probe')).not.toBeNull());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(within(card('probeWorker')).getByRole('button', { name: 'Stop Test decoder in a worker' }));
    await user.click(screen.getByRole('button', { name: /^Add decoder/ }));
    await user.click(screen.getByRole('button', { name: /^Test decoder in a worker/ }));
    await waitFor(() => expect(card('probeWorker')).not.toBeNull());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(ack).toHaveBeenCalledTimes(1);
  });

  it('a stored acknowledgement of the current version asks nothing', async () => {
    sdrService.decoderPrefs = { ...sdrService.decoderPrefs, noticeAck: NOTICE_VERSION };
    await connect();
    const { user } = render(<SdrCenterColumn />);
    await user.click(await openTab(user));
    await user.click(screen.getByRole('button', { name: /^Test decoder\s*Reads/ }));
    await waitFor(() => expect(card('probe')).not.toBeNull());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each(LOCALES)('%s: the notice and the responsibility line cite no law', locale => {
    const m = JSON.parse(readFileSync(`src/i18n/messages/${locale}/SdrDecoders.json`, 'utf8'));
    const texts = [...Object.values(m.notice), m.responsibility];
    expect(texts.every(x => typeof x === 'string' && x.length > 0)).toBe(true);
    for (const text of texts) expect(text).not.toMatch(LAW);
    expect(m.notice).not.toHaveProperty('lead');
    expect(m.notice).not.toHaveProperty('live');
  });
});
