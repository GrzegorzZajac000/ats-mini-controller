import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import useToast, { MAX_TOASTS, MIN_TOAST_MS } from './useToast';

describe('useToast', () => {
  it('shows a toast for at least six seconds, however short the caller asked', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useToast());
    act(() => result.current.showToast('Saved', 'success', 1000));
    expect(result.current.toasts).toMatchObject([{ message: 'Saved', type: 'success', action: null }]);
    act(() => vi.advanceTimersByTime(MIN_TOAST_MS - 1));
    expect(result.current.toasts).toHaveLength(1);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.toasts).toHaveLength(0);
  });

  it('queues toasts, newest last, and drops the oldest past the limit', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useToast());
    act(() => {
      for (let i = 1; i <= MAX_TOASTS + 1; i++) result.current.showToast(`T${i}`, 'info', 10_000);
    });
    expect(result.current.toasts.map(item => item.message)).toEqual(['T2', 'T3', 'T4']);
    expect(result.current.toasts.at(-1).message).toBe('T4');
  });

  it('each toast keeps its own timer; dismissing one leaves the rest', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useToast());
    act(() => result.current.showToast('Long', 'info', 20_000));
    act(() => result.current.showToast('Short', 'info', 6000));
    act(() => vi.advanceTimersByTime(6000));
    expect(result.current.toasts.map(item => item.message)).toEqual(['Long']);
    const id = result.current.toasts[0].id;
    act(() => result.current.dismissToast(id));
    expect(result.current.toasts).toEqual([]);
  });

  it('hover or focus pauses the countdown; leaving resumes it', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useToast());
    act(() => result.current.showToast('Read me', 'info', 8000));
    const id = result.current.toasts[0].id;
    act(() => vi.advanceTimersByTime(5000));
    act(() => result.current.pauseToast(id));
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current.toasts).toHaveLength(1);
    act(() => result.current.resumeToast(id));
    act(() => vi.advanceTimersByTime(2999));
    expect(result.current.toasts).toHaveLength(1);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.toasts).toHaveLength(0);
  });

  it('duration 0 keeps the toast until it is dismissed', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useToast());
    act(() => result.current.showToast('Sticky', 'info', 0, { label: 'Tune', onClick: () => {} }));
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current.toasts[0]?.action?.label).toBe('Tune');
    act(() => result.current.dismissToast(result.current.toasts[0].id));
    expect(result.current.toasts).toEqual([]);
  });

  it('keeps showToast referentially stable (DeviceControlContext relies on it)', () => {
    const { result, rerender } = renderHook(() => useToast());
    const first = result.current.showToast;
    rerender();
    expect(result.current.showToast).toBe(first);
  });
});
