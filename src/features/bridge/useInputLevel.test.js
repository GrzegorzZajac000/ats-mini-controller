import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import useInputLevel from './useInputLevel';

// The meter follows the selected input. A fake Web Audio records which
// stream each context was built on.
const made = [];
class FakeContext {
  constructor() { made.push(this); this.closed = false; this.resumed = 0; }
  resume() { this.resumed += 1; return Promise.reject(new Error('refused')); }
  createMediaStreamSource(stream) { this.stream = stream; return { connect() {}, disconnect() {} }; }
  createAnalyser() { return { fftSize: 0, getFloatTimeDomainData(buf) { buf.fill(0.5); } }; }
  close() { this.closed = true; return Promise.resolve(); }
}

beforeEach(() => { made.length = 0; vi.stubGlobal('AudioContext', FakeContext); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('useInputLevel', () => {
  it('re-meters the new stream when the selected input changes', () => {
    const a = { id: 'a' };
    const b = { id: 'b' };
    const ref = { current: a };
    const { result, rerender } = renderHook(({ id }) => useInputLevel(ref, true, true, id), { initialProps: { id: 'one' } });
    expect(made).toHaveLength(1);
    expect(made[0].stream).toBe(a);
    act(() => { vi.advanceTimersByTime(200); });
    expect(result.current.measuring).toBe(true);
    ref.current = b;
    rerender({ id: 'two' });
    expect(made).toHaveLength(2);
    expect(made[0].closed).toBe(true);
    expect(made[1].stream).toBe(b);
  });

  it('resumes a suspended context (a rejected resume is not an error)', async () => {
    renderHook(() => useInputLevel({ current: {} }, true, true, 'x'));
    expect(made[0].resumed).toBe(1);
    await act(async () => { await Promise.resolve(); });
  });

  it('is idle while disabled', () => {
    const { result } = renderHook(() => useInputLevel({ current: {} }, true, false, 'x'));
    expect(made).toHaveLength(0);
    expect(result.current.measuring).toBe(false);
  });
});
