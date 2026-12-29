// Acceptance
// through the real SdrService:
// in a production registry POCSAG, ACARS, DTMF and the other former L1
// entries are listed as L0 with CSV and JSON; the FIRST start of any decoder
// waits for the one responsibility notice, and once it is acknowledged a run
// fed with real traffic from the generators decodes rows that export to a
// CSV holding the decoded text.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acarsBlock, pocsagMessage } from './helpers/decoderFrames.js';
import { feedCarrier } from './helpers/l1Acceptance.js';
import { exportOutput } from '@/sdr/decoders/exports.js';
import { NOTICE_VERSION } from '@/sdr/decoders/legal.js';

vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { radios } = await import('./helpers/fakeSdrRadio.js');
const { default: sdrService } = await import('@/sdr/SdrService');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'SG-ST1', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const SIGNALLING = ['dtmf', 'pocsag', 'acars', 'vdl2', 'selcall', 'dmr', 'tetra', 'dpmr', 'dstar'];

beforeEach(() => {
  radios.length = 0;
  Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => [] }, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
  sdrService.decoderPrefs = { noticeAck: 0, receiverGrid: null };
});
afterEach(async () => {
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  delete sdrService.profiles.decoders;
  sdrService.decoderPrefs = { noticeAck: 0, receiverGrid: null };
  delete navigator.usb;
  vi.restoreAllMocks();
});

const CASES = {
  pocsag: {
    target: vfo => ({ kind: 'vfo', vfoId: vfo.id }),
    mode: 'nfm',
    text: 'TEST 1',
    carrier: () => ({ fsk2: { bits: pocsagMessage({ ric: 123_456, func: 3, text: 'TEST 1' }).bits, baud: 1200, shiftHz: 9000, leadMs: 0, markLow: true } }),
  },
  acars: {
    target: vfo => ({ kind: 'freq', freqHz: vfo.freqHz }),
    mode: 'am',
    text: 'TEST',
    carrier: () => ({ amMsk: { hex: acarsBlock({ reg: 'SP-LAB', label: 'H1', blockId: '2', text: 'TEST' }).hex, depth: 0.8 } }),
  },
};

describe('the signalling decoders through the service', () => {
  it('are listed as L0 with CSV and JSON exports', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const listed = sdrService.listDecoders().filter(item => SIGNALLING.includes(item.id));
    expect(listed.map(item => item.id)).toEqual(SIGNALLING);
    for (const item of listed) {
      expect(item.legalClass).toBe('L0');
      expect(item.exports).toEqual(expect.arrayContaining(['csv', 'json']));
    }
    expect(sdrService.listDecoders().every(item => item.legalClass === 'L0')).toBe(true);
  });

  it('the first start of any decoder waits for the notice; once acknowledged none asks again', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const vfo = sdrService.vfos[0];
    expect(await sdrService.startDecoder('acars', { kind: 'freq', freqHz: vfo.freqHz })).toEqual({ ok: false, reason: 'notice' });
    sdrService.setVfoMode(vfo.id, 'cw');
    expect(await sdrService.startDecoder('cw', { kind: 'vfo', vfoId: vfo.id })).toEqual({ ok: false, reason: 'notice' });
    expect(sdrService.getDecoderRuns()).toEqual([]);
    sdrService.acknowledgeDecoderNotice();
    expect(sdrService.decoderPrefs.noticeAck).toBe(NOTICE_VERSION);
    expect(await sdrService.startDecoder('cw', { kind: 'vfo', vfoId: vfo.id })).toEqual({ ok: true });
    expect(await sdrService.startDecoder('acars', { kind: 'freq', freqHz: vfo.freqHz })).toEqual({ ok: true });
  });

  it.each(Object.keys(CASES))('%s: a run on real traffic decodes rows that export to CSV and JSON', async id => {
    const spec = CASES[id];
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const radio = radios.at(-1);
    sdrService.acknowledgeDecoderNotice();
    const vfo = sdrService.vfos[0];
    sdrService.setVfoMode(vfo.id, spec.mode);
    sdrService.flushSettings();
    expect(await sdrService.startDecoder(id, spec.target(vfo))).toEqual({ ok: true });
    expect(sdrService.getDecoderRuns()[0]).toMatchObject({ id, legalClass: 'L0' });
    feedCarrier(radio, { carrier: spec.carrier(), offsetHz: vfo.freqHz - sdrService.captureCenterHz, dbfs: -20, seconds: 3 });
    const output = sdrService.getDecoderOutput(id);
    // Positive control: the traffic was decoded.
    expect(output?.view?.list?.rows?.some(r => String(r.text).includes(spec.text))).toBe(true);
    const csv = exportOutput(output, 'csv', { nowMs: 0 });
    expect(csv.ok).toBe(true);
    expect(await csv.blob.text()).toContain(spec.text);
    const json = exportOutput(output, 'json', { nowMs: 0 });
    expect(json.ok).toBe(true);
    expect(await json.blob.text()).toContain(spec.text);
    sdrService.stopDecoder(id);
    expect(sdrService.getDecoderRuns()).toEqual([]);
  });
});
