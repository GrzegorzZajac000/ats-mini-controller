import { beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { attachLogBuffer, recentLogLines, resetLogBufferForTests } from './connectionLogBuffer';

beforeEach(() => {
  resetLogBufferForTests();
  attachLogBuffer();
});

const log = message => eventBus.emit('addLog', { message });

describe('recentLogLines', () => {
  it('keeps the lines as the app shows them: a time stamp, then the message', () => {
    log('Received: 0x2.38 FM 10250 kHz');
    const [line, ...rest] = recentLogLines();
    expect(rest).toEqual([]);
    expect(line).toMatch(/^\[.+\] Received: 0x2\.38 FM 10250 kHz$/);
  });

  it('keeps only the last 200, oldest dropped, order preserved', () => {
    for (let i = 0; i < 450; i += 1) log(`line ${i}`);
    const lines = recentLogLines();
    expect(lines).toHaveLength(200);
    expect(lines[0]).toMatch(/line 250$/);
    expect(lines.at(-1)).toMatch(/line 449$/);
  });

  it('is memory only: it writes no storage and makes no request', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const beacon = vi.fn();
    vi.stubGlobal('navigator', { ...navigator, sendBeacon: beacon });
    for (let i = 0; i < 20; i += 1) log(`line ${i}`);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(beacon).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('survives events with no usable message', () => {
    eventBus.emit('addLog', undefined);
    eventBus.emit('addLog', {});
    eventBus.emit('addLog', { message: 42 });
    expect(() => recentLogLines()).not.toThrow();
    expect(recentLogLines().every(line => typeof line === 'string')).toBe(true);
  });

  it('returns a copy: changing it does not change the buffer', () => {
    log('a');
    recentLogLines().push('x');
    expect(recentLogLines()).toHaveLength(1);
  });

  it('attaching twice does not record every line twice', () => {
    attachLogBuffer();
    log('once');
    expect(recentLogLines()).toHaveLength(1);
  });
});

describe('what production does: nothing calls attach', () => {
  it('a freshly loaded module records addLog lines by itself', async () => {
    vi.resetModules();
    const { default: bus } = await import('@/class/EventBus');
    const fresh = await import('./connectionLogBuffer');
    bus.emit('addLog', { message: 'Received: 0x2.38 FM 10250 kHz' });
    expect(fresh.recentLogLines()).toHaveLength(1);
    expect(fresh.recentLogLines()[0]).toMatch(/Received: 0x2\.38/);
  });
});
