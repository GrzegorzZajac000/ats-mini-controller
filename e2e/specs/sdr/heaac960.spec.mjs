// App code (not a port).
import { expect, test } from '../../support/test.mjs';
import { asc, check960, toneSequence } from '../../../tests/unit/helpers/aac960.js';

// The 960 transform check: DAB+
// audio is AAC with 960-sample frames (ETSI TS 102 563). The spike's
// silent frames (e2e/spikes/heaac960.spike.mjs) prove only that the browser's AudioDecoder hands back 960
// frames; a decoder that ran a 1024 transform and trimmed it would pass that.
// Here 16 hand-built AAC-LC frames (tests/unit/helpers/aac960.js: one
// coefficient at bin 39, +1, 0, −1, 0, …, a steady tone after the IMDCT) are
// decoded at 48 kHz with frameLengthFlag 1: a real 960 IMDCT puts the tone at
// (39 + ½)·48 000/1920 = 987.5 Hz. Pass: the peak of a 4096-point FFT within
// ±6 Hz of it and ≥ 20 dB above the 925.8 Hz bin, where a 1024 transform
// would put it. The same frames with frameLengthFlag 0 must FAIL the check,
// which proves it can tell the two apart. HE-AAC (SBR, PS) needs a real
// super frame, checked on a device.

const FRAMES = toneSequence(16).map(frame => [...frame]);

async function decode(page, flf) {
  return page.evaluate(async ({ frames, config }) => {
    const samples = [];
    let error = null;
    const decoder = new AudioDecoder({
      output: data => {
        const plane = new Float32Array(data.numberOfFrames);
        data.copyTo(plane, { planeIndex: 0, format: 'f32-planar' });
        samples.push(...plane);
        data.close();
      },
      error: e => { error = `${e.name}: ${e.message}`; },
    });
    const support = await AudioDecoder.isConfigSupported({ ...config, description: new Uint8Array(config.description) });
    decoder.configure({ ...config, description: new Uint8Array(config.description) });
    const per = config.flf ? 960 : 1024;
    frames.forEach((frame, i) => decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round((i * per * 1e6) / 48_000), data: new Uint8Array(frame) })));
    await decoder.flush();
    decoder.close();
    return { supported: support.supported, samples, error };
  }, { frames: FRAMES, config: { codec: 'mp4a.40.2', sampleRate: 48_000, numberOfChannels: 1, description: [...asc({ flf })], flf } });
}

test('AudioDecoder runs a real 960 IMDCT: the bin-39 tone lands at 987.5 Hz with frameLengthFlag 1, not with 0', async ({ page }) => {
  await page.goto('/en');
  const has = await page.evaluate(() => typeof AudioDecoder === 'function');
  expect(has, 'this Chromium has WebCodecs AudioDecoder').toBe(true);

  const with960 = await decode(page, 1);
  expect(with960.supported).toBe(true);
  expect(with960.error).toBeNull();
  expect(with960.samples.length).toBe(16 * 960);
  const good = check960(with960.samples, { from: 1920 });
  expect(Math.abs(good.peakHz - 987.5), `peak at ${good.peakHz} Hz`).toBeLessThanOrEqual(6);
  expect(good.marginDb).toBeGreaterThanOrEqual(20);
  expect(good.pass).toBe(true);

  // The control: the same bytes through a 1024 transform fail the same check.
  const with1024 = await decode(page, 0);
  expect(with1024.error).toBeNull();
  expect(with1024.samples.length).toBe(16 * 1024);
  const control = check960(with1024.samples, { from: 2048 });
  expect(control.pass).toBe(false);
  expect(Math.abs(control.peakHz - 925.78)).toBeLessThanOrEqual(6);
});
