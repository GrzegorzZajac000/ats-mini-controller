// App code (not a port). A multi-channel
// run's channels on its card, "Decode here" joining a running run instead
// of starting a second one, a channel's Remove, and the partlyOutside
// status. The stick is the service tests' fake Radio, the entry the real
// NAVTEX one (needs.channels { max 3, spanHz 60 kHz }), so the runs are real.
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/sdr/radio/radio.js', () => import('../../../../tests/unit/helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { default: eventBus } = await import('@/class/EventBus');
const { radios } = await import('../../../../tests/unit/helpers/fakeSdrRadio.js');
const { default: sdrService } = await import('@/sdr/SdrService');
const { NOTICE_VERSION } = await import('@/sdr/decoders/legal.js');
const { renderWithDevice } = await import('../../../../tests/utils/contexts');
const { renderWithIntl } = await import('../../../../tests/utils/render.js');
const { SdrProvider } = await import('../SdrProvider/SdrProvider');
const { default: SdrCenterColumn } = await import('../SdrCenterColumn/SdrCenterColumn');
const { default: ChannelList } = await import('./ChannelList');
const { joinReason } = await import('./channelJoin');
const { default: S } = await import('./DecodersTab.module.scss');
const { statusText } = await import('./DecoderCard');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'DEC-U1', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const NAVTEX = Object.freeze({ id: 'navtex', tap: 'iq', needs: { tap: 'iq', rateHz: 2000, bwHz: 400, channels: { max: 3, spanHz: 60_000 } } });

beforeEach(() => {
  radios.length = 0;
  Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => [] }, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
  // The one notice is acknowledged (sdrDecodersNotice.test.js pins it).
  sdrService.decoderPrefs = { ...sdrService.decoderPrefs, noticeAck: NOTICE_VERSION };
});
afterEach(async () => {
  await act(async () => { await sdrService.disconnect(); });
  sdrService.profiles.sticks = {};
  sdrService.decoderPrefs = { noticeAck: 0, receiverGrid: null };
  sdrService.recordingEngine.disarmSchedule();
  delete navigator.usb;
  vi.restoreAllMocks();
});

describe('joinReason (restated for the menu)', () => {
  const run = { channels: [{ freqHz: 490_000 }, { freqHz: 518_000 }] };
  it('null when the frequency can join; else why', () => {
    expect(joinReason(NAVTEX, run, 500_000)).toBeNull();
    expect(joinReason(NAVTEX, run, 518_000)).toEqual({ key: 'channelThere', values: {} });
    // 490 … 549.6 kHz + 400 Hz = 60 kHz: fits; 549.7 kHz does not.
    expect(joinReason(NAVTEX, run, 549_600)).toBeNull();
    expect(joinReason(NAVTEX, run, 549_700)).toEqual({ key: 'channelSpan', values: { spanHz: 60_000 } });
    const full = { channels: [...run.channels, { freqHz: 500_000 }] };
    expect(joinReason(NAVTEX, full, 505_000)).toEqual({ key: 'channelsFull', values: { max: 3 } });
  });
});

describe('statusText: partlyOutside', () => {
  it('says the run decodes and that some channels are outside', () => {
    const t = (key, v) => (key === 'status.partlyOutside' ? `${v.status} · some outside` : key === 'status.decoding' ? 'Decoding' : key);
    expect(statusText(t, {}, { status: 'decoding', reason: 'partlyOutside' }, NAVTEX)).toBe('Decoding · some outside');
    expect(statusText(t, {}, { status: 'decoding' }, NAVTEX)).toBe('Decoding');
  });
});

describe('ChannelList', () => {
  it('lists the channels with Remove; the last one is aria-disabled and says why; focus moves on after a removal', async () => {
    const onRemove = vi.fn();
    const two = [{ freqHz: 490_000, outside: false }, { freqHz: 518_000, outside: true }];
    const { rerender, user } = renderWithIntl(<ChannelList S={S} name="NAVTEX" channels={two} info={NAVTEX} onRemove={onRemove} />);
    const region = screen.getByRole('region', { name: 'Channels' });
    expect(within(region).getByText('Outside the capture')).toBeInTheDocument();
    const first = screen.getByRole('button', { name: 'Remove channel 0.490 MHz' });
    expect(first).not.toHaveAttribute('aria-disabled');
    await user.click(first);
    expect(onRemove).toHaveBeenCalledWith(490_000);
    rerender(<ChannelList S={S} name="NAVTEX" channels={[two[1]]} info={NAVTEX} onRemove={onRemove} />);
    const last = screen.getByRole('button', { name: 'Remove channel 0.518 MHz' });
    expect(last).toHaveFocus();
    expect(last).toHaveAttribute('aria-disabled', 'true');
    expect(last).toHaveAccessibleDescription('The last channel goes with Stop.');
    await user.click(last);
    expect(onRemove).toHaveBeenCalledTimes(1);
  });
});

describe('Decode here on a running multi-channel run', () => {
  it('the menu offers "Adds a channel", the run gains it (no second run), the card lists both; Remove takes one away', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const { user } = renderWithDevice(<SdrCenterColumn />, { wrapper: SdrProvider });
    const f1 = sdrService.captureCenterHz + 200_000;
    const f2 = f1 + 28_000;
    const mhz = hz => (hz / 1e6).toFixed(3).replace('.', '\\.');
    act(() => eventBus.emit('sdrOpenDecoders', { freqHz: f1 }));
    await user.click(await screen.findByRole('button', { name: /^Add decoder/ }));
    await user.click(screen.getByRole('button', { name: new RegExp(`^NAVTEX \\(maritime safety\\)\\s*Listens at ${mhz(f1)} MHz`) }));
    await waitFor(() => expect(sdrService.getDecoderRuns().map(r => r.id)).toEqual(['navtex']));

    act(() => eventBus.emit('sdrOpenDecoders', { freqHz: f2 }));
    await user.click(await screen.findByRole('button', { name: /^Add decoder/ }));
    const join = screen.getByRole('button', { name: new RegExp(`^NAVTEX \\(maritime safety\\)\\s*Adds a channel at ${mhz(f2)} MHz`) });
    expect(join).not.toHaveAttribute('aria-disabled');
    await user.click(join);
    await waitFor(() => expect(sdrService.getDecoderRuns()[0].channels.map(c => c.freqHz)).toEqual([f1, f2]));
    expect(sdrService.getDecoderRuns()).toHaveLength(1);
    const card = document.querySelector('[data-decoder-id="navtex"]');
    expect(within(card).getByText(new RegExp(`^2 channels: ${mhz(f1)} · ${mhz(f2)} MHz$`))).toBeInTheDocument();

    // The same frequency again: listed, aria-disabled, why.
    await user.click(screen.getByRole('button', { name: /^Add decoder/ }));
    const again = screen.getByRole('button', { name: /^NAVTEX \(maritime safety\)/ });
    expect(again).toHaveAttribute('aria-disabled', 'true');
    expect(again).toHaveAccessibleDescription(/Already one of its channels/);
    await user.keyboard('{Escape}');

    await user.click(await within(card).findByRole('button', { name: new RegExp(`^Remove channel ${mhz(f1)} MHz$`) }));
    await waitFor(() => expect(sdrService.getDecoderRuns()[0].channels.map(c => c.freqHz)).toEqual([f2]));
    await waitFor(() => expect(within(card).getByRole('button', { name: new RegExp(`^Remove channel ${mhz(f2)} MHz$`) })).toHaveFocus());
  });
});
