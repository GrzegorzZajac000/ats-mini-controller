import { describe, expect, it } from 'vitest';
import eventBus from '@/class/EventBus';
import { getDevice, DEVICE_IDS } from '@/devices/registry';
import uploadMemorySlots from '@/functions/uploadMemorySlots';

// A port that records each command and echoes it back the way the firmware
// does (character by character, then parsed by the real profile), so every
// slot is acknowledged at once instead of after the 1.5 s timeout.
function echoingPort() {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  const lines = [];
  const writer = {
    write: async bytes => {
      const line = new TextDecoder().decode(bytes);
      lines.push(line);
      const slot = profile.parseMemoryLine(line.replace(/\r$/, ''));
      if (slot) queueMicrotask(() => eventBus.emit('memorySlot', slot));
    },
  };
  return { writer, lines };
}

const SLOTS = [
  { slotNumber: 1, band: 'VHF', frequency: 145500000, mode: 'FM', name: 'Repeater' },
  { slotNumber: 3, band: '31M', frequency: 9580000, mode: 'AM', name: '' },
];

describe('uploadMemorySlots', () => {
  it('before 2.42: the four-field form, names never sent', async () => {
    const port = echoingPort();
    const result = await uploadMemorySlots(SLOTS, port, null, { names: false });
    expect(port.lines).toEqual(['#01,VHF,145500000,FM\r', '#02,VHF,0,FM\r', '#03,31M,9580000,AM\r']);
    expect(result).toMatchObject({ success: true, uploadedCount: 2, clearedCount: 1 });
  });

  it('from 2.42: every slot states its name, a clear takes the name with it', async () => {
    const port = echoingPort();
    const result = await uploadMemorySlots(SLOTS, port, null, { names: true });
    expect(port.lines).toEqual(['#01,VHF,145500000,FM,Repeater\r', '#02,VHF,0,FM,\r', '#03,31M,9580000,AM,\r']);
    expect(result).toMatchObject({ success: true, uploadedCount: 2, clearedCount: 1 });
  });

  it('without options it keeps the pre-2.42 form', async () => {
    const port = echoingPort();
    await uploadMemorySlots(SLOTS.slice(0, 1), port);
    expect(port.lines).toEqual(['#01,VHF,145500000,FM\r']);
  });
});
