// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { KEEPALIVE_SRC, createMediaSession, createWakeLock, isAndroid, pauseAudio, probeVolume, resumeAudio, startStream, stopAudio, unlockAudio } from '@/bridge/guest/playback';
import { ANDROID_UA, FakeMetadata, IPHONE_UA, fakeAudio, fakeNav } from './fakes';

describe('unlocking audio inside the Connect gesture', () => {
  it('plays both elements synchronously on Android and asks iOS for the playback session', () => {
    const audio = fakeAudio();
    const keepAlive = fakeAudio();
    const nav = fakeNav({ userAgent: ANDROID_UA });
    expect(unlockAudio({ audio, keepAlive, nav })).toEqual({ keepAlive: true });
    // Synchronously: no await happened between the click and these calls.
    expect(audio.plays).toBe(1);
    expect(keepAlive.plays).toBe(1);
    expect(keepAlive.src).toBe(KEEPALIVE_SRC);
    expect(keepAlive.loop).toBe(true);
    expect(nav.audioSession.type).toBe('playback');
  });

  it('starts no keep-alive off Android and survives a play() that throws or rejects', () => {
    const audio = fakeAudio({ refuse: 'NotAllowedError' });
    const keepAlive = fakeAudio();
    expect(unlockAudio({ audio, keepAlive, nav: fakeNav({ userAgent: IPHONE_UA, audioSession: false }) })).toEqual({ keepAlive: false });
    expect(keepAlive.plays).toBe(0);
    const throwing = fakeAudio();
    throwing.play = () => { throw new Error('boom'); };
    expect(() => unlockAudio({ audio: throwing, keepAlive, nav: fakeNav() })).not.toThrow();
    expect(isAndroid({ userAgent: ANDROID_UA })).toBe(true);
    expect(isAndroid(undefined)).toBe(false);
  });
});

describe('the remote stream', () => {
  it('plays the stream, or asks for a tap when the browser refuses', async () => {
    const audio = fakeAudio();
    expect(await startStream(audio, { id: 's' })).toBe(true);
    expect(audio.srcObject).toEqual({ id: 's' });
    expect(await startStream(fakeAudio({ refuse: 'NotAllowedError' }), {})).toBe(false);
    expect(await startStream(fakeAudio({ refuse: 'AbortError' }), {})).toBe(true);
  });

  it('pauses, resumes and stops both elements', async () => {
    const audio = fakeAudio();
    const keepAlive = fakeAudio();
    keepAlive.src = KEEPALIVE_SRC;
    pauseAudio({ audio, keepAlive });
    expect([audio.paused, keepAlive.paused]).toEqual([true, true]);
    expect(await resumeAudio({ audio, keepAlive, nav: fakeNav() })).toBe(true);
    expect(keepAlive.plays).toBe(1);
    audio.refuse = 'NotAllowedError';
    expect(await resumeAudio({ audio, keepAlive, nav: fakeNav() })).toBe(false);
    stopAudio({ audio, keepAlive });
    expect(audio.srcObject).toBe(null);
    expect(keepAlive.getAttribute('src')).toBe(null);
  });

  it('finds out whether element.volume works here', () => {
    expect(probeVolume(fakeAudio())).toBe(true);
    expect(probeVolume(fakeAudio({ fixedVolume: true }))).toBe(false);
    const audio = fakeAudio();
    audio.volume = 0.3;
    probeVolume(audio);
    expect(audio.volume).toBe(0.3);
  });
});

describe('Media Session', () => {
  it('shows a live stream: metadata, infinite duration, re-applied on the keep-alive’s events', () => {
    const nav = fakeNav();
    const keepAlive = fakeAudio();
    const onPlay = vi.fn();
    const onPause = vi.fn();
    const media = createMediaSession({ nav, keepAlive, onPlay, onPause, MediaMetadataImpl: FakeMetadata });
    media.setTitle('ATS Mini · 9420 kHz', 'Remote radio');
    expect(nav.mediaSession.metadata).toEqual(new FakeMetadata({ title: 'ATS Mini · 9420 kHz', artist: 'Remote radio' }));
    expect(nav.mediaSession.positions.at(-1)).toEqual({ duration: Infinity, playbackRate: 1, position: 0 });
    const before = nav.mediaSession.positions.length;
    for (const name of ['playing', 'loadedmetadata', 'durationchange', 'seeked']) keepAlive.dispatchEvent(new Event(name));
    expect(nav.mediaSession.positions.length).toBe(before + 4);
    nav.mediaSession.handlers.pause();
    nav.mediaSession.handlers.play();
    expect([onPause.mock.calls.length, onPlay.mock.calls.length]).toEqual([1, 1]);
    media.setPlaying(false);
    expect(nav.mediaSession.playbackState).toBe('paused');
    media.dispose();
    expect(nav.mediaSession.metadata).toBe(null);
    expect(nav.mediaSession.handlers.play).toBe(null);
  });

  it('sets the title only when it changes and is inert without the API', () => {
    const nav = fakeNav();
    const media = createMediaSession({ nav, onPlay() {}, onPause() {}, MediaMetadataImpl: FakeMetadata });
    media.setTitle('A', 'x');
    const first = nav.mediaSession.metadata;
    media.setTitle('A', 'x');
    expect(nav.mediaSession.metadata).toBe(first);
    const none = createMediaSession({ nav: {}, onPlay() {}, onPause() {} });
    expect(() => { none.setTitle('A'); none.setPlaying(true); none.dispose(); }).not.toThrow();
  });
});

describe('Keep screen on', () => {
  it('holds a wake lock while wanted and asks again when the page comes back', async () => {
    const nav = fakeNav();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    const wake = createWakeLock({ nav, doc });
    expect(wake.supported).toBe(true);
    expect(await wake.set(true)).toBe(true);
    // The browser drops the lock when the page is hidden…
    doc.visibilityState = 'hidden';
    await nav.wakeLock.held.release();
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(nav.wakeLock.requests).toBe(1);
    // …and the page takes it again when it is visible.
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(nav.wakeLock.requests).toBe(2);
    expect(await wake.set(false)).toBe(false);
    wake.dispose();
    expect(createWakeLock({ nav: fakeNav({ wakeLock: false }), doc }).supported).toBe(false);
  });
});

describe('the Android keep-alive asset', () => {
  it('is 6 s of digital silence, 8 kHz 16-bit mono PCM (the file the spike verified on battery)', () => {
    const wav = readFileSync(new URL('../../../public/bridge/keepalive-silence.wav', import.meta.url));
    expect(wav.length).toBe(44 + 8000 * 2 * 6);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.toString('ascii', 8, 16)).toBe('WAVEfmt ');
    expect([wav.readUInt16LE(20), wav.readUInt16LE(22), wav.readUInt32LE(24), wav.readUInt16LE(34)]).toEqual([1, 1, 8000, 16]);
    expect(wav.toString('ascii', 36, 40)).toBe('data');
    expect(wav.readUInt32LE(40)).toBe(96000);
    expect(wav.subarray(44).every(byte => byte === 0)).toBe(true);
  });

  it('is never touched by the service worker (range requests)', () => {
    const sw = readFileSync(fileURLToPath(new URL('../../../scripts/generate-sw.mjs', import.meta.url)), 'utf8');
    expect(sw).toContain("if (url.pathname.startsWith('/bridge/')) return;");
  });
});

describe('wake lock races and failed plays', () => {
  const deferredNav = () => {
    const nav = fakeNav();
    const made = [];
    nav.wakeLock.request = () => new Promise(resolve => {
      const sentinel = new EventTarget();
      sentinel.released = false;
      sentinel.release = async () => { sentinel.released = true; sentinel.dispatchEvent(new Event('release')); };
      made.push({ sentinel, grant: () => resolve(sentinel) });
    });
    return { nav, made };
  };
  const visibleDoc = () => Object.assign(new EventTarget(), { visibilityState: 'visible' });

  it('gives back a lock granted after it was no longer wanted', async () => {
    const { nav, made } = deferredNav();
    const wake = createWakeLock({ nav, doc: visibleDoc() });
    const on = wake.set(true);
    const off = wake.set(false);
    made[0].grant();
    await on;
    await off;
    expect(made[0].sentinel.released).toBe(true);
    expect(await wake.set(false)).toBe(false);
  });

  it('never holds two sentinels when set(true) and a visibility change overlap', async () => {
    const { nav, made } = deferredNav();
    const doc = visibleDoc();
    const wake = createWakeLock({ nav, doc });
    const first = wake.set(true);
    doc.dispatchEvent(new Event('visibilitychange'));
    const second = wake.set(true);
    expect(made.length).toBe(1);
    made[0].grant();
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(made.length).toBe(1);
  });

  it('reports a play() that throws synchronously', async () => {
    const audio = fakeAudio();
    audio.play = () => { throw new Error('boom'); };
    expect(await resumeAudio({ audio, keepAlive: fakeAudio(), nav: fakeNav() })).toBe(false);
  });

  it('reports a keep-alive whose play() threw as not started', () => {
    const keepAlive = fakeAudio();
    keepAlive.play = () => { throw new Error('boom'); };
    expect(unlockAudio({ audio: fakeAudio(), keepAlive, nav: fakeNav() })).toEqual({ keepAlive: false });
  });
});
