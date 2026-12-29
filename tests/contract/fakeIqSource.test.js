// App code (not a port). The fake IqSource the service tests will use
// (tests/unit/helpers/fakeIqSource.js) passes the same contract as the RTL
// stick's adapter, so a service test written against it tests what a real
// driver does. Its own extras are pinned below: the carriers are where the
// tuning puts them, the samples go through the real converter of the
// source's format, and every call lands in its log.
import { describe, expect, it } from 'vitest';
import { freezeCapabilities, validateCapabilities } from '@/sdr/sources/capabilities.js';
import { FAKE_CAPABILITIES, FakeIqSource } from '../unit/helpers/fakeIqSource.js';
import { describeIqSourceContract } from './iqSource.contract.js';

describeIqSourceContract('FakeIqSource', async () => {
  const source = new FakeIqSource({ frequency: 145_000_000, carriers: [{ hz: 145_100_000, dbfs: -20 }] });
  return { Source: FakeIqSource, source, target: 'fake-device', unplug: () => source.unplug(), tuneHz: 146_000_000 };
});

// An untunable source (the shape of an IQ file): no retune, nothing to
// unplug, once with the fake's three rates and once with the one rate a
// file has (its interruption is then a pause).
const FILE_CAPABILITIES = freezeCapabilities({ ...FAKE_CAPABILITIES, tunable: false, transport: 'file' });
const ONE_RATE_FILE = freezeCapabilities({ ...FILE_CAPABILITIES, sampleRates: [1_000_000], defaultSampleRate: 1_000_000 });
for (const [name, capabilities] of [['FakeIqSource, untunable (a file)', FILE_CAPABILITIES], ['FakeIqSource, untunable, one rate', ONE_RATE_FILE]]) {
  describeIqSourceContract(name, async () => {
    const source = new FakeIqSource({ capabilities, frequency: 145_000_000, carriers: [{ hz: 145_100_000, dbfs: -20 }] });
    return { Source: FakeIqSource, source, target: 'capture.sigmf-data' };
  });
}

/** Power (dBFS) of a complex tone at `offsetHz` in one block, by correlation. */
function toneDb({ I, Q }, offsetHz, rate) {
  let re = 0;
  let im = 0;
  for (let n = 0; n < I.length; n++) {
    const phase = (-2 * Math.PI * offsetHz * n) / rate;
    const c = Math.cos(phase);
    const s = Math.sin(phase);
    re += I[n] * c - Q[n] * s;
    im += I[n] * s + Q[n] * c;
  }
  return 20 * Math.log10(Math.hypot(re, im) / I.length);
}

const nextBlock = source => new Promise(resolve => {
  const on = event => {
    if (event.detail.type !== 'samples') return;
    source.removeEventListener('radio', on);
    resolve({ I: event.detail.I.slice(), Q: event.detail.Q.slice() });
  };
  source.addEventListener('radio', on);
});

describe('FakeIqSource: its own model', () => {
  it('its default descriptor is valid and not an RTL stick\'s (cs16, a gain stage, no HF, no tools)', () => {
    expect(validateCapabilities(FAKE_CAPABILITIES)).toBe(FAKE_CAPABILITIES);
    expect(FAKE_CAPABILITIES).toMatchObject({ driverId: 'fake', sampleFormat: 'cs16', hf: null, biasT: null, tools: {} });
    expect(FAKE_CAPABILITIES.gain.stages.map(s => s.id)).toEqual(['amp']);
  });

  it('a carrier sits at its offset from the tuned frequency, and moves with a retune', async () => {
    const source = new FakeIqSource({ frequency: 100_000_000, sampleRate: 1_000_000, carriers: [{ hz: 100_200_000, dbfs: -20 }] });
    await source.start('dev');
    try {
      let block = await nextBlock(source);
      expect(toneDb(block, 200_000, 1_000_000)).toBeGreaterThan(-21);
      expect(toneDb(block, -200_000, 1_000_000)).toBeLessThan(-50);
      await source.setFrequency(100_300_000);
      block = await nextBlock(source);
      expect(toneDb(block, -100_000, 1_000_000)).toBeGreaterThan(-21);
      expect(toneDb(block, 200_000, 1_000_000)).toBeLessThan(-50);
    } finally {
      await source.stop();
    }
  });

  it('the samples go through the converter of its format (a cs16 source quantises to 1 / 32768)', async () => {
    const source = new FakeIqSource({ frequency: 100e6, carriers: [{ hz: 100.05e6, dbfs: -6 }] });
    await source.start('dev');
    try {
      const { I } = await nextBlock(source);
      for (const x of I.subarray(0, 64)) expect(Number.isInteger(x * 32768)).toBe(true);
    } finally {
      await source.stop();
    }
    const u8 = new FakeIqSource({ capabilities: freezeCapabilities({ ...FAKE_CAPABILITIES, sampleFormat: 'cu8' }), frequency: 100e6 });
    await u8.start('dev');
    try {
      const { I } = await nextBlock(u8);
      for (const x of I.subarray(0, 64)) expect(Number.isInteger(x * 128 + 127.5)).toBe(true);
    } finally {
      await u8.stop();
    }
  });

  it('logs every call; refuses what its capabilities do not offer', async () => {
    const source = new FakeIqSource({ frequency: 100e6 });
    await source.start('dev');
    await source.setGain(20);
    await source.setStageGain('amp', 1);
    await expect(source.setGain(null)).rejects.toMatchObject({ code: 'unsupported' });
    await expect(source.setStageGain('lna', 3)).rejects.toMatchObject({ code: 'unsupported' });
    await expect(source.setStageGain('amp', 2)).rejects.toMatchObject({ code: 'invalid' });
    await expect(source.applySetting('biasT', true)).rejects.toMatchObject({ code: 'unsupported' });
    await expect(source.start('dev')).rejects.toMatchObject({ code: 'busy' });
    expect(source.tool('usbTest')).toBeNull();
    await source.stop();
    expect(source.log).toEqual([['start', 'dev'], ['setGain', 20], ['setStageGain', 'amp', 1], ['stop']]);
  });

  it('a descriptor with HF paths and a bias-T takes those settings (each test writes its own literal)', async () => {
    const caps = freezeCapabilities({
      ...FAKE_CAPABILITIES,
      hf: { options: ['auto', 'off'], upconverterHz: null },
      biasT: { forced: null },
      tools: { eeprom: { bytes: 16 } },
    });
    const source = new FakeIqSource({ capabilities: caps, frequency: 100e6 });
    expect(await source.applySetting('hfPath', 'off')).toEqual({ applied: true });
    await expect(source.applySetting('hfPath', 'directQ')).rejects.toMatchObject({ code: 'invalid' });
    await source.applySetting('biasT', true);
    expect(source.tool('eeprom')).toMatchObject({ id: 'eeprom' });
    expect(source.log).toEqual([['applySetting', 'hfPath', 'off'], ['applySetting', 'biasT', true]]);
  });
});
