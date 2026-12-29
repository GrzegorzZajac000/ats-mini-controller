import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const applyRadioParams = vi.fn().mockResolvedValue(undefined);
vi.mock('@/functions/applyRadioConfig', () => ({ applyRadioParams: (...a) => applyRadioParams(...a) }));

import useShareConfig from '@/hooks/useShareConfig';

const status = { frequencyHz: 9_650_000, mode: 'AM', bandName: '31M' };

beforeEach(() => {
  applyRadioParams.mockClear();
  window.history.pushState({}, '', '/?f=9500&mode=AM&bw=3.0k&vol=40');
});
afterEach(() => window.history.pushState({}, '', '/'));

const apply = async tuneOutcome => {
  const showToast = vi.fn();
  const tuneToFreqHz = vi.fn().mockResolvedValue(tuneOutcome);
  const hook = renderHook(() => useShareConfig({ connected: true, deviceStatus: status, tuneToFreqHz, cancelTuning: vi.fn(), showToast, profile: {} }));
  await act(async () => { await hook.result.current.applyPending(); });
  return { showToast };
};

describe('applying a shared configuration', () => {
  it.each(['band', 'mode', 'capped'])('a partial tune that stopped on %s does not apply the remaining settings', async stopReason => {
    const { showToast } = await apply({ ok: false, reason: 'partial', stopReason });
    expect(applyRadioParams).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/not applied/i), 'warning', expect.any(Number));
  });

  it('an ordinary partial (close enough) still applies the rest', async () => {
    await apply({ ok: false, reason: 'partial', stopReason: null });
    expect(applyRadioParams).toHaveBeenCalledTimes(1);
  });
});
