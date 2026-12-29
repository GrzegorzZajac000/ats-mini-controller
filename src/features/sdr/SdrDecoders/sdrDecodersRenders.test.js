// App code (not a port). Render counts:
// a decoder publish on
// 'sdrDecoder:<id>' re-renders the run's card and its view, never the VFO bar
// or the spectrum. Counted through pass-through mocks (a <Profiler> misses
// updates that come through a context above it), each with a positive
// control: a VFO change re-renders the VFO bar; a publish while the surface
// is hidden renders nothing.
import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.NEXT_PUBLIC_SDR_DECODER_PROBE = '1'; });
const counts = vi.hoisted(() => ({ tuning: 0, spectrum: 0, card: 0, list: 0 }));
vi.mock('@/features/sdr/SdrTuning/SdrTuning', async () => {
  const actual = await vi.importActual('@/features/sdr/SdrTuning/SdrTuning');
  const Real = actual.default;
  return { ...actual, default: props => { counts.tuning += 1; return <Real {...props} />; } };
});
vi.mock('@/features/sdr/SdrSpectrum/SdrSpectrum', () => ({
  default: () => { counts.spectrum += 1; return null; },
}));
vi.mock('@/features/sdr/SdrDecoders/useDecoders', async () => {
  const actual = await vi.importActual('@/features/sdr/SdrDecoders/useDecoders');
  return { ...actual, useDecoderOutput: id => { counts.card += 1; return actual.useDecoderOutput(id); } };
});
vi.mock('@/features/sdr/SdrDecoderViews/MessageList', async () => {
  const actual = await vi.importActual('@/features/sdr/SdrDecoderViews/MessageList');
  const Real = actual.default;
  return { ...actual, default: props => { counts.list += 1; return <Real {...props} />; } };
});
vi.mock('@/sdr/radio/radio.js', () => import('../../../../tests/unit/helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { radios } = await import('../../../../tests/unit/helpers/fakeSdrRadio.js');
const { default: sdrService } = await import('@/sdr/SdrService');
const { NOTICE_VERSION } = await import('@/sdr/decoders/legal.js');
const { renderWithDevice } = await import('../../../../tests/utils/contexts');
const { SdrProvider } = await import('../SdrProvider/SdrProvider');
const { default: SdrCenterColumn } = await import('../SdrCenterColumn/SdrCenterColumn');
const { default: eventBus } = await import('@/class/EventBus');
const { SurfaceShownProvider } = await import('../surfaceShown');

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

const reset = () => { for (const key of Object.keys(counts)) counts[key] = 0; };

function publisher() {
  let current = null;
  vi.spyOn(sdrService, 'getDecoderOutput').mockImplementation(id => (id === 'probe' ? current : null));
  return n => act(() => {
    current = Object.freeze({
      id: 'probe',
      legalClass: 'L0',
      status: 'decoding',
      atMs: n,
      view: { list: { rows: [{ key: `r${n}`, atMs: 1_700_000_000_000 + n, freqHz: 145_500_000, text: `key down ${n}` }], dropped: 0 } },
    });
    eventBus.emit('sdrDecoder:probe', current);
  });
}

describe('a decoder publish re-renders only its card and view', () => {
  it('card and list > 0, VFO bar and spectrum 0; a VFO change re-renders the VFO bar (positive control)', async () => {
    await connect();
    const { user } = render(<SdrCenterColumn />);
    await user.click(await openTab(user));
    await act(async () => { await sdrService.startDecoder('probe', { kind: 'vfo', vfoId: sdrService.vfos[0].id }); });
    await waitFor(() => expect(card('probe')).not.toBeNull());
    const publish = publisher();
    publish(0);
    reset();
    for (let n = 1; n <= 5; n += 1) publish(n);
    expect(card('probe')).toHaveTextContent('key down 5');
    expect(counts.card).toBeGreaterThanOrEqual(5);
    expect(counts.list).toBeGreaterThanOrEqual(5);
    expect(counts.tuning).toBe(0);
    expect(counts.spectrum).toBe(0);
    reset();
    act(() => { sdrService.setVfoMode(sdrService.vfos[0].id, 'am'); });
    expect(counts.tuning).toBeGreaterThan(0);
  });

  it('while the surface is hidden a publish renders nothing; shown again, the card catches up', async () => {
    await connect();
    function Host({ shown }) {
      return <SurfaceShownProvider value={shown}><SdrCenterColumn /></SurfaceShownProvider>;
    }
    const { user, rerender } = render(<Host shown />);
    await user.click(await openTab(user));
    await act(async () => { await sdrService.startDecoder('probe', { kind: 'vfo', vfoId: sdrService.vfos[0].id }); });
    await waitFor(() => expect(card('probe')).not.toBeNull());
    const publish = publisher();
    publish(0);
    rerender(<Host shown={false} />);
    reset();
    publish(1);
    publish(2);
    expect(counts.card).toBe(0);
    expect(counts.list).toBe(0);
    rerender(<Host shown />);
    expect(card('probe')).toHaveTextContent('key down 2');
  });
});
