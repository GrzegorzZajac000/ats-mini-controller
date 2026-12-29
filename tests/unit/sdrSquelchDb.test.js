import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';

// The squelch threshold is stored in whole dB, per VFO
// `squelchDbfs` (−120…0 dBFS, "Open on: level") and `squelchSnrDb` (0…40 dB,
// "Open on: SNR"), with `squelchEnabled` the switch. The old 0–100 level is
// migrated wherever a VFO comes back from somewhere (a stored profile, a
// scene, the Undo copy of a removed VFO); the snapshot carries no 0–100
// `squelch`. The engine's Radio is faked as in
// sdrSessionSeams.test.js (tests/unit/helpers/fakeSdrRadio.js).
vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { radios } = await import('./helpers/fakeSdrRadio.js');
const { default: sdrService } = await import('@/sdr/SdrService');
const {
  SQUELCH_DBFS_MAX, SQUELCH_DBFS_MIN, SQUELCH_SNR_MAX_DB, legacySquelchToDb,
} = await import('@/sdr/tuning');
const { VfoChannel } = await import('@/sdr/vfo/vfo-channel.js');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'SQLDB', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const KEY = '3034:10296:SQLDB';
const SETTINGS_KEY = 'ats-mini-sdr-settings';
const ONE_WINDOW = Object.freeze({ fromHz: 144_606_250, toHz: 146_393_750, stepHz: 12_500 });

const FIRST = {
  vfos: JSON.stringify(sdrService.vfos),
  activeVfoId: sdrService.activeVfoId,
  bookmarks: JSON.stringify(sdrService.bookmarks),
  scanner: JSON.stringify(sdrService.settings.scanner),
};

beforeEach(() => {
  radios.length = 0;
  Object.defineProperty(navigator, 'usb', { value: {}, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
});
afterEach(async () => {
  sdrService.stopScan();
  if (sdrService.streamLoss) await sdrService.streamLoss;
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  sdrService.vfos = JSON.parse(FIRST.vfos);
  sdrService.activeVfoId = FIRST.activeVfoId;
  sdrService.bookmarks = JSON.parse(FIRST.bookmarks);
  sdrService.persistBookmarks();
  sdrService.settings.scanner = JSON.parse(FIRST.scanner);
  localStorage.removeItem(SETTINGS_KEY);
  delete navigator.usb;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function connect() {
  expect(await sdrService.connect({ ...STICK })).toBe(true);
  await sdrService.recenter(145_500_000);
}

function listen(name) {
  const seen = [];
  const on = detail => seen.push(detail);
  eventBus.on(name, on);
  return { seen, off: () => eventBus.off(name, on) };
}

// A stored profile for STICK with these VFOs, loaded as a connect would.
function loadStored(vfos) {
  sdrService.profiles.sticks[KEY] = { vfos };
  sdrService.loadProfile({ ...STICK });
  return sdrService.vfos;
}

describe('the migration table', () => {
  it('names the ranges', () => {
    expect([SQUELCH_DBFS_MIN, SQUELCH_DBFS_MAX, SQUELCH_SNR_MAX_DB]).toEqual([-120, 0, 40]);
  });

  it('level 0 is the squelch switched off, at −60 dBFS (10 dB SNR)', () => {
    expect(legacySquelchToDb(0)).toEqual({ enabled: false, dbfs: -60, snrDb: 10 });
  });

  it('every level 1…100 maps to round(−80 + 0.8 L) dBFS and round(0.3 L) dB, switched on', () => {
    for (let level = 1; level <= 100; level++) {
      expect(legacySquelchToDb(level)).toEqual({
        enabled: true,
        dbfs: Math.round(-80 + 0.8 * level),
        snrDb: Math.round(0.3 * level),
      });
    }
    // The ends and a few rounding points, by hand.
    expect(legacySquelchToDb(1)).toEqual({ enabled: true, dbfs: -79, snrDb: 0 });
    expect(legacySquelchToDb(23)).toEqual({ enabled: true, dbfs: -62, snrDb: 7 });
    expect(legacySquelchToDb(50)).toEqual({ enabled: true, dbfs: -40, snrDb: 15 });
    expect(legacySquelchToDb(100)).toEqual({ enabled: true, dbfs: 0, snrDb: 30 });
    // Every result is a whole dB inside the new ranges.
    for (let level = 0; level <= 100; level++) {
      const { dbfs, snrDb } = legacySquelchToDb(level);
      expect(Number.isInteger(dbfs) && dbfs >= -120 && dbfs <= 0).toBe(true);
      expect(Number.isInteger(snrDb) && snrDb >= 0 && snrDb <= 40).toBe(true);
    }
  });

  it('garbage clamps onto the old slider first', () => {
    expect(legacySquelchToDb(150)).toEqual(legacySquelchToDb(100));
    expect(legacySquelchToDb(-5)).toEqual(legacySquelchToDb(0));
    expect(legacySquelchToDb(Number.NaN)).toEqual(legacySquelchToDb(0));
    expect(legacySquelchToDb(undefined)).toEqual(legacySquelchToDb(0));
  });
});

describe('stored VFOs migrate on load', () => {
  it('a level-mode profile at 50 loads as −40 dBFS, switched on', () => {
    const [vfo] = loadStored([{ freqHz: 145_500_000, mode: 'nfm', squelch: 50, squelchOpenOn: 'level' }]);
    expect(vfo).toMatchObject({ squelchEnabled: true, squelchDbfs: -40, squelchSnrDb: 15, squelchOpenOn: 'level' });
    expect(vfo).not.toHaveProperty('squelch');
  });

  it('an SNR-mode profile at 50 loads as 15 dB SNR', () => {
    const [vfo] = loadStored([{ freqHz: 145_500_000, mode: 'nfm', squelch: 50, squelchOpenOn: 'snr' }]);
    expect(vfo).toMatchObject({ squelchEnabled: true, squelchSnrDb: 15, squelchOpenOn: 'snr' });
  });

  it('level 0, or no level at all, is the squelch off; a stored switch-off stays off at any level', () => {
    const vfos = loadStored([
      { freqHz: 145_500_000, mode: 'nfm', squelch: 0, squelchEnabled: true },
      { freqHz: 145_600_000, mode: 'nfm' },
      { freqHz: 145_700_000, mode: 'nfm', squelch: 80, squelchEnabled: false },
    ]);
    expect(vfos[0]).toMatchObject({ squelchEnabled: false, squelchDbfs: -60, squelchSnrDb: 10 });
    expect(vfos[1]).toMatchObject({ squelchEnabled: false, squelchDbfs: -60, squelchSnrDb: 10 });
    expect(vfos[2]).toMatchObject({ squelchEnabled: false, squelchDbfs: -16, squelchSnrDb: 24 });
  });

  it('the new fields win over a stale level, and clamp to whole dB', () => {
    const vfos = loadStored([
      { freqHz: 145_500_000, mode: 'nfm', squelch: 90, squelchEnabled: true, squelchDbfs: -62.4, squelchSnrDb: 8 },
      { freqHz: 145_600_000, mode: 'nfm', squelchEnabled: true, squelchDbfs: -130, squelchSnrDb: 55 },
      { freqHz: 145_700_000, mode: 'nfm', squelchEnabled: false, squelchDbfs: 5, squelchSnrDb: -3 },
      { freqHz: 145_800_000, mode: 'nfm', squelchEnabled: true, squelchDbfs: -70 },
    ]);
    expect(vfos[0]).toMatchObject({ squelchEnabled: true, squelchDbfs: -62, squelchSnrDb: 8 });
    expect(vfos[1]).toMatchObject({ squelchDbfs: -120, squelchSnrDb: 40 });
    expect(vfos[2]).toMatchObject({ squelchEnabled: false, squelchDbfs: 0, squelchSnrDb: 0 });
    expect(vfos[3]).toMatchObject({ squelchDbfs: -70, squelchSnrDb: 10 });
  });

  it('a stored scene migrates the same way', () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      sticks: {},
      bookmarks: [{
        id: 'bm-scene', kind: 'scene', freqHz: 145_500_000, name: 'Old scene',
        scene: {
          centerHz: 145_500_000, sampleRate: 2_400_000, decimation: 1, activeIndex: 0,
          vfos: [
            { freqHz: 145_500_000, mode: 'nfm', bandwidth: 12_500, stepHz: 12_500, squelch: 50, squelchOpenOn: 'snr' },
            { freqHz: 145_400_000, mode: 'am', bandwidth: 8_000, stepHz: 12_500, squelch: 0 },
          ],
        },
      }],
    }));
    const fresh = new sdrService.constructor();
    const [a, b] = fresh.bookmarks[0].scene.vfos;
    expect(a).toMatchObject({ squelchEnabled: true, squelchDbfs: -40, squelchSnrDb: 15, squelchOpenOn: 'snr' });
    expect(b).toMatchObject({ squelchEnabled: false, squelchDbfs: -60 });
    expect(a).not.toHaveProperty('squelch');
  });

  it('a scene round trip (capture, store, reload) carries the dB fields as they were', async () => {
    await connect();
    sdrService.setVfoSquelchEnabled('A', true);
    sdrService.setVfoSquelchDb('A', -63);
    sdrService.setVfoSquelchSnrDb('A', 17);
    sdrService.setVfoSquelchOpenOn('A', 'snr');
    const scene = sdrService.addBookmark({ kind: 'scene', name: 'dB scene' });
    expect(scene.scene.vfos[0]).toMatchObject({ squelchEnabled: true, squelchDbfs: -63, squelchSnrDb: 17, squelchOpenOn: 'snr' });
    const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY)).bookmarks.find(b => b.id === scene.id);
    expect(stored.scene.vfos[0]).toMatchObject({ squelchEnabled: true, squelchDbfs: -63, squelchSnrDb: 17 });
    expect(stored.scene.vfos[0]).not.toHaveProperty('squelch');
    const fresh = new sdrService.constructor();
    expect(fresh.bookmarks.find(b => b.id === scene.id).scene.vfos[0])
      .toMatchObject({ squelchEnabled: true, squelchDbfs: -63, squelchSnrDb: 17, squelchOpenOn: 'snr' });
  });

  it('the Undo copy of a removed VFO migrates the same way', () => {
    sdrService.addVfo(145_600_000, 'nfm');
    const removed = sdrService.removeVfo('B');
    // A copy from before the change (the 0–100 level, no dB fields).
    const { squelchDbfs: _d, squelchSnrDb: _s, squelchEnabled: _e, ...old } = removed.vfo;
    expect(sdrService.reinsertVfo({ ...removed, vfo: { ...old, squelch: 50 } })).toBe('B');
    expect(sdrService.vfos.find(v => v.id === 'B')).toMatchObject({ squelchEnabled: true, squelchDbfs: -40, squelchSnrDb: 15 });
  });
});

describe('the dB setters', () => {
  it('setVfoSquelchDb stores whole dBFS, clamps to −120…0, persists, publishes and drives the channel', async () => {
    await connect();
    const vfos = listen('sdrVfos');
    try {
      sdrService.setVfoSquelchDb('A', -62.4);
      expect(sdrService.vfos[0].squelchDbfs).toBe(-62);
      expect(sdrService.channels.get('A').squelchDbfs).toBe(-62);
      expect(sdrService.profiles.sticks[KEY].vfos[0].squelchDbfs).toBe(-62);
      expect(vfos.seen.at(-1).vfos[0].squelchDbfs).toBe(-62);
      sdrService.setVfoSquelchDb('A', -130);
      expect(sdrService.vfos[0].squelchDbfs).toBe(-120);
      sdrService.setVfoSquelchDb('A', 5);
      expect(sdrService.vfos[0].squelchDbfs).toBe(0);
      const count = vfos.seen.length;
      sdrService.setVfoSquelchDb('A', Number.NaN);
      sdrService.setVfoSquelchDb('Z', -50);
      expect(vfos.seen).toHaveLength(count);
      expect(sdrService.vfos[0].squelchDbfs).toBe(0);
    } finally {
      vfos.off();
    }
  });

  it('setVfoSquelchSnrDb stores whole dB over 0…40', async () => {
    await connect();
    sdrService.setVfoSquelchSnrDb('A', 8.6);
    expect(sdrService.vfos[0].squelchSnrDb).toBe(9);
    expect(sdrService.channels.get('A').squelchSnrDb).toBe(9);
    expect(sdrService.profiles.sticks[KEY].vfos[0].squelchSnrDb).toBe(9);
    sdrService.setVfoSquelchSnrDb('A', -2);
    expect(sdrService.vfos[0].squelchSnrDb).toBe(0);
    sdrService.setVfoSquelchSnrDb('A', 41);
    expect(sdrService.vfos[0].squelchSnrDb).toBe(40);
  });

  it('the setters work idle and the next connect builds the channel from them', async () => {
    sdrService.setVfoSquelchDb('A', -55);
    sdrService.setVfoSquelchSnrDb('A', 12);
    sdrService.setVfoSquelchEnabled('A', true);
    // No stored profile for this stick: the connect keeps the idle receiver
    // only when nothing is stored, so store what the user set.
    sdrService.profiles.sticks[KEY] = { vfos: sdrService.vfos.map(v => ({ ...v })) };
    await connect();
    const channel = sdrService.channels.get('A');
    expect([channel.squelchEnabled, channel.squelchDbfs, channel.squelchSnrDb]).toEqual([true, -55, 12]);
  });

  it('Auto parks the level 6 dB over the floor, rounded (−84.4 → −78), or the SNR at 10 dB, and switches the squelch on', async () => {
    await connect();
    const channel = sdrService.channels.get('A');
    vi.spyOn(channel, 'getNoiseFloor').mockReturnValue(-84.4);
    expect(sdrService.vfos[0].squelchEnabled).toBe(false);
    expect(sdrService.autoSquelch('A')).toBe(true);
    expect(sdrService.vfos[0]).toMatchObject({ squelchEnabled: true, squelchDbfs: -78 });
    expect(channel.squelchDbfs).toBe(-78);
    expect(channel.squelchEnabled).toBe(true);
    sdrService.setVfoSquelchOpenOn('A', 'snr');
    sdrService.setVfoSquelchSnrDb('A', 25);
    expect(sdrService.autoSquelch('A')).toBe(true);
    expect(sdrService.vfos[0]).toMatchObject({ squelchSnrDb: 10, squelchDbfs: -78 });
    expect(channel.squelchSnrDb).toBe(10);
  });
});

describe('the channel compares in dB', () => {
  // The gate's metric, without a demodulator in the way: the level the
  // demodulator's meter reports, a floor already settled.
  function gateAt(channel, levelDbfs, floorDbfs = -100) {
    channel.demodulator.getSignalLevel = () => levelDbfs;
    channel.floorSnapPending = false;
    channel.lastBlockAt = performance.now();
    channel.noiseFloor = floorDbfs;
    return channel.updateGate(128);
  }

  it('opens above the dBFS threshold and shuts below it', () => {
    const channel = new VfoChannel({ sampleRate: 2_400_000, mode: 'nfm', bandwidth: 12_500, squelchDbfs: -62, squelchTailMs: 0 });
    expect(gateAt(channel, -61)).toBe(true);
    expect(gateAt(channel, -63)).toBe(false);
    channel.setSquelchDbfs(-70);
    expect(gateAt(channel, -63)).toBe(true);
    channel.setSquelchEnabled(false);
    expect(gateAt(channel, -110)).toBe(true);
  });

  it('opens on SNR: the margin over its own floor, in dB', () => {
    const channel = new VfoChannel({
      sampleRate: 2_400_000, mode: 'nfm', bandwidth: 12_500, squelchOpenOn: 'snr', squelchSnrDb: 10, squelchTailMs: 0,
    });
    expect(gateAt(channel, -79, -90)).toBe(true);
    expect(gateAt(channel, -81, -90)).toBe(false);
    channel.setSquelchSnrDb(5);
    expect(gateAt(channel, -84, -90)).toBe(true);
  });
});

describe('the scanner, bookmarks and the snapshot read dB', () => {
  it("a 'squelch' threshold is the VFO's dBFS, followed live; a squelch that is off still refuses", async () => {
    await connect();
    for (const [key, value] of Object.entries({ ...ONE_WINDOW, threshold: 'squelch' })) sdrService.setScannerOption(key, value);
    expect(await sdrService.startScan()).toEqual({ ok: false, reason: 'noSquelch' });
    sdrService.setVfoSquelchEnabled('A', true);
    sdrService.setVfoSquelchDb('A', -62);
    const start = vi.spyOn(sdrService.scanEngine, 'start');
    expect(await sdrService.startScan()).toEqual({ ok: true });
    expect(start.mock.calls[0][1].threshold).toEqual({ dbfs: -62 });
    const setOptions = vi.spyOn(sdrService.scanEngine, 'setOptions');
    sdrService.setVfoSquelchDb('A', -55);
    expect(setOptions).toHaveBeenCalledWith({ threshold: { dbfs: -55 } });
  });

  it("a bookmark's squelchDb applies 1:1 and switches the squelch on", async () => {
    await connect();
    const bm = sdrService.addBookmark({ freqHz: 145_550_000, mode: 'nfm', name: 'Repeater', squelchDb: -70 });
    expect(await sdrService.applyBookmark(bm.id)).toBe(true);
    expect(sdrService.getActiveVfo()).toMatchObject({ squelchEnabled: true, squelchDbfs: -70 });
  });

  // The 0–100 shim is gone (setVfoSquelch and the derived snapshot
  // `squelch`); tests/unit/sdrPairedDrivers.test.js pins that nothing calls
  // or reads them.
  it('the snapshot carries squelchDbfs and squelchSnrDb, and no 0–100 level', async () => {
    const [idle] = sdrService.getVfos();
    expect(idle).toMatchObject({ squelchEnabled: false, squelchDbfs: -60, squelchSnrDb: 10 });
    expect(idle).not.toHaveProperty('squelch');
    sdrService.setVfoSquelchEnabled('A', true);
    sdrService.setVfoSquelchDb('A', -40);
    sdrService.setVfoSquelchOpenOn('A', 'snr');
    sdrService.setVfoSquelchSnrDb('A', 15);
    expect(sdrService.getVfos()[0]).toMatchObject({ squelchEnabled: true, squelchDbfs: -40, squelchSnrDb: 15, squelchOpenOn: 'snr' });
    expect(sdrService.getVfos()[0]).not.toHaveProperty('squelch');
    expect(sdrService.vfos[0]).not.toHaveProperty('squelch');
    expect(sdrService).not.toHaveProperty('setVfoSquelch');
  });
});

describe('the squelch is off by default', () => {
  it('a new profile, a factory VFO and a VFO copied from one with the squelch on all start off', () => {
    delete sdrService.profiles.sticks[KEY];
    sdrService.loadProfile({ ...STICK });
    const [fresh] = sdrService.vfos;
    expect(fresh.squelchEnabled).toBe(false);
    const factoryId = sdrService.addVfo(145_600_000);
    expect(sdrService.vfos.find(v => v.id === factoryId).squelchEnabled).toBe(false);
    sdrService.setVfoSquelchEnabled('A', true);
    const copiedId = sdrService.addVfo(145_700_000, 'nfm', { copyFrom: 'A' });
    const copied = sdrService.vfos.find(v => v.id === copiedId);
    expect(copied.squelchEnabled).toBe(false);
    expect(sdrService.vfos.find(v => v.id === 'A').squelchEnabled).toBe(true);
  });

  it("a stored profile keeps its user's choice: on stays on", () => {
    const [vfo] = loadStored([{ freqHz: 145_500_000, mode: 'nfm', squelchEnabled: true, squelchDbfs: -70, squelchSnrDb: 10 }]);
    expect(vfo).toMatchObject({ squelchEnabled: true, squelchDbfs: -70 });
  });
});

describe('addVfo options', () => {
  it("copyFrom copies the demodulator fields, not the frequency, mute, solo or the squelch switch (a new VFO's squelch is off)", () => {
    sdrService.setVfoMode('A', 'am', 6_000);
    sdrService.setVfoStep('A', 8_330);
    sdrService.setVfoSquelchEnabled('A', true);
    sdrService.setVfoSquelchDb('A', -66);
    sdrService.setVfoSquelchSnrDb('A', 12);
    sdrService.setVfoSquelchTailMs('A', 500);
    sdrService.setVfoAgcPreset('A', 'slow');
    sdrService.setVfoNrEnabled('A', true);
    sdrService.setVfoFilterShape('A', 'sharp');
    sdrService.setVfoPassbandHz('A', 300);
    sdrService.setVfoMuted('A', true);
    sdrService.setVfoSolo('A', true);
    sdrService.setVfoTuningMode('A', 'free');
    sdrService.addManualNotch('A', 1000);
    const id = sdrService.addVfo(118_300_000, 'nfm', { copyFrom: 'A' });
    const b = sdrService.vfos.find(v => v.id === id);
    expect(b).toMatchObject({
      freqHz: 118_300_000, mode: 'am', bandwidth: 6_000, stepHz: 8_330,
      squelchEnabled: false, squelchDbfs: -66, squelchSnrDb: 12, squelchTailMs: 500,
      agcPreset: 'slow', nrEnabled: true, filterShape: 'sharp', passbandHz: 300,
      muted: false, solo: false, tuningMode: 'sticky', manualNotches: [],
    });
  });

  it('copyFrom with a bandwidth or step override: the override wins, the rest is copied', () => {
    sdrService.setVfoMode('A', 'am', 6_000);
    sdrService.setVfoStep('A', 8_330);
    sdrService.setVfoSquelchEnabled('A', true);
    sdrService.setVfoSquelchDb('A', -66);
    const byId = id => sdrService.vfos.find(v => v.id === id);
    const wide = byId(sdrService.addVfo(118_300_000, 'nfm', { copyFrom: 'A', bandwidth: 10_000 }));
    expect(wide).toMatchObject({ mode: 'am', bandwidth: 10_000, stepHz: 8_330, squelchEnabled: false, squelchDbfs: -66 });
    const stepped = byId(sdrService.addVfo(118_400_000, 'nfm', { copyFrom: 'A', stepHz: 25_000 }));
    expect(stepped).toMatchObject({ mode: 'am', bandwidth: 6_000, stepHz: 25_000, squelchDbfs: -66 });
    const both = byId(sdrService.addVfo(118_500_000, 'nfm', { copyFrom: 'A', bandwidth: 4_000, stepHz: 5_000 }));
    expect(both).toMatchObject({ mode: 'am', bandwidth: 4_000, stepHz: 5_000, squelchDbfs: -66 });
  });

  it('without options it is the plain new VFO of today; bandwidth and step options override', () => {
    sdrService.setVfoSquelchEnabled('A', true);
    const byId = id => sdrService.vfos.find(v => v.id === id);
    const plain = byId(sdrService.addVfo(145_600_000, 'usb'));
    expect(plain).toMatchObject({ mode: 'usb', bandwidth: 2_700, stepHz: 12_500, squelchEnabled: false, squelchDbfs: -60 });
    const tuned = byId(sdrService.addVfo(145_700_000, 'nfm', { bandwidth: 25_000, stepHz: 25_000 }));
    expect(tuned).toMatchObject({ mode: 'nfm', bandwidth: 25_000, stepHz: 25_000 });
    // An unknown source and a step off the list fall back as without them.
    const odd = byId(sdrService.addVfo(145_800_000, 'nfm', { copyFrom: 'Z', stepHz: 7 }));
    expect(odd).toMatchObject({ mode: 'nfm', bandwidth: 12_500, stepHz: 12_500 });
  });
});
