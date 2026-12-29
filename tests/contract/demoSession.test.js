import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The demo through the app's real ConnectionService and WireDecoder, and what
// it must leave alone: storage, the analytics of connecting, the real links.

let app;
async function start(radio = {}) {
  vi.resetModules();
  const { default: service } = await import('@/services/ConnectionService');
  const { default: eventBus } = await import('@/class/EventBus');
  const { default: DemoTransport } = await import('@/demo/DemoTransport');
  const demoState = await import('@/demo/demoState');
  const events = { serialLog: [], memorySlot: [], screenshotEnd: [], connectionChange: [], connectStart: [], connectDone: [], firmwareDetection: [], profileConfirmed: [] };
  const demoWhenAnnounced = [];
  for (const name of Object.keys(events)) eventBus.on(name, payload => events[name].push(payload));
  eventBus.on('connectionChange', () => demoWhenAnnounced.push(demoState.isDemo()));
  const newTransport = () => new DemoTransport({ frameMs: 20, drawScreen: () => null, ...radio });
  const ok = await service.connectDemo(newTransport());
  app = { service, eventBus, demoState, events, ok, newTransport, demoWhenAnnounced };
  return app;
}
const until = predicate => vi.waitFor(() => { if (!predicate()) throw new Error('not yet'); }, { timeout: 2000, interval: 10 });

beforeEach(() => window.localStorage.clear());
afterEach(async () => { await app?.service.disconnect(); app = null; });

describe('a demo session', () => {
  it('connects as a confirmed official radio and asks nothing', async () => {
    const { service, events, ok, demoState, demoWhenAnnounced } = await start();
    expect(ok).toBe(true);
    expect(service).toMatchObject({ connected: true, transportType: 'demo', baudRate: null });
    expect(service.detectorState).toMatchObject({ status: 'confirmed', profileId: 'official' });
    await until(() => events.serialLog.length >= 3);
    expect(events.serialLog[0]).toMatchObject({ version: 250, profileId: 'official', bandName: 'VHF', mode: 'FM', frequencyHz: 100600000 });
    expect(demoState.isDemo()).toBe(true);
    expect(demoWhenAnnounced).toEqual([true]);
    expect(events.firmwareDetection).toEqual([]);
  });

  it('tunes, lists and takes memory slots, and captures the screen', async () => {
    const { service, events } = await start();
    await service.writer.write(new TextEncoder().encode('F94200000\r'));
    await until(() => events.serialLog.at(-1)?.frequencyHz === 94200000);
    await service.sendCommand('showMemorySlots');
    await until(() => events.memorySlot.length >= 6);
    await service.writer.write(new TextEncoder().encode('#09,31M,9580000,AM,Mine\r'));
    await until(() => events.memorySlot.some(s => s.index === 9 && s.name === 'Mine'));
    service.screenshotMode = 'binary';
    await service.sendCommand('screenshotBinary');
    await until(() => events.screenshotEnd.length === 1);
    expect(events.screenshotEnd[0].length).toBe(66 + 320 * 170 * 2);
  });

  it('is not a connection to the analytics, and stores nothing', async () => {
    const { service, events } = await start();
    await until(() => events.serialLog.length >= 2);
    service.resetFirmwareChoice();
    expect(service.detectorState.status).toBe('confirmed');
    await service.disconnect();
    expect([events.connectStart, events.connectDone, events.profileConfirmed]).toEqual([[], [], []]);
    expect(window.localStorage.length).toBe(0);
  });

  it('ends without a trace: no frames, no demo transport, a fresh radio next time', async () => {
    const { service, events, demoState, newTransport } = await start();
    await service.writer.write(new TextEncoder().encode('#09,31M,9580000,AM,Mine\r'));
    await until(() => events.memorySlot.length === 1);
    await service.disconnect();
    expect(events.connectionChange).toEqual([true, false]);
    expect(demoState.isDemo()).toBe(false);
    expect(Object.keys(service.transports)).toEqual(['usb', 'ble']);
    const seen = events.serialLog.length;
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(events.serialLog.length).toBe(seen);

    await service.connectDemo(newTransport());
    events.memorySlot.length = 0;
    await service.sendCommand('showMemorySlots');
    await until(() => events.memorySlot.length >= 6);
    expect(events.memorySlot.some(s => s.index === 9)).toBe(false);
  });

  it('does not replace a live connection', async () => {
    const { service, newTransport } = await start();
    expect(await service.connectDemo(newTransport())).toBe(false);
  });
});

describe('what the demo holds back', () => {
  it('recent tunes and the report’s receiver', async () => {
    await start();
    const { rememberTune } = await import('@/features/controller/recentTunes');
    const { deviceFacts } = await import('@/reporting/deviceFacts');
    rememberTune(100600000);
    expect(window.localStorage.length).toBe(0);
    expect(deviceFacts()).toEqual({ family: 'ats', firmware: 'demo' });
  });

  it('tool use: only the demo itself is counted', async () => {
    const sent = [];
    vi.doMock('@/consent/vendors', () => ({ GA_VENDOR_ID: 'ga', analyticsAvailable: () => true }));
    vi.doMock('@/consent/consentStore', () => ({ isVendorAllowed: () => true }));
    vi.doMock('@/analytics/gtag', () => ({ send: (...a) => sent.push(a), startGtag() {}, stopGtag() {}, deleteGaCookies() {}, sanitizeLocation: x => x }));
    try {
      const { service } = await start();
      const { track } = await import('@/analytics/track');
      for (const feature of ['scanner', 'demo', 'demo_connect']) track('feature_use', { feature });
      track('gear_nav_click', { placement: 'demo' });
      expect(sent.map(a => Object.values(a[2])[0])).toEqual(['demo', 'demo_connect', 'demo']);
      await service.disconnect();
      track('feature_use', { feature: 'scanner' });
      expect(sent.at(-1)[2]).toEqual({ feature: 'scanner' });
    } finally {
      vi.doUnmock('@/consent/vendors');
      vi.doUnmock('@/consent/consentStore');
      vi.doUnmock('@/analytics/gtag');
    }
  });
});

describe('the simulator stays out of the pages', () => {
  const walk = dir => readdirSync(dir).flatMap(name => {
    const file = path.join(dir, name);
    return statSync(file).isDirectory() ? walk(file) : /\.js$/.test(name) && !/\.test\.js$/.test(name) ? [file] : [];
  });
  it('one import() brings it in, behind a check the server build drops', () => {
    const importers = walk('src').filter(f => /DemoTransport['"]|demoRadio(\.js)?['"]|demoSignal(\.js)?['"]|drawDemoScreen(\.js)?['"]/.test(readFileSync(f, 'utf8')));
    expect(importers.sort()).toEqual(['src/demo/DemoTransport.js', 'src/demo/demoRadio.js', 'src/demo/drawDemoScreen.js', 'src/demo/startDemo.js']);
    const source = readFileSync('src/demo/startDemo.js', 'utf8');
    expect(source.match(/\bimport\(/g)).toHaveLength(2); // the comment and the call
    expect(source.indexOf("typeof window === 'undefined'")).toBeLessThan(source.indexOf('await import('));
  });
});
