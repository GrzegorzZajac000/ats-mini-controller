// App code (not a port). A slotted decoder (FT8: a burst of rows every 15 s)
// on the card: its status word and message rate do not pulse with the slots
// (DecoderHost), and the registry knows its usual frequencies and its slot.
import { describe, expect, it, vi } from 'vitest';
import { DecoderHost } from '@/sdr/decoders/DecoderHost.js';
import { decoderById } from '@/sdr/decoders/registry.js';

const SLOT_MS = 15_000;

function slotted(slotMs) {
  const decoder = {
    messages: 0,
    process: () => {},
    snapshot: () => null,
    stats: () => ({ messages: decoder.messages }),
    setSettings: () => {},
    reset: () => {},
    dispose: () => {},
  };
  const emit = vi.fn();
  const host = new DecoderHost({ now: () => 0, wallNow: () => 0, emit });
  const entry = Object.freeze({
    id: 'slots', family: 'amateur', titleKey: 'slots', legalClass: 'L0', needs: { tap: 'audio', rateHz: 48_000 }, runsIn: 'main', views: ['list'], exports: [],
    ...(slotMs ? { slotMs } : {}),
    load: async () => ({ createDecoder: () => decoder }),
  });
  return { host, entry, decoder };
}

// Five rows land at every slot's end; the host ticks ten times a second.
function runSlots(host, decoder, slots, slotMs = SLOT_MS) {
  const seen = [];
  const end = slots * slotMs;
  for (let t = 100; t <= end; t += 100) {
    if (t % slotMs === 0) decoder.messages += 5;
    host.endBlock(t);
    if (t > slotMs) seen.push(host.runs()[0]);
  }
  return seen;
}

describe('a slotted run on the card', () => {
  it('reads "decoding" through the quiet part of every FT8 slot', async () => {
    const { host, entry, decoder } = slotted(SLOT_MS);
    await host.start(entry, { kind: 'vfo', vfoId: 'A' });
    const statuses = new Set(runSlots(host, decoder, 8).map(r => r.status));
    expect([...statuses]).toEqual(['decoding']);
  });

  it('goes back to "listening" once two whole slots brought nothing', async () => {
    const { host, entry, decoder } = slotted(SLOT_MS);
    await host.start(entry, { kind: 'vfo', vfoId: 'A' });
    runSlots(host, decoder, 2);
    const last = 2 * SLOT_MS;
    const tickTo = end => {
      for (let t = last + 100; t <= end; t += 100) host.endBlock(t);
    };
    tickTo(last + 2 * SLOT_MS - 400);
    expect(host.runs()[0].status).toBe('decoding');
    tickTo(last + 2 * SLOT_MS + 400);
    expect(host.runs()[0].status).toBe('listening');
  });

  it('never reads a message rate of 0 between the bursts, once the first has landed', async () => {
    const { host, entry, decoder } = slotted(SLOT_MS);
    await host.start(entry, { kind: 'vfo', vfoId: 'A' });
    const rates = runSlots(host, decoder, 12).map(r => r.msgsPerSec);
    expect(Math.min(...rates)).toBeGreaterThan(0);
  });

  it('an entry with no slot keeps the 10 s hold', async () => {
    const { host, entry, decoder } = slotted(0);
    await host.start(entry, { kind: 'vfo', vfoId: 'A' });
    decoder.messages = 1;
    host.endBlock(1_000);
    expect(host.runs()[0].status).toBe('decoding');
    host.endBlock(11_500);
    expect(host.runs()[0].status).toBe('listening');
  });
});

describe('the FT entries', () => {
  it('name their slots', () => {
    expect(decoderById('ft8').slotMs).toBe(15_000);
    expect(decoderById('ft4').slotMs).toBe(7_500);
  });

  it('hold their numeric columns, so a new row never re-divides the table', async () => {
    for (const path of ['ft8', 'ft4']) {
      const { createDecoder } = await import(`@/sdr/decoders/${path}/decoder.js`);
      const decoder = createDecoder({ rateHz: 48_000, settings: { freqHz: 14_074_000 }, decode: () => [] });
      decoder.reset();
      expect(decoder.snapshot().table.columns.map(c => [c.key, c.ch])).toEqual([['time', 8], ['score', 4], ['dt', 4], ['audioHz', 7], ['message', undefined]]);
    }
  });

  it('are offered first on their usual dial frequencies, every band WSJT-X lists', () => {
    expect(decoderById('ft8').hintHz).toEqual([1_840_000, 3_573_000, 5_357_000, 7_074_000, 10_136_000, 14_074_000, 18_100_000, 21_074_000, 24_915_000, 28_074_000, 50_313_000, 144_174_000]);
    expect(decoderById('ft4').hintHz).toEqual([3_575_000, 7_047_500, 10_140_000, 14_080_000, 18_104_000, 21_140_000, 24_919_000, 28_180_000, 50_318_000, 144_170_000]);
  });
});
