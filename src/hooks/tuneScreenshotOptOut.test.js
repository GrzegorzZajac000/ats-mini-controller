import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import useScanner from '@/hooks/useScanner';
import useShareConfig from '@/hooks/useShareConfig';

// A tune asks for an auto-capture afterwards (useTuning), and a capture
// silences the status stream for about a second and a half: the binary image
// takes the bytes and the firmware turns logging off until the app turns it
// back on. These two callers must opt out of that capture.

describe('tunes that must not trigger the auto-capture', () => {
  afterEach(() => window.history.replaceState(null, '', '/en'));

  it('the station scanner: it samples the signal from status frames right after each tune', async () => {
    const tuneToFreqHz = vi.fn(async () => ({ ok: false, reason: 'partial' }));
    const { result } = renderHook(() => useScanner({ tuneToFreqHz, showToast: vi.fn() }));
    await act(async () => {
      result.current.start([{ freqHz: 9580000, mode: 'AM' }], { dwellMs: 1 });
      await vi.waitFor(() => expect(tuneToFreqHz).toHaveBeenCalled());
    });
    expect(tuneToFreqHz).toHaveBeenCalledWith(9580000, 'AM', { screenshot: false });
  });

  it('applying a shared config: it tunes, sets the rest, then captures once itself', async () => {
    window.history.replaceState(null, '', '/en?f=9580&mode=AM');
    const tuneToFreqHz = vi.fn(async () => ({ ok: false, reason: 'error' }));
    const { result } = renderHook(() => useShareConfig({
      connected: true,
      deviceStatus: { frequencyHz: 7000000, bandName: '40M', mode: 'LSB' },
      tuneToFreqHz,
      cancelTuning: vi.fn(),
      showToast: vi.fn(),
      profile: null,
    }));
    expect(result.current.pendingConfig).not.toBeNull();
    await act(() => result.current.applyPending());
    expect(tuneToFreqHz).toHaveBeenCalledWith(9580000, 'AM', { screenshot: false });
  });
});
