import { renderHook } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installFakeRadio, RADIO_SCENARIOS } from '../../e2e/support/fakeRadio.mjs';

// The remote bridge's tune queue runs a guest's waiting tune the moment the
// one before it resolves, through hostController's deps.tuneToFreqHz, which
// useBridgeHost re-binds in an effect after each render: at that moment still
// the callback from the render where tuningInProgress was true.

let svc;
let bus;
let frames;

beforeEach(() => { delete navigator.serial; delete navigator.bluetooth; });
afterEach(async () => { await svc?.disconnect().catch(() => {}); });

const until = (predicate, timeout) => vi.waitFor(() => { if (!predicate()) throw new Error('not yet'); }, { timeout, interval: 20 });

it('a tune waiting in the bridge tune queue runs after the one before it', async () => {
  installFakeRadio(window, { ...RADIO_SCENARIOS.official241, frameMs: 500, bandName: '31M' });
  vi.resetModules();
  ({ default: svc } = await import('@/services/ConnectionService'));
  ({ default: bus } = await import('@/class/EventBus'));
  frames = [];
  bus.on('serialLog', f => frames.push(f));
  await svc.connect('usb');
  await until(() => frames.at(-1)?.bandName === '31M', 3000);

  const { default: useTuning } = await import('@/hooks/useTuning');
  const { createTuneQueue } = await import('@/bridge/tuneQueue');
  const { getDevice, DEVICE_IDS } = await import('@/devices/registry');
  const profile = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  const deps = {};
  const hook = renderHook(({ status }) => {
    const tuning = useTuning(true, status, vi.fn(), 'v234+', profile);
    useEffect(() => { deps.tuneToFreqHz = tuning.tuneToFreqHz; }); // as useBridgeHost binds it
    return tuning;
  }, { initialProps: { status: frames.at(-1) } });
  bus.on('serialLog', status => hook.rerender({ status }));

  const queue = createTuneQueue(i => deps.tuneToFreqHz(i.hz, i.mode, { screenshot: false, notify: false }));
  const first = queue.push({ hz: 9_580_000, mode: 'AM' });
  await until(() => hook.result.current.tuningInProgress, 2000);
  const second = queue.push({ hz: 9_700_000, mode: 'AM' });
  const [a, b] = await Promise.all([first, second]);
  expect(a.ok).toBe(true);
  expect(b).toMatchObject({ ok: true });
}, 30_000);
