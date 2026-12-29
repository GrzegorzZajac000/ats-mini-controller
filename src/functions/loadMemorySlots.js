import eventBus from '@/class/EventBus';
import { t } from '@/i18n/t';
import { toDeviceBandName } from '@/const/bands';
import { memoryNameError, toMemoryName } from '@/functions/memoryNames';

/**
 * Loads memory slots from a JSON file
 * @param {File} file - JSON file containing memory slots
 * @param {Function} setMemorySlots - State setter for memory slots
 * @param {boolean} append - Whether to append to existing slots or replace them
 * @param {number} slotCount - The active device's memory-slot count; imported
 *   slots are capped to this many, matching what the device can hold. Not a
 *   fallback default: callers must supply the real device count. Required
 *   and validated — omitting it throws rather than silently degrading.
 *   `slice(0, undefined)` is `slice(0)`, i.e. no cap at all, so an omitted
 *   count used to fail OPEN and accept an unbounded number of slots.
 * @param {{names?: boolean}} [options] - `names`: the firmware stores slot
 *   names (official 2.42+). Names in the file are then kept (one the firmware
 *   would refuse is made to fit, as an EiBi name is); otherwise left out.
 * @throws {Error} If slotCount is not a positive integer.
 * @returns {Promise<void>}
 */
const fileName = value => {
  if (typeof value !== 'string') return '';
  const name = value.trim();
  return memoryNameError(name) ? toMemoryName(name) : name;
};

const loadMemorySlots = async (file, setMemorySlots, append = false, slotCount, { names = false } = {}) => {
  if (!Number.isInteger(slotCount) || slotCount <= 0) {
    throw new Error(`loadMemorySlots: slotCount is required and must be a positive integer (received ${slotCount})`);
  }

  if (!file) {
    return;
  }

  const reader = new FileReader();

  reader.onload = e => {
    try {
      const data = JSON.parse(e.target.result);

      if (!Array.isArray(data)) {
        eventBus.emit('addLog', { message: t('memorySlots.load.invalidFormat') });
        return;
      }

      const validatedSlots = data.slice(0, slotCount).map((slot, index) => {
        const loaded = {
          slotNumber: slot.slotNumber || (index + 1),
          // Files exported before the key/name split can carry '15M_SW', which
          // the firmware rejects with "No such band" on upload.
          band: toDeviceBandName(slot.band || ''),
          frequency: Number(slot.freq) || 0,
          mode: slot.mode || '',
          name: names ? fileName(slot.name) : '',
        };
        // Not on the radio until Upload: pending, like an edit. A memory read
        // (the remote bridge's `$` when guests get control) leaves pending
        // slots alone instead of replacing them with the radio's own.
        return loaded.frequency > 0 && loaded.band && loaded.mode ? { ...loaded, modified: true } : loaded;
      });

      if (append) {
        setMemorySlots(prevSlots => {
          const combined = [...prevSlots];

          validatedSlots.forEach((slot, index) => {
            if (slot.frequency > 0 && slot.band && slot.mode) {
              combined[index] = slot;
            }
          });

          return combined.slice(0, slotCount);
        });
        eventBus.emit('addLog', { message: t('memorySlots.load.appended', { count: validatedSlots.filter(s => s.frequency > 0).length }) });
      } else {
        setMemorySlots(validatedSlots);
        eventBus.emit('addLog', { message: t('memorySlots.load.loaded', { count: validatedSlots.filter(s => s.frequency > 0).length }) });
      }
    } catch (error) {
      eventBus.emit('addLog', { message: t('memorySlots.load.fileError', { message: error.message }) });
    }
  };

  reader.onerror = () => {
    eventBus.emit('addLog', { message: t('memorySlots.load.readError') });
  };

  reader.readAsText(file);
};

export default loadMemorySlots;
