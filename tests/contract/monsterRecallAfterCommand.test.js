import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { installFakeRadio, RADIO_SCENARIOS } from '../../e2e/support/fakeRadio.mjs';

// Monster firmware recalls a memory slot with `*N`, written straight to the
// port. A press still waiting in CommandQueue (a guest's Next band sent just
// before) must go out first, or it lands after the recall and moves the
// radio off the slot. The real hook, ConnectionService and USB transport,
// against the fake radio's Monster scenario.

let svc;
let radio;

beforeEach(() => { delete navigator.serial; delete navigator.bluetooth; });
afterEach(async () => { await svc?.disconnect().catch(() => {}); });

it('a Next band still queued is written BEFORE the Monster recall `*N`', async () => {
  radio = installFakeRadio(window, { ...RADIO_SCENARIOS.monster, frameMs: 500 });
  const { default: svcModule } = await import('@/services/ConnectionService');
  svc = svcModule;
  expect(await svc.connect('usb')).toBe(true);

  const { default: useMemorySlots } = await import('@/hooks/useMemorySlots');
  const { getDevice, DEVICE_IDS } = await import('@/devices/registry');
  const profile = getDevice(DEVICE_IDS.ATS_MINI_MONSTER);
  const hook = renderHook(() => useMemorySlots(true, null, 'monster', profile));
  radio.clearWrites?.();

  // Not awaited: the first press goes out at once, Next band waits its turn
  // (the queue spaces presses 50 ms apart).
  const pressed = Promise.all([svc.sendCommand('nextMode'), svc.sendCommand('nextBand')]);
  const recalled = await hook.result.current.recallSlot({ slotNumber: 3, frequency: 9_500_000 });
  await pressed;
  expect(recalled).toBe(true);

  const written = radio.written();
  expect(written).toContain('*3');
  expect(written.indexOf('B')).toBeGreaterThanOrEqual(0);
  expect(written.indexOf('B')).toBeLessThan(written.indexOf('*3'));
}, 15_000);
