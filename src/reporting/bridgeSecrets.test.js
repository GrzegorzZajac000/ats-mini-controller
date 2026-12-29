import { describe, expect, it, vi } from 'vitest';
import { newRoomId } from '@/bridge/protocol';
import { buildReport } from './buildReport';

// The host controller registers the running share's password and room id as
// report secrets (useBridgeHost.getHostController), so a report built while
// sharing never carries them, wherever they show up.

const room = newRoomId();
const snapshot = vi.hoisted(() => ({ current: { password: null, link: null } }));
vi.mock('@/features/bridge/hostController', () => ({ createHostController: () => ({ getSnapshot: () => snapshot.current, subscribe: () => () => {} }) }));
vi.mock('@/services/SerialService', () => ({ default: {} }));

const { getHostController, setHostControllerForTests } = await import('@/features/bridge/useBridgeHost');

describe('bridge secrets in a report', () => {
  it('the share password and room id, as the controller holds them, are scrubbed from a description', () => {
    setHostControllerForTests(null);
    getHostController();
    snapshot.current = { password: 'this is my own share password', link: `https://atsminiradio.com/en/remote#${room}` };
    const report = buildReport({ source: 'footer', description: `pw this is my own share password room ${room}` });
    expect(report.description).not.toContain('this is my own share password');
    expect(report.description).not.toContain(room);
  });

  it('with no share running there is nothing to scrub and nothing breaks', () => {
    snapshot.current = { password: null, link: null };
    expect(buildReport({ source: 'footer', description: 'plain text' }).description).toBe('plain text');
  });
});
