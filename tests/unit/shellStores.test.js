import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import useSponsorsAccess, { resetSponsorsAccess } from '@/hooks/useSponsorsAccess';
import { getDeviceIdentity, publishDeviceIdentity, resetDeviceIdentity } from '@/shell/deviceIdentityStore';
import useDeviceIdentity from '@/shell/useDeviceIdentity';

afterEach(() => {
  resetDeviceIdentity();
  resetSponsorsAccess();
});

describe('deviceIdentityStore', () => {
  it('follows the EventBus: connect, status frames, profile, disconnect', () => {
    const { result } = renderHook(() => useDeviceIdentity());
    expect(result.current).toMatchObject({ connected: false, profileId: null });
    act(() => {
      eventBus.emit('connectionChange', true);
      eventBus.emit('serialLog', { version: 238, profileId: 'official' });
    });
    expect(result.current).toMatchObject({ connected: true, version: 238, profileId: 'official', identityConfirmed: false });
    act(() => publishDeviceIdentity({ transport: 'usb', baudRate: 115200, identityConfirmed: true }));
    expect(result.current).toMatchObject({ transport: 'usb', baudRate: 115200, identityConfirmed: true });
    act(() => eventBus.emit('profileChanged', { profileId: 'monster' }));
    expect(result.current.profileId).toBe('monster');
    act(() => eventBus.emit('connectionChange', false));
    expect(result.current).toMatchObject({ connected: false, transport: null, profileId: null, identityConfirmed: false });
  });

  it('a lost device clears it, and an unchanged frame does not re-render', () => {
    let renders = 0;
    const { result } = renderHook(() => { renders += 1; return useDeviceIdentity(); });
    act(() => eventBus.emit('serialLog', { version: 238, profileId: 'official' }));
    const before = renders;
    act(() => eventBus.emit('serialLog', { version: 238, profileId: 'official' }));
    expect(renders).toBe(before);
    act(() => eventBus.emit('deviceLost'));
    expect(result.current.version).toBeNull();
    expect(getDeviceIdentity().connected).toBe(false);
  });
});

describe('useSponsorsAccess', () => {
  it('probes once with HEAD for every surface on the page', async () => {
    const fetch = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('fetch', fetch);
    const a = renderHook(() => useSponsorsAccess());
    const b = renderHook(() => useSponsorsAccess());
    await waitFor(() => expect(a.result.current).toBe(true));
    expect(b.result.current).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('/sponsors-access.txt', expect.objectContaining({ method: 'HEAD', cache: 'no-store' }));
  });

  it('a 403 (the geo rule) or a failure keeps sponsor surfaces hidden', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 403 })));
    const { result } = renderHook(() => useSponsorsAccess());
    await act(() => Promise.resolve());
    expect(result.current).toBe(false);
    resetSponsorsAccess();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    const again = renderHook(() => useSponsorsAccess());
    await act(() => Promise.resolve());
    expect(again.result.current).toBe(false);
  });
});
