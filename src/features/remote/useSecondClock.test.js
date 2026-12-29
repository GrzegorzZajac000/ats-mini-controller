import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import useSecondClock from './useSecondClock';
import { secondsLeft } from './guestFormat';

afterEach(() => vi.useRealTimers());

describe('useSecondClock', () => {
  it('rounds up to the second, so "try again in N s" never reads lower than the button’s count', () => {
    vi.useFakeTimers({ now: 100400, toFake: ['Date', 'setInterval', 'clearInterval'] });
    const { result } = renderHook(() => useSecondClock(true));
    expect(result.current).toBe(101000);
    // 8 s from the moment of the error (100400 + 8000): the button says 8, never 7.
    expect(secondsLeft(108400, result.current)).toBe(8);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(result.current).toBe(102000);
  });
});
