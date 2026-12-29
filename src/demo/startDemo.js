import { track } from '@/analytics/track';
import { parseConfigQuery } from '@/functions/shareConfig';
import connectionService from '@/services/ConnectionService';
import { demoStatus, requestDemoFocus, setDemoStatus } from './demoState';

/**
 * "Try it without a radio": loads the simulated radio and connects to it.
 * Resolves false when it did not start (a radio is connected, a start is
 * already running, the chunk could not load); demoStatus() is then 'failed'
 * only for the last one, and the Connect card says so.
 */
export async function startDemo() {
  // The server build drops the import() behind this check, so the simulator
  // never ships in the Worker.
  if (typeof window === 'undefined') return false;
  if (connectionService.connected || demoStatus() === 'starting') return false;
  setDemoStatus('starting');
  let transport;
  try {
    const { default: DemoTransport } = await import('./DemoTransport');
    // Someone who came to hear a frequency (/?f=…) finds a station on it.
    transport = new DemoTransport({ heardHz: parseConfigQuery(window.location.search)?.freqHz });
  } catch {
    setDemoStatus('failed');
    return false;
  }
  // A real radio connected while the chunk loaded wins.
  if (connectionService.connected) {
    setDemoStatus('idle');
    return false;
  }
  requestDemoFocus('banner');
  await connectionService.connectDemo(transport);
  track('feature_use', { feature: 'demo' });
  return true;
}

/** Ends the demo; focus goes to the Connect card, which replaces the radio. */
export async function endDemo() {
  requestDemoFocus('connect');
  await connectionService.disconnect();
}
