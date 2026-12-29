import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { resetBridgeStore } from '@/shell/bridgeStore';
import { DeviceContexts, makeDeviceControl, makeDeviceStatus } from '../../../tests/utils/contexts';
import { renderWithIntl } from '../../../tests/utils/render';
import BridgeHostMount from './BridgeHostMount';

// What `next/dynamic` is in the App Router (React.lazy, a failed load throws
// into the tree). Plain vitest resolves the Pages Router one, which swallows
// load errors into its `loading` component and would hide the crash.
vi.mock('next/dynamic', async () => {
  const app = await import('next/dist/shared/lib/app-dynamic');
  return { default: app.default.default ?? app.default };
});

// The bridge chunk as the network sees it: `fail` loads answer like a chunk
// that is gone after a deploy (404), then it loads. A module that failed is
// asked for again on the next import (vitest re-runs the factory, as the
// bundler re-requests a chunk); one that loaded is cached.
const chunk = vi.hoisted(() => ({ fail: 0, loads: 0 }));
vi.mock('./BridgeHost', () => {
  chunk.loads += 1;
  if (chunk.fail > 0) {
    chunk.fail -= 1;
    throw new Error('Failed to load chunk /_next/static/chunks/bridge.js');
  }
  return { default: () => <p>Bridge host</p> };
});

const FRAME = { version: 242, frequencyHz: 9_580_000, mode: 'AM', bandName: '31M', volume: 35 };
const ready = () => makeDeviceStatus({ version: 242, deviceStatus: FRAME, detectorStatus: 'confirmed' });

beforeEach(() => {
  resetBridgeStore();
  Object.defineProperty(navigator, 'userAgentData', { value: { mobile: false }, configurable: true });
});
afterEach(() => {
  delete navigator.userAgentData;
});

// Order matters: the module registry lives as long as this file.
describe('BridgeHostMount: loading the bridge chunk', () => {
  it('loads nothing until "Share radio" is asked for, even once sharing is possible', async () => {
    const control = makeDeviceControl({ serial: { connected: true, transport: 'ble' } });
    const { container } = renderWithIntl(<DeviceContexts status={ready()} control={control}><BridgeHostMount /></DeviceContexts>);
    await act(async () => {});
    expect(chunk.loads).toBe(0);
    expect(container).toBeEmptyDOMElement();
  });

  it('a chunk that fails to load keeps the app alive, says to reload, and a later "Share radio" tries again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {}); // React reports the caught error
    chunk.fail = 1;
    const before = chunk.loads;
    const control = makeDeviceControl();
    renderWithIntl(<DeviceContexts control={control}><p>The rest of the app</p><BridgeHostMount /></DeviceContexts>);
    act(() => { eventBus.emit('bridge:open'); });
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledWith(
      'The app was updated — reload the page to share.', 'warning', 6000, null, { live: 'polite' },
    ));
    expect(screen.getByText('The rest of the app')).toBeInTheDocument();
    expect(screen.queryByText('Bridge host')).toBeNull();
    expect(chunk.loads).toBe(before + 1);
    act(() => { eventBus.emit('bridge:open'); });
    expect(await screen.findByText('Bridge host')).toBeInTheDocument();
    expect(chunk.loads).toBe(before + 2);
    expect(control.toast.showToast).toHaveBeenCalledTimes(1);
  });
});
