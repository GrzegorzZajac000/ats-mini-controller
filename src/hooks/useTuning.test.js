import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { getDevice, DEVICE_IDS } from '@/devices/registry';
import useTuning from '@/hooks/useTuning';

// The tune itself (bytes out, status frames back) is tuneToFrequency's job and
// is covered in scripts/test-devices.mjs; here it stands in for the radio's
// answer so the hook's own reporting can be pinned.
const tuneToFrequency = vi.hoisted(() => vi.fn());
vi.mock('@/functions/tuneToFrequency', () => ({ default: tuneToFrequency }));
vi.mock('@/services/SerialService', () => ({ default: { writer: {} } }));

const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
const STATUS = { version: 241, frequencyHz: 7000000, bandName: '40M', mode: 'LSB' };

function mount() {
  const requests = [];
  const onRequest = payload => requests.push(payload ?? {});
  eventBus.on('autoScreenshotRequest', onRequest);
  const showToast = vi.fn();
  const hook = renderHook(() => useTuning(true, STATUS, showToast, 'v234+', official));
  return { hook, requests, showToast };
}

beforeEach(() => {
  tuneToFrequency.mockReset();
});

describe('useTuning: the screenshot after a tune', () => {
  it('asks for one auto-capture once the radio has reached the new frequency', async () => {
    tuneToFrequency.mockResolvedValue({ success: true, finalFreqHz: 88100000, tunedMode: 'FM' });
    const { hook, requests } = mount();
    await act(() => hook.result.current.tuneToFreqHz(88100000));
    expect(requests).toHaveLength(1);
  });

  it('asks after a tune that got close but not exact too: the radio still moved', async () => {
    tuneToFrequency.mockResolvedValue({ success: false, finalFreqHz: 88000000, tunedMode: 'FM' });
    const { hook, requests } = mount();
    await act(() => hook.result.current.tuneToFreqHz(88100000));
    expect(requests).toHaveLength(1);
  });

  it('a caller that captures on its own terms (or not at all) can opt out', async () => {
    tuneToFrequency.mockResolvedValue({ success: true, finalFreqHz: 88100000, tunedMode: 'FM' });
    const { hook, requests } = mount();
    await act(() => hook.result.current.tuneToFreqHz(88100000, null, { screenshot: false }));
    expect(tuneToFrequency).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(0);
  });

  it('nothing is asked when the tune never ran or failed', async () => {
    const { hook, requests } = mount();
    // Out of every band: refused before anything is sent.
    await act(() => hook.result.current.tuneToFreqHz(500_000_000));
    tuneToFrequency.mockResolvedValue({ success: false, error: 'Serial writer not available' });
    await act(() => hook.result.current.tuneToFreqHz(88100000));
    tuneToFrequency.mockRejectedValue(new Error('Timeout waiting for device status'));
    await act(() => hook.result.current.tuneToFreqHz(88100000));
    expect(requests).toHaveLength(0);
  });
});

describe('useTuning: radio:tuneStarted', () => {
  it('is emitted once a tune starts, before it finishes', async () => {
    let finish;
    tuneToFrequency.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const started = [];
    eventBus.on('radio:tuneStarted', payload => started.push(payload));
    const { hook } = mount();
    let pending;
    act(() => { pending = hook.result.current.tuneToFreqHz(88100000); });
    expect(started).toEqual([{ freqHz: 88100000 }]);
    await act(async () => { finish({ success: true, finalFreqHz: 88100000, tunedMode: 'FM' }); await pending; });
  });

  it('is not emitted for a tune that is refused', async () => {
    const started = [];
    eventBus.on('radio:tuneStarted', payload => started.push(payload));
    const { hook } = mount();
    await act(() => hook.result.current.tuneToFreqHz(500_000_000));
    expect(started).toEqual([]);
  });
});

describe('useTuning: quiet tunes for a remote-bridge guest', () => {
  it('notify: false reports through the returned outcome only', async () => {
    tuneToFrequency.mockResolvedValue({ success: true, finalFreqHz: 88100000, tunedMode: 'FM' });
    const { hook, showToast } = mount();
    let outcome;
    await act(async () => { outcome = await hook.result.current.tuneToFreqHz(88100000, null, { screenshot: false, notify: false }); });
    expect(outcome).toMatchObject({ ok: true, finalFreqHz: 88100000 });
    await act(async () => { outcome = await hook.result.current.tuneToFreqHz(500_000_000, null, { notify: false }); });
    expect(outcome).toMatchObject({ ok: false, reason: 'out-of-range' });
    expect(showToast).not.toHaveBeenCalled();
  });
});
