import { afterEach, describe, expect, it, vi } from 'vitest';
import loadMemorySlots from '@/functions/loadMemorySlots';
import saveMemorySlots from '@/functions/saveMemorySlots';

// The memory backup file (ats-memories-*.json) and slot names (2.42+).

async function savedFile(slots, slotCount = 3) {
  let blob = null;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(b => { blob = b; return 'blob:x'; });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  saveMemorySlots(slots, slotCount);
  return JSON.parse(await blob.text());
}

function loaded(entries, options) {
  return new Promise(resolve => {
    const file = new File([JSON.stringify(entries)], 'm.json', { type: 'application/json' });
    loadMemorySlots(file, resolve, false, 3, options);
  });
}

afterEach(() => vi.restoreAllMocks());

describe('memory backup file', () => {
  it('a named slot keeps its name in the file; the rest keep the old shape', async () => {
    const data = await savedFile([
      { slotNumber: 1, band: 'VHF', frequency: 145500000, mode: 'FM', name: 'Repeater' },
      { slotNumber: 2, band: '31M', frequency: 9580000, mode: 'AM', name: '' },
    ]);
    expect(data[0]).toEqual({ slotNumber: 1, band: 'VHF', freq: 145500000, mode: 'FM', name: 'Repeater' });
    expect(data[1]).toEqual({ slotNumber: 2, band: '31M', freq: 9580000, mode: 'AM' });
    expect(data[2]).toEqual({ slotNumber: 3, band: '', freq: 0, mode: '' });
  });

  it('on 2.42 names load, made to fit the firmware when a file carries a bad one', async () => {
    const slots = await loaded([
      { slotNumber: 1, band: 'VHF', freq: 145500000, mode: 'FM', name: 'Repeater' },
      { slotNumber: 2, band: '31M', freq: 9580000, mode: 'AM', name: 'Radio Österreich' },
      { slotNumber: 3, band: '31M', freq: 9650000, mode: 'AM' },
    ], { names: true });
    expect(slots.map(s => s.name)).toEqual(['Repeater', 'Radio Ost', '']);
  });

  it('before 2.42 names in a file are left out', async () => {
    const slots = await loaded([{ slotNumber: 1, band: 'VHF', freq: 145500000, mode: 'FM', name: 'Repeater' }], { names: false });
    expect(slots[0]).toMatchObject({ frequency: 145500000, name: '' });
  });
});
