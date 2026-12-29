import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installFakeRadio, RADIO_SCENARIOS } from '../../e2e/support/fakeRadio.mjs';

// The tracker against the real ConnectionService, transports, WireDecoder and
// FirmwareDetector, with the e2e fake radio on the wire: the reason words in
// `firmware` must come from the decisions the real detector emits, not from
// the shapes the unit test assumes. No bootstrap hook here (it sends 't' and
// '$' from the controller page), so an official radio with its log off stays
// silent, as it does when the person leaves the page early.
//
// Fake timers drive both the fake radio and the detector's clock; fresh
// modules per test, because the service, EventBus and consent store are
// singletons.

let app;

async function connect(scenario, { via = 'usb', ...extra } = {}) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  const radio = installFakeRadio(window, { ...RADIO_SCENARIOS[scenario], frameMs: 200, ...extra });
  vi.resetModules();
  const { saveChoice, resetConsentForTests } = await import('@/consent/consentStore');
  const { startAnalytics } = await import('./track');
  const { startConnectionTracker, IDENTIFY_DEADLINE_MS } = await import('./connectionTracker');
  const { default: connectionService } = await import('@/services/ConnectionService');
  const { default: eventBus } = await import('@/class/EventBus');
  resetConsentForTests();
  saveChoice({ analytics: true }); startAnalytics();
  const stop = startConnectionTracker();
  const decisions = [];
  // An ask by its evidence ('silence', 'cat', 'fingerprint'), anything else by its type.
  eventBus.on('firmwareDetection', d => decisions.push(d.type === 'ask' ? d.evidence : d.type));
  const ok = await connectionService.connect(via);
  app = { connectionService, eventBus, radio, stop, decisions, ok, deadline: IDENTIFY_DEADLINE_MS };
  return app;
}

const results = () => (window.dataLayer ?? []).map(a => [...a]).filter(a => a[0] === 'event' && a[1] === 'device_connect_result').map(a => a[2]);

// Advances the clock in small steps (the streams settle between them) until
// the predicate holds or `ms` have passed.
async function runUntil(predicate, ms) {
  for (let spent = 0; spent <= ms && !predicate(); spent += 100) await vi.advanceTimersByTimeAsync(100);
  return predicate();
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
  window.localStorage.clear();
  document.head.innerHTML = ''; window.dataLayer = undefined; window.gtag = undefined;
  delete navigator.serial;
  delete navigator.bluetooth;
});

afterEach(async () => {
  app?.stop();
  await app?.connectionService.disconnect().catch(() => {});
  app = null;
  vi.useRealTimers();
});

it('a streaming official radio is reported as official, well inside the deadline', async () => {
  await connect('official238');
  expect(app.ok).toBe(true);
  expect(await runUntil(() => results().length > 0, app.deadline - 1000)).toBe(true);
  expect(results()).toEqual([expect.objectContaining({ result: 'ok', firmware: 'official', transport: 'usb' })]);
});

it.each(['usb', 'ble'])('a radio whose port is set to CAT is reported as cat over %s, as soon as the detector says so', async via => {
  await connect('officialCat', { via });
  expect(await runUntil(() => results().length > 0, app.deadline - 1000)).toBe(true);
  expect(app.decisions).toContain('cat');
  expect(results()).toEqual([expect.objectContaining({ result: 'ok', firmware: 'cat', transport: via })]);
});

it('a silent radio waits for the person; closing the connection then says silent', async () => {
  await connect('silent');
  await runUntil(() => app.decisions.includes('silence'), app.deadline - 1000);
  expect(app.decisions).toContain('silence');
  expect(results()).toEqual([]);
  await app.connectionService.disconnect();
  expect(results()).toEqual([expect.objectContaining({ result: 'ok', firmware: 'silent' })]);
});

it('a silent radio left alone is reported as silent at the deadline, once', async () => {
  await connect('silent');
  expect(await runUntil(() => results().length > 0, app.deadline + 1000)).toBe(true);
  expect(results()).toEqual([expect.objectContaining({ firmware: 'silent' })]);
  await app.connectionService.disconnect();
  expect(results()).toHaveLength(1);
});

it('a new Berndt radio is reported by the question it raised when nobody answers it', async () => {
  await connect('berndt');
  await runUntil(() => app.decisions.includes('fingerprint'), app.deadline - 1000);
  expect(app.decisions).toContain('fingerprint');
  await app.connectionService.disconnect();
  expect(results()).toEqual([expect.objectContaining({ firmware: 'ask_berndt' })]);
});

it('a reply nobody recognises is reported as unidentified when the verdict lands', async () => {
  await connect('unidentified');
  // Before the deadline: the verdict ends the wait, not the clock.
  expect(await runUntil(() => results().length > 0, app.deadline - 1000)).toBe(true);
  expect(app.decisions).toContain('unidentified');
  expect(results()).toEqual([expect.objectContaining({ firmware: 'unidentified' })]);
});

it('a radio unplugged before it was identified is reported as closed', async () => {
  await connect('silent');
  await vi.advanceTimersByTimeAsync(1000);
  app.radio.unplug();
  expect(await runUntil(() => results().length > 0, 3000)).toBe(true);
  expect(results()).toEqual([expect.objectContaining({ result: 'ok', firmware: 'closed' })]);
});
