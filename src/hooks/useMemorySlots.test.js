import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { FIRMWARE_TYPES } from '@/const/firmware';
import { getDevice, DEVICE_IDS } from '@/devices/registry';
import useMemorySlots from '@/hooks/useMemorySlots';

// Slot names (official 2.42+) through the memory hook. The port is a double:
// `$` answers with whatever `radioSlots` holds, as memorySlot events. The
// uploader's own wire format is pinned in scripts/test-devices.mjs; here it
// is a spy, so what the hook hands it is what gets checked.
const radio = vi.hoisted(() => ({ slots: [] }));
vi.mock('@/services/SerialService', async () => {
  const { default: bus } = await import('@/class/EventBus');
  return {
    default: {
      writer: {},
      writeRaw: async () => {},
      sendCommand: async command => {
        if (command === 'showMemorySlots') for (const slot of radio.slots) bus.emit('memorySlot', slot);
        return true;
      },
    },
  };
});
const uploadMemorySlots = vi.hoisted(() => vi.fn());
vi.mock('@/functions/uploadMemorySlots', () => ({ default: uploadMemorySlots }));

const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
const STATUS = { version: 242, frequencyHz: 9580000, bandName: '31M', mode: 'AM' };

function mount(version) {
  return renderHook(() => useMemorySlots(true, { ...STATUS, version }, FIRMWARE_TYPES.V234_PLUS, official, official.resolveCapabilities(version)));
}

const emitSlot = slot => act(() => eventBus.emit('memorySlot', slot));
const slot = (result, n) => result.current.memorySlots.find(s => s?.slotNumber === n);

beforeEach(() => {
  radio.slots = [];
  uploadMemorySlots.mockReset();
  uploadMemorySlots.mockResolvedValue({ success: true, uploadedCount: 1, errorCount: 0, clearedCount: 0, errorMessages: [] });
});

describe('useMemorySlots: slot names', () => {
  it('keeps the name the radio reports', () => {
    const { result } = mount(242);
    emitSlot({ index: 5, band: '31M', frequency: 9580000, mode: 'AM', name: 'BBC' });
    expect(slot(result, 5)).toMatchObject({ band: '31M', frequency: 9580000, mode: 'AM', name: 'BBC' });
  });

  it('on 2.42 the editor saves a name, and refuses one the firmware would', () => {
    const { result } = mount(242);
    emitSlot({ index: 5, band: '31M', frequency: 9580000, mode: 'AM', name: 'BBC' });
    act(() => result.current.handleEditSlot(4));
    const form = { frequency: '9580', unit: 'kHz', band: '31M', mode: 'AM' };
    let saved;
    act(() => { saved = result.current.validateAndSave({ ...form, name: 'TooLongName' }); });
    expect(saved).toBe(false);
    expect(result.current.nameError).toMatch(/9/);
    act(() => { saved = result.current.validateAndSave({ ...form, name: 'Zürich' }); });
    expect(saved).toBe(false);
    expect(result.current.nameError).toMatch(/without accents/);
    act(() => { saved = result.current.validateAndSave({ ...form, name: 'World,Svc' }); });
    expect(saved).toBe(true);
    expect(result.current.nameError).toBe('');
    expect(slot(result, 5)).toMatchObject({ name: 'World,Svc', modified: true });
  });

  it('before 2.42 a name never enters the list', () => {
    const { result } = mount(241);
    emitSlot({ index: 5, band: '31M', frequency: 9580000, mode: 'AM', name: '' });
    act(() => result.current.handleEditSlot(4));
    act(() => { result.current.validateAndSave({ frequency: '9580', unit: 'kHz', band: '31M', mode: 'AM', name: 'BBC' }); });
    expect(slot(result, 5).name).toBe('');
  });

  it('a station saved from EiBi takes its name on 2.42, made to fit', () => {
    const { result } = mount(242);
    act(() => { result.current.saveStationToSlot({ freqHz: 9580000, mode: 'AM', station: 'Radio Österreich International' }); });
    expect(slot(result, 1)).toMatchObject({ frequency: 9580000, name: 'Radio Ost' });
  });

  it('before 2.42 a saved station has no name', () => {
    const { result } = mount(241);
    act(() => { result.current.saveStationToSlot({ freqHz: 9580000, mode: 'AM', station: 'BBC' }); });
    expect(slot(result, 1).name).toBe('');
  });

  it('deleting a slot takes its name with it', () => {
    const { result } = mount(242);
    emitSlot({ index: 5, band: '31M', frequency: 9580000, mode: 'AM', name: 'BBC' });
    act(() => result.current.setDeleteSlotIndex(4));
    act(() => result.current.handleDeleteSlot());
    expect(slot(result, 5)).toMatchObject({ frequency: 0, name: '' });
  });

  it('upload: names go to the radio from 2.42 only, and the read-back checks them', async () => {
    vi.useFakeTimers();
    try {
      for (const [version, names] of [[241, false], [242, true]]) {
        uploadMemorySlots.mockClear();
        const { result, unmount } = mount(version);
        emitSlot({ index: 5, band: '31M', frequency: 9580000, mode: 'AM', name: names ? 'BBC' : '' });
        // The radio kept the frequency but not the name.
        radio.slots = [{ index: 5, band: '31M', frequency: 9580000, mode: 'AM', name: '' }];
        await act(async () => {
          const done = result.current.handleUpload();
          await vi.advanceTimersByTimeAsync(3500);
          await done;
        });
        expect(uploadMemorySlots.mock.calls[0][3]).toEqual({ names });
        expect(result.current.uploadResult.success, `${version}`).toBe(!names);
        unmount();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('a Monster recall counts as a tune starting', async () => {
    const monster = getDevice(DEVICE_IDS.ATS_MINI_MONSTER);
    const started = [];
    eventBus.on('radio:tuneStarted', payload => started.push(payload));
    const { result } = renderHook(() => useMemorySlots(true, STATUS, FIRMWARE_TYPES.V234_PLUS, monster, monster.resolveCapabilities(233)));
    await act(() => result.current.recallSlot({ slotNumber: 4, frequency: 9580000 }));
    expect(started).toEqual([{ freqHz: 9580000 }]);
  });
});

// The provider that owns this hook is remounted by a language switch (the
// [locale] layout) while the connection stays open: nothing reads the memory
// again off the controller page, so the slots must survive it.
describe('useMemorySlots: a remount with the radio still connected', () => {
  it('keeps the slots the radio reported; a closed connection starts empty', async () => {
    const { default: serialService } = await import('@/services/SerialService');
    serialService.connected = true;
    try {
      const first = mount(242);
      emitSlot({ index: 5, band: '31M', frequency: 9580000, mode: 'AM', name: 'BBC' });
      first.unmount(); // language switch: the old provider goes away
      const second = mount(242); // ...and the new one mounts over the same open port
      expect(slot(second.result, 5)).toMatchObject({ frequency: 9580000, name: 'BBC' });
      second.unmount();
      serialService.connected = false;
      const third = mount(242);
      expect(third.result.current.memorySlots).toEqual([]);
      third.unmount();
    } finally {
      delete serialService.connected;
    }
  });
});

describe('useMemorySlots: what the remote bridge must not overwrite', () => {
  it('a port that closes while the provider unmounts leaves nothing behind for the next one', async () => {
    const { default: serialService } = await import('@/services/SerialService');
    serialService.connected = true;
    try {
      const first = mount(242);
      emitSlot({ index: 5, band: '31M', frequency: 9580000, mode: 'AM', name: 'BBC' });
      serialService.connected = false; // the radio went away during the remount
      first.unmount();
      serialService.connected = true; // ...and another connect follows
      const second = mount(242);
      expect(second.result.current.memorySlots).toEqual([]);
      second.unmount();
    } finally {
      delete serialService.connected;
    }
  });

  it('slots loaded from a file are pending until uploaded, and the upload still confirms them', async () => {
    const { result } = mount(242);
    const file = new File([JSON.stringify([
      { slotNumber: 1, band: '31M', freq: 9580000, mode: 'AM', name: 'R Aus' },
      { slotNumber: 2, band: '', freq: 0, mode: '' },
    ])], 'slots.json', { type: 'application/json' });
    act(() => result.current.handleLoad(file));
    await vi.waitFor(() => expect(slot(result, 1)).toMatchObject({ frequency: 9580000, name: 'R Aus', modified: true }));
    expect(slot(result, 2).modified).toBeUndefined(); // an empty entry is not a pending slot
    vi.useFakeTimers();
    try {
      radio.slots = [{ index: 1, band: '31M', frequency: 9580000, mode: 'AM', name: 'R Aus' }]; // what the upload wrote
      await act(async () => {
        const done = result.current.handleUpload();
        await vi.advanceTimersByTimeAsync(3500);
        await done;
      });
      expect(result.current.uploadResult).toMatchObject({ success: true, verifiedCount: 1, totalExpected: 1 });
      expect(slot(result, 1).modified).toBeUndefined(); // the read-back is the radio's own list
    } finally {
      vi.useRealTimers();
    }
  });
});
