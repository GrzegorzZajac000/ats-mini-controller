import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDevice, DEVICE_IDS } from '@/devices/registry';
import useWebMcp from '@/hooks/useWebMcp';

vi.mock('@/services/SerialService', () => ({ default: { connected: true } }));

// The agent-facing tools, through a stand-in document.modelContext.
function mountTools(deps) {
  const tools = new Map();
  document.modelContext = { registerTool: async tool => { tools.set(tool.name, tool); } };
  renderHook(() => useWebMcp({ tuneToFreqHz: vi.fn(), eibiStations: [], profile: getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL), ...deps }));
  return tools;
}

afterEach(() => { delete document.modelContext; });

describe('WebMCP list_memory_slots', () => {
  it('names a slot the radio has a name for (2.42), and only those', async () => {
    const tools = mountTools({
      capabilities: getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).resolveCapabilities(242),
      memorySlots: [
        { slotNumber: 1, band: 'VHF', frequency: 145500000, mode: 'FM', name: 'Repeater' },
        { slotNumber: 7, band: '31M', frequency: 9580000, mode: 'AM', name: '' },
      ],
    });
    await waitFor(() => expect(tools.has('list_memory_slots')).toBe(true));
    const result = await tools.get('list_memory_slots').execute({});
    const slots = JSON.parse(result.content[0].text);
    expect(slots[0]).toMatchObject({ slotNumber: 1, name: 'Repeater' });
    expect(slots[1]).not.toHaveProperty('name');
  });
});

describe('WebMCP tune results', () => {
  const tuneWith = async outcome => {
    const tools = mountTools({ tuneToFreqHz: vi.fn().mockResolvedValue(outcome), capabilities: getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).resolveCapabilities(241) });
    await waitFor(() => expect(tools.has('tune_to_frequency')).toBe(true));
    const result = await tools.get('tune_to_frequency').execute({ frequency_khz: 9500, mode: 'AM' });
    return result.content[0].text;
  };

  it.each([
    ['band', /different band/],
    ['mode', /different mode/],
    ['capped', /not getting closer/],
  ])('a partial that stopped on %s says why, not "current step size"', async (stopReason, pattern) => {
    const text = await tuneWith({ ok: false, reason: 'partial', stopReason, finalFreqHz: 7_300_000, tunedMode: 'AM' });
    expect(text).toMatch(pattern);
    expect(text).not.toMatch(/current step size/);
  });

  it('an unverifiable tune (sent, but no frame to confirm it) says so, not "unknown error"', async () => {
    const text = await tuneWith({ ok: false, reason: 'unverifiable', stopReason: null, finalFreqHz: null, tunedMode: 'AM' });
    expect(text).toMatch(/^The tune command was sent, but the radio sent no status frames to confirm where it landed\./);
    expect(text).not.toMatch(/unknown error|Tune failed/);
  });

  it('an ordinary partial keeps the step-size wording', async () => {
    const text = await tuneWith({ ok: false, reason: 'partial', stopReason: null, finalFreqHz: 9_499_000, tunedMode: 'AM' });
    expect(text).toMatch(/current step size/);
  });
});

describe('WebMCP round a device with a dashboard of its own (RTL-SDR)', () => {
  it('registers no tool: the ATS tools would drive a port that is never open there', async () => {
    const rtlsdr = getDevice('rtlsdr');
    const tools = mountTools({ profile: rtlsdr, capabilities: rtlsdr.resolveCapabilities(null), memorySlots: [] });
    // The ATS profile registers within a tick; the same wait finds nothing here.
    const ats = mountTools({ capabilities: getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).resolveCapabilities(241), memorySlots: [] });
    await waitFor(() => expect(ats.size).toBeGreaterThan(0));
    expect(tools.size).toBe(0);
  });
});
