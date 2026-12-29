// App code (not a port). A
// file seek is a discontinuity for the decoders as for RDS: every running
// decoder resets once and keeps running; with no run the host is not
// touched. Also DecoderHost#resetAll's own rule: a reset that throws is
// that run's one error. The file is the fake file driver.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.NEXT_PUBLIC_SDR_DECODER_PROBE = '1'; });
const ctl = vi.hoisted(() => ({}));
vi.mock('@/sdr/sources/file/load.js', async () => {
  const { fakeFileDriverModule } = await import('./helpers/fakeIqSource.js');
  return fakeFileDriverModule(ctl, await vi.importActual('@/sdr/sources/file/load.js'));
});
vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { fileDriverControl, fileProbe } = await import('./helpers/fakeIqSource.js');
const { radios } = await import('./helpers/fakeSdrRadio.js');
const { default: sdrService } = await import('@/sdr/SdrService');
const { DecoderHost } = await import('@/sdr/decoders/DecoderHost.js');
const { NOTICE_VERSION } = await import('@/sdr/decoders/legal.js');

beforeEach(() => {
  Object.assign(ctl, fileDriverControl());
  ctl.now = () => 0;
  radios.length = 0;
  Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => [] }, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
  // Every decoder's first start waits for the notice; acknowledged here.
  sdrService.decoderPrefs = { ...sdrService.decoderPrefs, noticeAck: NOTICE_VERSION };
});
afterEach(async () => {
  await sdrService.disconnect();
  sdrService.decoderPrefs = { noticeAck: 0, receiverGrid: null };
  delete navigator.usb;
  vi.restoreAllMocks();
});

describe('a file seek resets the decoders', () => {
  it('each running decoder resets once and keeps running, alongside the RDS reset', async () => {
    expect(await sdrService.openIqFile(fileProbe())).toEqual({ ok: true });
    expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId: sdrService.vfos[0].id })).toEqual({ ok: true });
    const transport = sdrService.decoderHost.runMap.get('probe').transport;
    const reset = vi.spyOn(transport, 'reset');
    const rds = vi.spyOn(sdrService, 'resetRds');
    expect(await sdrService.seekPlayback(1)).toEqual({ ok: true });
    expect(rds).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(sdrService.getDecoderRuns().map(r => r.id)).toEqual(['probe']);
    expect(sdrService.getDecoderRuns()[0].status).not.toBe('error');
  });

  it('with no run the host is not touched (positive control above)', async () => {
    expect(await sdrService.openIqFile(fileProbe())).toEqual({ ok: true });
    const resetAll = vi.spyOn(sdrService.decoderHost, 'resetAll');
    expect(await sdrService.seekPlayback(1)).toEqual({ ok: true });
    expect(resetAll).not.toHaveBeenCalled();
  });
});

describe('DecoderHost#resetAll', () => {
  const entry = id => Object.freeze({ id, family: 'test', titleKey: id, legalClass: 'L0', needs: { tap: 'audio', rateHz: 48_000 }, runsIn: 'main', views: ['list'], exports: [], load: async () => ({}) });

  it('resets every run; a reset that throws fails that run once and leaves the others', async () => {
    const transports = {};
    const host = new DecoderHost({
      emit: () => {},
      createTransport: async ({ entry: e }) => {
        const t = { feed() {}, tick() {}, snapshot: () => null, stats: () => ({ messages: 0, drops: 0 }), setSettings() {}, dispose: vi.fn(), reset: vi.fn() };
        if (e.id === 'bad') t.reset.mockImplementation(() => { throw new Error('no'); });
        transports[e.id] = t;
        return { transport: t, runsIn: 'main' };
      },
    });
    await host.start(entry('good'), { kind: 'vfo', vfoId: 'A' });
    await host.start(entry('bad'), { kind: 'vfo', vfoId: 'A' });
    host.resetAll();
    expect(transports.good.reset).toHaveBeenCalledTimes(1);
    expect(transports.bad.dispose).toHaveBeenCalledTimes(1);
    const byId = Object.fromEntries(host.runs().map(r => [r.id, r.status]));
    expect(byId.bad).toBe('error');
    expect(byId.good).not.toBe('error');
    host.resetAll();
    expect(transports.good.reset).toHaveBeenCalledTimes(2);
    expect(transports.bad.reset).toHaveBeenCalledTimes(1);
  });
});
