/* Contract: a Source setting the stick refuses (a
 * USB error rejects the write) is not kept. The service puts back the value
 * the stick last took, in memory and in the stick's profile, publishes the
 * settings either way (so every control shows what the service holds) and
 * rejects, for the caller's toast. A burst the stick refuses entirely (a
 * slider drag) lands back where it started; a write the stick took moves
 * that point on. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';

const R820T = Object.freeze({ label: 'RTL2832U', manufacturer: '', tuner: 'R820T' });
const PROFILE = 'test:setting-writes';

/** A running stick whose `failing` methods reject like a dead USB transfer. */
function stick(failing = []) {
  const refused = new Set(failing);
  const calls = [];
  const method = (name, result) => vi.fn(async (...args) => {
    calls.push([name, ...args]);
    if (refused.has(name)) throw Object.assign(new Error('USB transfer failed'), { name: 'NetworkError' });
    return typeof result === 'function' ? result(...args) : result;
  });
  return {
    calls,
    refuse: name => refused.add(name),
    allow: name => refused.delete(name),
    getSampleRate: () => 2400000,
    getFrequency: () => 100000000,
    setSampleRate: method('setSampleRate', rate => rate),
    setGain: method('setGain'),
    setLNAGain: method('setLNAGain'),
    setMixerGain: method('setMixerGain'),
    setVGAGain: method('setVGAGain'),
    setAgcMode: method('setAgcMode'),
    setFrequencyCorrection: method('setFrequencyCorrection'),
    setTunerBandwidth: method('setTunerBandwidth'),
    setFrequency: method('setFrequency', hz => hz),
    setDirectSamplingMethod: method('setDirectSamplingMethod'),
    isBiasTeeEnabled: () => false,
    getDevice: () => null,
  };
}

describe('a setting the stick refuses', () => {
  const saved = {
    settings: JSON.parse(JSON.stringify(sdrService.settings)),
    radio: sdrService.radio,
    status: sdrService.status,
    deviceInfo: sdrService.deviceInfo,
    captureCenterHz: sdrService.captureCenterHz,
    profileKey: sdrService.profileKey,
    profiles: JSON.parse(JSON.stringify(sdrService.profiles)),
    decimator: sdrService.decimator,
  };
  let published;
  const onSettings = settings => published.push(settings);

  beforeEach(() => {
    published = [];
    eventBus.on('sdrSettings', onSettings);
  });
  afterEach(() => {
    eventBus.off('sdrSettings', onSettings);
    clearTimeout(sdrService.saveTimer);
    sdrService.saveTimer = null;
    Object.assign(sdrService, {
      ...saved,
      settings: JSON.parse(JSON.stringify(saved.settings)),
      profiles: JSON.parse(JSON.stringify(saved.profiles)),
    });
    sdrService.channels.clear();
    vi.restoreAllMocks();
  });

  function running(failing) {
    const radio = stick(failing);
    Object.assign(sdrService, {
      radio,
      status: SDR_STATUS.RUNNING,
      deviceInfo: { ...R820T },
      captureCenterHz: 100000000,
      profileKey: PROFILE,
      profiles: { ...sdrService.profiles, sticks: {} },
    });
    Object.assign(sdrService.settings, {
      sampleRate: 2400000,
      decimation: 1,
      gainMode: 'manual',
      gain: 20.7,
      stageGain: { lna: 8, mixer: 6, vga: 7 },
      rtlAgc: false,
      ppm: 0,
      tunerBandwidth: 0,
      hfMode: 'auto',
      converterOffsetMhz: 0,
    });
    return radio;
  }

  const stored = key => sdrService.profiles.sticks[PROFILE]?.[key];

  // [setter, the value asked for, the setting key, the stick method that refuses it]
  const CASES = [
    ['setSampleRate', 1024000, 'sampleRate', 'setSampleRate'],
    ['setGainMode', 'auto', 'gainMode', 'setGain'],
    ['setGain', 30.4, 'gain', 'setGain'],
    ['setStageGain', ['lna', 12], 'stageGain', 'setLNAGain'],
    ['setRtlAgc', true, 'rtlAgc', 'setAgcMode'],
    ['setPpm', 12.5, 'ppm', 'setFrequencyCorrection'],
    ['setTunerBandwidth', 1500000, 'tunerBandwidth', 'setTunerBandwidth'],
    ['setConverterOffset', -125, 'converterOffsetMhz', 'setFrequency'],
  ];

  it.each(CASES)('%s: rejects, puts the old value back (memory and profile) and publishes it', async (setter, value, key, method) => {
    running([method]);
    const before = JSON.parse(JSON.stringify(sdrService.settings[key]));
    const args = Array.isArray(value) ? value : [value];
    await expect(sdrService[setter](...args)).rejects.toThrow('USB transfer failed');
    expect(sdrService.settings[key]).toEqual(before);
    expect(stored(key)).toEqual(before);
    expect(published.at(-1)[key]).toEqual(before);
  });

  it('setDecimation: a rebuild that throws anyway (its module is in memory, so only a bug) keeps the old factor and its rate', async () => {
    running([]);
    vi.spyOn(sdrService, 'rebuildDecimator').mockRejectedValueOnce(new Error('decimator build failed'));
    const seen = [];
    sdrService.channels.set('X', { setSampleRate: rate => seen.push(rate) });
    await expect(sdrService.setDecimation(4)).rejects.toThrow('decimator build failed');
    expect(sdrService.settings.decimation).toBe(1);
    expect(stored('decimation')).toBe(1);
    expect(published.at(-1).decimation).toBe(1);
    expect(seen).toEqual([]);
    expect(sdrService.effectiveRate()).toBe(2400000);
  });

  it('a refused converter offset programs the old centre again', async () => {
    const radio = running([]);
    radio.setFrequency.mockImplementationOnce(async hz => {
      radio.calls.push(['setFrequency', hz]);
      throw new Error('USB transfer failed');
    });
    await expect(sdrService.setConverterOffset(-125)).rejects.toThrow();
    // 100 MHz through a −125 MHz converter (225 MHz) refused, then 100 MHz
    // with no converter again: the stick is back where the mapping says.
    expect(radio.calls.filter(([name]) => name === 'setFrequency').map(([, hz]) => hz)).toEqual([225000000, 100000000]);
    expect(sdrService.captureCenterHz).toBe(100000000);
    expect(sdrService.stickHzFor(100000000)).toBe(100000000);
  });

  it('a slider burst the stick refuses entirely lands where it started; a write it took moves that point', async () => {
    const radio = running(['setGain']);
    // Three drag steps in flight at once, all refused.
    const steps = [21.5, 22.9, 25.4].map(gain => sdrService.setGain(gain).catch(error => error));
    expect(sdrService.settings.gain).toBe(25.4); // the panel follows the hand meanwhile
    await Promise.all(steps);
    expect(sdrService.settings.gain).toBe(20.7);
    expect(stored('gain')).toBe(20.7);
    expect(published.at(-1).gain).toBe(20.7);
    // The stick takes 28.0, then refuses 33.8: back to 28.0, not to 20.7.
    radio.allow('setGain');
    await sdrService.setGain(28.0);
    radio.refuse('setGain');
    await expect(sdrService.setGain(33.8)).rejects.toThrow();
    expect(sdrService.settings.gain).toBe(28.0);
  });

  it('an older refused write never undoes a newer one', async () => {
    const radio = running([]);
    let refuseFirst;
    radio.setFrequencyCorrection.mockImplementationOnce(() => new Promise((_, reject) => {
      refuseFirst = () => reject(new Error('USB transfer failed'));
    }));
    const first = sdrService.setPpm(3).catch(error => error);
    await sdrService.setPpm(5); // the stick took it while the first still hung
    refuseFirst();
    expect(await first).toBeInstanceOf(Error);
    expect(sdrService.settings.ppm).toBe(5);
    expect(stored('ppm')).toBe(5);
  });

  it('ownership follows call order, not values: a drag 5 → 6 → 5 whose first 5 fails late ends on 5, like the stick', async () => {
    const radio = running([]);
    // The control lock: writes reach the stick one after another, in call order.
    let chain = Promise.resolve();
    let stickGain = 20.7;
    const plan = { 5: ['fail', 'ok'], 6: ['ok'] };
    radio.setGain.mockImplementation(gain => {
      const write = chain.then(async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
        if (plan[gain].shift() === 'fail') throw new Error('USB transfer failed');
        stickGain = gain;
      });
      chain = write.catch(() => {});
      return write;
    });
    const results = await Promise.allSettled([sdrService.setGain(5), sdrService.setGain(6), sdrService.setGain(5)]);
    expect(results.map(r => r.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
    expect(stickGain).toBe(5);
    expect(sdrService.settings.gain).toBe(5);
    expect(stored('gain')).toBe(5);
    expect(published.at(-1).gain).toBe(5);
  });

  it('the newest call refused puts back what the stick last took, even when an older call set the same value', async () => {
    const radio = running([]);
    let chain = Promise.resolve();
    let stickGain = 20.7;
    const plan = { 5: ['ok', 'fail'], 6: ['ok'] };
    radio.setGain.mockImplementation(gain => {
      const write = chain.then(async () => {
        if (plan[gain].shift() === 'fail') throw new Error('USB transfer failed');
        stickGain = gain;
      });
      chain = write.catch(() => {});
      return write;
    });
    await Promise.allSettled([sdrService.setGain(5), sdrService.setGain(6), sdrService.setGain(5)]);
    expect(stickGain).toBe(6);
    expect(sdrService.settings.gain).toBe(6);
    expect(stored('gain')).toBe(6);
  });

  it('still stores and publishes a value with no stick to write it to', async () => {
    running([]);
    sdrService.radio = null;
    sdrService.status = SDR_STATUS.IDLE;
    await sdrService.setPpm(-4.2);
    expect(sdrService.settings.ppm).toBe(-4.2);
    expect(stored('ppm')).toBe(-4.2);
    expect(published.at(-1).ppm).toBe(-4.2);
  });
});
