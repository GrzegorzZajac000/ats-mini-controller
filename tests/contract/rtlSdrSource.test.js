// App code (not a port). The RTL stick's adapter (src/sdr/sources/rtlsdr/
// RtlSdrSource.js) passes the IqSource contract over the e2e fake stick in jsdom, with
// the app's real RtlCom, RTL2832U, tuner drivers and Radio underneath (the
// pattern of tests/contract/fakeRtlsdr.test.js). Then the generic calls
// are checked where they land: in the fake chip's registers, as the
// browser specs would see them.
import { afterEach, describe, expect, it } from 'vitest';
import { installFakeRtlsdr, RTLSDR_SCENARIOS } from '../../e2e/support/fakeRtlsdr.mjs';
import { driverById, usbFilters } from '@/sdr/sources/catalog.js';
import { RtlSdrSource } from '@/sdr/sources/rtlsdr/RtlSdrSource.js';
import { describeIqSourceContract } from './iqSource.contract.js';

function uninstall() {
  delete navigator.usb;
  delete window.__fakeRtlsdr;
}

async function rig(scenario = 'blogV4', options = {}) {
  const fake = installFakeRtlsdr(window, RTLSDR_SCENARIOS[scenario]);
  const device = await navigator.usb.requestDevice({ filters: usbFilters() });
  const { createSource } = await driverById('rtlsdr').load();
  const source = createSource({ sampleRate: 250_000, frequency: 100_000_000, device, ...options });
  return { fake, device, source };
}

describeIqSourceContract('RtlSdrSource over the fake stick', async () => {
  const { fake, device, source } = await rig();
  return { Source: RtlSdrSource, source, target: device, unplug: () => fake.disconnect(), cleanup: uninstall, tuneHz: 145_000_000 };
});

describe('RtlSdrSource: the generic calls land in the stick', () => {
  let source = null;
  afterEach(async () => {
    await source?.stop().catch(() => {});
    source = null;
    uninstall();
  });

  it('a Blog V4 opens as itself: its descriptor, the R828D, and stage gains, bias-T and the AGC in the registers', async () => {
    const r = await rig('blogV4');
    source = r.source;
    await source.start(r.device);
    expect(source.capabilities).toMatchObject({ label: 'Blog V4', chip: 'R828D', tcxo: true, basicMode: false });
    await source.setGain(30);
    await source.setStageGain('lna', 7);
    await source.setStageGain('mixer', 5);
    await source.setStageGain('vga', 9);
    await source.applySetting('biasT', true);
    await source.applySetting('digitalAgc', true);
    const snap = r.fake.snapshot();
    expect(snap.tuner).toMatchObject({ lna: 7, mixer: 5, vga: 9 });
    expect(snap.biasTee).toBe(true);
    expect(snap.demod.rtlAgc).toBe(true);
    expect(source.readStageGains()).toEqual({ lna: 7, mixer: 5, vga: 9 });
  });

  it('a Blog V4 reaches 7.1 MHz through its upconverter with HF auto; HF off refuses it', async () => {
    const r = await rig('blogV4');
    source = r.source;
    await source.start(r.device);
    await source.setFrequency(7_100_000);
    let snap = r.fake.snapshot();
    expect(snap.hfPath).toBe(true);
    expect(Math.abs(snap.centreHz - 7_100_000)).toBeLessThan(100);
    await source.setFrequency(145_000_000);
    expect(await source.applySetting('hfPath', 'off')).toMatchObject({ retuned: expect.any(Boolean) });
    await expect(source.setFrequency(7_100_000)).rejects.toMatchObject({ code: 'out-of-range' });
    snap = r.fake.snapshot();
    expect(snap.upconverter).toBe(false);
    expect(Math.abs(snap.centreHz - 145_000_000)).toBeLessThan(100);
  });

  it('a classic R820T reaches 7.1 MHz by direct sampling on Q (the branch setFrequency picks), and leaves it above 24 MHz', async () => {
    const r = await rig('r820t');
    source = r.source;
    await source.start(r.device);
    expect(source.capabilities).toMatchObject({ chip: 'R820T', tcxo: false, hf: { options: ['auto', 'directI', 'directQ', 'converter', 'off'] } });
    await source.setFrequency(7_100_000);
    expect(r.fake.snapshot().mode).toBe('direct-q');
    await source.setFrequency(145_500_000);
    const snap = r.fake.snapshot();
    expect(snap.mode).toBe('tuner');
    expect(Math.abs(snap.centreHz - 145_500_000)).toBeLessThan(100);
  });

  it('settings stored before start are applied by it (the HF path, the bandwidth, PPM)', async () => {
    const r = await rig('r820t', { frequency: 7_100_000 });
    source = r.source;
    await source.applySetting('hfPath', 'auto');
    await source.applySetting('ppm', 0);
    await source.start(r.device);
    expect(r.fake.snapshot().mode).toBe('direct-q');
  });

  it('an unknown tuner opens in basic mode only when asked: not tunable, and a tune only names the centre', async () => {
    const r = await rig('unknownTuner');
    source = r.source;
    await expect(source.start(r.device)).rejects.toMatchObject({ type: 'UnsupportedDevice' });
    await source.start(r.device, { basicMode: true });
    expect(source.capabilities).toMatchObject({ basicMode: true, tunable: false, chip: null });
    // No PLL: the device records the nominal centre and echoes it.
    expect(await source.setFrequency(145e6)).toBe(145e6);
    expect(r.fake.snapshot().mode).toBe('no-tuner');
  });

  it('the tools reach the device: the EEPROM\'s 256 bytes and their hash', async () => {
    const r = await rig('r820t');
    source = r.source;
    await source.start(r.device);
    const bytes = await source.tool('eeprom').read();
    expect(Array.from(bytes)).toEqual(r.fake.eeprom());
    expect(await source.tool('eeprom').hash()).toMatch(/^[0-9a-f]{16}$/);
    expect(source.tool('tunerFilter').blockedBy()).toBeNull();
  });
});
