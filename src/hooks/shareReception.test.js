import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import logbookService from '@/services/LogbookService';
import { shareReception } from './useLogbook';

const state = vi.hoisted(() => ({ entries: [], next: 1 }));
// The logbook in memory: jsdom has no IndexedDB. Same duplicate rule.
vi.mock('@/services/LogbookService', () => ({
  default: {
    init: vi.fn(async () => {}),
    getAll: () => [...state.entries],
    add: vi.fn(async entry => {
      if (state.entries.some(e => e.freqHz === entry.freqHz && e.mode === entry.mode && Math.abs(e.utc - entry.utc) <= 60_000)) {
        return { added: false, reason: 'duplicate' };
      }
      const id = state.next++;
      state.entries.push({ ...entry, id });
      return { added: true, id };
    }),
    setShareState: vi.fn(async (id, share) => {
      state.entries = state.entries.map(e => (e.id === id ? { ...e, ...share } : e));
    }),
  },
}));

const status = { frequencyHz: 9420000, mode: 'AM', bandName: '31M', bandwidthIdx: 0, rssi: 38, snr: 15 };
const location = { latitude: 52.23, longitude: 21.01 };
const utc = Date.UTC(2026, 11, 27, 12);
const stations = [{ freqKHz: 9420, startMin: 0, endMin: 0, station: 'Voice of Greece' }];
const share = (extra = {}) => shareReception({ status, utc, stations, location, ...extra });
const row = extra => ({ id: 77, utc: utc - 20_000, freqHz: 9420000, mode: 'AM', rssi: 30, snr: 9, station: '', grid: 'KO02mf', shared: false, skipReason: '', ...extra });
const bodies = () => fetch.mock.calls.map(([, init]) => JSON.parse(init.body));

beforeEach(() => {
  vi.useFakeTimers({ now: utc, toFake: ['Date'] });
  state.entries = [];
  vi.stubGlobal('fetch', vi.fn(async () => ({ status: 201 })));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('shareReception', () => {
  it('logs the reception and publishes that one entry', async () => {
    expect(await share()).toEqual({ result: 'shared' });
    expect(bodies()).toEqual([{ utc, freqHz: 9420000, mode: 'AM', rssi: 38, snr: 15, station: 'Voice of Greece', grid6: 'KO02mf' }]);
    expect(state.entries).toHaveLength(1);
    expect(state.entries[0].shared).toBe(true);
  });

  it('publishes the row logged moments ago instead of a second one', async () => {
    state.entries = [row()];
    expect(await share()).toEqual({ result: 'shared' });
    expect(bodies()).toEqual([expect.objectContaining({ utc: utc - 20_000, rssi: 30 })]);
    expect(state.entries).toEqual([expect.objectContaining({ id: 77, shared: true })]);
  });

  it('sends this reading when that row was logged without a location', async () => {
    state.entries = [row({ grid: '' })];
    expect(await share()).toEqual({ result: 'shared' });
    expect(bodies()).toEqual([expect.objectContaining({ utc, rssi: 38, grid6: 'KO02mf' })]);
  });

  it('two presses at once are one request with one answer', async () => {
    state.entries = [row()];
    expect(await Promise.all([share(), share()])).toEqual([{ result: 'shared' }, { result: 'shared' }]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('sends nothing for a station published within the hour', async () => {
    state.entries = [row({ shared: true, utc: utc - 30 * 60_000 })];
    expect(await share()).toEqual({ result: 'already' });
    expect(fetch).not.toHaveBeenCalled();
    expect(state.entries).toHaveLength(1);
  });

  it.each([[429, 'rate-limited'], [503, 'network'], [400, 'rejected']])('a %i keeps the entry with its reason', async (code, reason) => {
    fetch.mockResolvedValue({ status: code });
    expect(await share()).toEqual({ result: 'failed', reason });
    expect(state.entries[0]).toMatchObject({ shared: false, skipReason: reason });
  });

  it('rejects, and sends nothing, when the entry cannot be saved', async () => {
    logbookService.add.mockRejectedValueOnce(new Error('quota'));
    await expect(share()).rejects.toThrow('quota');
    expect(fetch).not.toHaveBeenCalled();
  });
});
