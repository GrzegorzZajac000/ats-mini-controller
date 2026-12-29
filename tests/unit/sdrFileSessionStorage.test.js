// App code (not a port). Nothing of a file session is stored: the
// browser's storage is byte for byte the same before and after an open,
// the transport, a corrected centre, VFO and settings changes, and the
// close; the only change allowed is one the user makes to a global list (a
// bookmark: the positive control). No request leaves the page either.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import config from '@/const/config';

const ctl = vi.hoisted(() => ({}));
vi.mock('@/sdr/sources/file/load.js', async () => {
  const { fakeFileDriverModule } = await import('./helpers/fakeIqSource.js');
  return fakeFileDriverModule(ctl, await vi.importActual('@/sdr/sources/file/load.js'));
});

const { fileDriverControl, fileProbe } = await import('./helpers/fakeIqSource.js');
const { default: sdrService } = await import('@/sdr/SdrService');

/** Every key of both storages, as stored. */
function snapshot() {
  const read = storage => Object.fromEntries(Array.from({ length: storage.length }, (_, i) => storage.key(i)).sort().map(k => [k, storage.getItem(k)]));
  return JSON.stringify({ local: read(localStorage), session: read(sessionStorage) });
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

beforeEach(() => {
  Object.assign(ctl, fileDriverControl());
  ctl.now = () => 0;
  // A returning user: a stick used before, its profile, a bookmark.
  localStorage.setItem(config.sdr.pairedStorageKey, JSON.stringify({
    sticks: [{ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'KEEP', label: 'Blog V4', tuner: 'R828D', lastUsed: '2026-10-20' }],
  }));
  sdrService.profiles = {
    sticks: { '3034:10296:KEEP': { volume: 30, vfos: [{ freqHz: 145_100_000, mode: 'nfm' }] } },
    bookmarks: [],
  };
  sdrService.bookmarks = [];
  localStorage.setItem(config.sdr.settingsStorageKey, JSON.stringify(sdrService.profiles));
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
});
afterEach(async () => {
  await sdrService.disconnect();
  sdrService.profiles = { sticks: {} };
  sdrService.bookmarks = [];
  vi.restoreAllMocks();
});

describe('a file session stores nothing', () => {
  it('storage is identical before and after open, play, seek, loop, speed, setFileCentre, VFO and setting changes, and close', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in this test'));
    const before = snapshot();
    expect(await sdrService.openIqFile(fileProbe())).toEqual({ ok: true });
    await sdrService.pausePlayback();
    await sdrService.playPlayback();
    await sdrService.seekPlayback(4);
    await sdrService.setPlaybackLoop(true);
    await sdrService.setPlaybackSpeed(2);
    await sdrService.setPlaybackSpeed(1);
    expect(sdrService.setFileCentre(145_010_000)).toEqual({ ok: true });
    const id = sdrService.addVfo(145_200_000, 'am');
    await sdrService.tune(id, 145_300_000);
    sdrService.setVolume(80);
    sdrService.setVfoSquelchEnabled(id, true);
    expect(sdrService.setScannerOption('stepHz', 25_000)).toEqual({ ok: true });
    // Past the debounced write (SAVE_DEBOUNCE_MS), and the pagehide flush.
    await wait(600);
    window.dispatchEvent(new Event('pagehide'));
    expect(snapshot()).toBe(before);
    await sdrService.disconnect();
    await wait(600);
    expect(snapshot()).toBe(before);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a bookmark the user adds is kept (the one allowed change, a global list)', async () => {
    const before = snapshot();
    expect(await sdrService.openIqFile(fileProbe())).toEqual({ ok: true });
    expect(sdrService.addBookmark({ name: 'Repeater', freqHz: 145_100_000, mode: 'nfm' })).toBeTruthy();
    const after = snapshot();
    expect(after).not.toBe(before);
    const stored = JSON.parse(localStorage.getItem(config.sdr.settingsStorageKey));
    expect(stored.bookmarks.map(b => b.name)).toEqual(['Repeater']);
    // The stick's own profile is untouched by the session's changes.
    expect(stored.sticks).toEqual({ '3034:10296:KEEP': { volume: 30, vfos: [{ freqHz: 145_100_000, mode: 'nfm' }] } });
  });
});

describe('integration: the file driver\'s own source', () => {
  it('stores nothing either', async () => {
    const { wavBytes, fileOf } = await import('./helpers/iqFileFixtures.js');
    ctl.real = true;
    const before = snapshot();
    const probed = await sdrService.probeIqFile([fileOf(wavBytes({ format: 'cu8', rate: 48_000, frames: 48_000 }), 'gqrx_20261024_080000_145000000_48000_fc.wav')]);
    expect(probed.ok).toBe(true);
    expect(await sdrService.openIqFile(probed.probe, { centreHz: 145_000_000 })).toEqual({ ok: true });
    await sdrService.seekPlayback(0.5);
    await sdrService.setPlaybackLoop(true);
    sdrService.setVolume(12);
    await wait(600);
    await sdrService.disconnect();
    expect(snapshot()).toBe(before);
  });
});
