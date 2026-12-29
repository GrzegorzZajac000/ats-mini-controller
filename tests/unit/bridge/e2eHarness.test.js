// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { TONE_HZ, TONE_PEAK, toneWav } from '../../../e2e/support/fakeAudio.mjs';
import { CLIP_DB, SILENCE_DB } from '@/bridge/host/audioInput';

// The pieces of the Playwright harness that are plain data: the fake
// microphone the bridge specs share, and the build flag that keeps guests
// off the internet during e2e.

describe('the e2e fake microphone', () => {
  it('is 2 s of 48 kHz 16-bit mono PCM in a plain RIFF/WAVE file', () => {
    const wav = toneWav();
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.toString('ascii', 8, 16)).toBe('WAVEfmt ');
    expect(wav.readUInt16LE(20)).toBe(1); // PCM
    expect(wav.readUInt16LE(22)).toBe(1); // mono
    expect(wav.readUInt32LE(24)).toBe(48_000);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.toString('ascii', 36, 40)).toBe('data');
    expect(wav.readUInt32LE(40)).toBe(48_000 * 2 * 2);
    expect(wav.length).toBe(44 + 48_000 * 2 * 2);
  });

  it('sits between the Share dialog\'s silence and clipping thresholds, and loops without a click', () => {
    const wav = toneWav();
    let peak = 0;
    for (let i = 44; i < wav.length; i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)) / 32767);
    const peakDb = 20 * Math.log10(peak);
    expect(peakDb).toBeCloseTo(20 * Math.log10(TONE_PEAK), 1);
    expect(peakDb).toBeGreaterThan(SILENCE_DB);
    expect(peakDb).toBeLessThan(CLIP_DB);
    // A whole number of cycles: the last sample is the one just before phase 0, where the loop restarts.
    expect(wav.readInt16LE(44)).toBe(0);
    expect(wav.readInt16LE(wav.length - 2)).toBe(Math.round(Math.sin((-2 * Math.PI * TONE_HZ) / 48_000) * TONE_PEAK * 32767));
  });
});

describe('the e2e build', () => {
  it('— and only it — lets guests gather host candidates only, so no test sends a STUN request', () => {
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
    expect(scripts['e2e:build']).toContain('NEXT_PUBLIC_BRIDGE_LOCAL_ICE=1');
    for (const name of ['dev', 'build', 'start', 'preview', 'deploy', 'upload']) {
      expect(scripts[name], name).not.toContain('NEXT_PUBLIC_BRIDGE_LOCAL_ICE');
    }
    expect(readFileSync('wrangler.jsonc', 'utf8')).not.toContain('NEXT_PUBLIC_BRIDGE_LOCAL_ICE');
  });
});

// Playwright launches Chromium with its own --disable-features list and puts
// a project's args AFTER it; Chromium keeps only the last value of a repeated
// switch. A bridge project that passed just its own feature turned
// MediaRouter (Cast / DIAL discovery: LAN traffic), HttpsUpgrades,
// OptimizationHints… back on. The defaults are
// evaluated from the playwright-core that @playwright/test really launches
// with, so an upgrade that changes them turns this red instead of drifting.
function installedDisabledFeatures() {
  const fromPlaywright = createRequire(createRequire(import.meta.url).resolve('playwright'));
  const bundle = readFileSync(fromPlaywright.resolve('playwright-core/lib/coreBundle'), 'utf8');
  const literal = bundle.match(/\bdisabledFeatures = (\[[\s\S]*?\])\.filter\(Boolean\)/);
  if (!literal) throw new Error('playwright-core no longer defines disabledFeatures where this test looks: re-read its chromiumSwitches');
  // Every string literal outside the `//` comments (a different reading
  // from the config helper's JSON parse, so one parsing bug cannot hide in both).
  const body = literal[1].replace(/\/\/[^\n]*/g, '');
  return [...body.matchAll(/"([^"]*)"/g)].map(m => m[1]).filter(Boolean);
}

describe('the bridge projects\' Chromium switches', () => {
  it('keep every feature Playwright itself disables, plus WebRtcHideLocalIpsWithMdns, in one --disable-features switch', async () => {
    const defaults = installedDisabledFeatures();
    // Not an empty parse: the entry the no-LAN-traffic rule relies on is there.
    // (Playwright 1.65 dropped DialMediaRouteProvider: Chromium M153 removed the
    // feature, and DIAL discovery stays off with MediaRouter; playwright#43458.)
    expect(defaults).toEqual(expect.arrayContaining(['MediaRouter']));
    const { default: config } = await import('../../../playwright.config.mjs');
    for (const name of ['bridge', 'bridge-light']) {
      const args = config.projects.find(p => p.name === name).use.launchOptions.args;
      const switches = args.filter(arg => arg.startsWith('--disable-features='));
      expect(switches, name).toHaveLength(1);
      const features = switches[0].slice('--disable-features='.length).split(',');
      expect(features, name).toEqual(expect.arrayContaining([...defaults, 'WebRtcHideLocalIpsWithMdns', 'HardwareMediaKeyHandling']));
      expect(new Set(features).size, name).toBe(defaults.length + 2);
    }
  });
});

// Chromium (headless shell included) registers a page's Media Session with
// the host OS's media controls (macOS Now Playing / MPRemoteCommandCenter).
// A Pause from the host (Bluetooth headphones send AVRCP Pause whenever
// another app's audio stops) then reached whichever test page played last
// and paused an IQ file mid-test (2026-11-02: four phone file sessions and
// a desktop playback spec, all at 0:02, no input from the test). With
// HardwareMediaKeyHandling off the browser never registers, so nothing
// outside the test can press Play or Pause. Every project, the bridge ones
// included (their own launchOptions replace the shared ones).
describe('every project\'s Chromium', () => {
  it('ignores the host\'s media keys and headphones: HardwareMediaKeyHandling is off, Playwright\'s defaults kept, in one switch', async () => {
    const defaults = installedDisabledFeatures();
    const { default: config } = await import('../../../playwright.config.mjs');
    expect(config.projects.length).toBeGreaterThan(0);
    for (const project of config.projects) {
      const args = (project.use?.launchOptions ?? config.use?.launchOptions)?.args ?? [];
      const switches = args.filter(arg => arg.startsWith('--disable-features='));
      expect(switches, project.name).toHaveLength(1);
      const features = switches[0].slice('--disable-features='.length).split(',');
      expect(features, project.name).toEqual(expect.arrayContaining([...defaults, 'HardwareMediaKeyHandling']));
    }
  });
});
