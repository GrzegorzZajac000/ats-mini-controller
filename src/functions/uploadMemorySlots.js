import eventBus from '@/class/EventBus';
import { t } from '@/i18n/t';
import { formatMemoryWrite } from '@/functions/memoryNames';

const ACK_TIMEOUT_MS = 1500;
const POST_COMMAND_DELAY_MS = 50;

/**
 * Wait for the firmware to echo back a memory slot command.
 * The firmware echoes each `#XX,BAND,FREQ,MODE` command character-by-character,
 * which the read loop parses and emits as a 'memorySlot' event.
 *
 * @param {number} slotNumber - Expected slot index
 * @param {number} timeout - Max wait time in ms
 * @returns {Promise<{ok: boolean, data: Object|null}>}
 */
const waitForSlotAck = (slotNumber, timeout = ACK_TIMEOUT_MS) => {
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      eventBus.off('memorySlot', handler);
      resolve({ ok: false, data: null });
    }, timeout);

    const handler = (data) => {
      if (data.index === slotNumber) {
        clearTimeout(timer);
        eventBus.off('memorySlot', handler);
        resolve({ ok: true, data });
      }
    };

    eventBus.on('memorySlot', handler);
  });
};

/**
 * Uploads memory slots to ATS Mini device.
 *
 * Sends each slot command and waits briefly for the firmware's echo ACK.
 * If the ACK arrives, moves on immediately. If not, continues after timeout
 * (the command was already sent and likely processed). Never retries to avoid
 * sending duplicate commands to the device.
 *
 * @param {Array} memorySlots - Array of memory slot objects with slotNumber property
 * @param {Object} serial - Serial port object with writer property
 * @param {Function} onProgress - Progress callback(current, total)
 * @param {{names?: boolean}} [options] - `names`: the firmware stores slot
 *   names (official 2.42+, capabilities.memory.names). Every command then
 *   states the slot's name, empty for none, so the radio ends up exactly as
 *   the list; a clear takes the stored name with it.
 * @returns {Promise<{success: boolean, uploadedCount: number, errorCount: number, clearedCount: number, errorMessages: string[]}>}
 */
const uploadMemorySlots = async (memorySlots, serial, onProgress, { names = false } = {}) => {
  if (!serial || !serial.writer) {
    eventBus.emit('addLog', { message: t('memorySlots.upload.notConnected') });
    return { success: false, uploadedCount: 0, errorCount: 1, errorMessages: [t('memorySlots.upload.notConnectedReason')] };
  }

  const encoder = new TextEncoder();
  let uploadedCount = 0;
  let errorCount = 0;
  let clearedCount = 0;
  let ackedCount = 0;
  const errorMessages = [];

  const validSlots = memorySlots.filter(slot =>
    slot &&
    slot.frequency &&
    slot.frequency > 0 &&
    slot.band &&
    slot.mode
  );

  const slotNumbers = memorySlots.map(slot => slot?.slotNumber || 0).filter(n => n > 0);
  const maxSlotNumber = slotNumbers.length > 0 ? Math.max(...slotNumbers) : 0;

  if (validSlots.length === 0 && maxSlotNumber === 0) {
    const nothingToUpload = t('memorySlots.upload.nothingToUpload');
    eventBus.emit('addLog', { message: nothingToUpload });
    return { success: false, uploadedCount: 0, errorCount: 0, errorMessages: [nothingToUpload] };
  }

  const existingSlotNumbers = new Set(validSlots.map(slot => slot.slotNumber).filter(n => n > 0));

  try {
    const slotsToClear = maxSlotNumber - existingSlotNumbers.size;
    const hasUpdates = validSlots.length > 0;
    const hasClears = slotsToClear > 0;
    let startingMessage;
    if (hasUpdates && hasClears) {
      startingMessage = t('memorySlots.upload.startingBoth', { updateCount: validSlots.length, clearCount: slotsToClear });
    } else if (hasUpdates) {
      startingMessage = t('memorySlots.upload.startingUpdateOnly', { updateCount: validSlots.length });
    } else {
      startingMessage = t('memorySlots.upload.startingClearOnly', { clearCount: slotsToClear });
    }
    eventBus.emit('addLog', { message: startingMessage });

    for (let slotNum = 1; slotNum <= maxSlotNumber; slotNum++) {
      const slotIndex = slotNum.toString().padStart(2, '0');

      let command;

      // Terminate with a bare `\r`. The firmware dispatches on `\r`; the extra
      // `\n` used to fall through as its own (unknown) command — harmless, but
      // it pointlessly pokes the dispatcher after every slot.
      const slot = existingSlotNumbers.has(slotNum) ? validSlots.find(s => s.slotNumber === slotNum) : null;
      if (slot && slot.frequency > 0) {
        command = formatMemoryWrite(slot, { names });
      } else {
        command = formatMemoryWrite({ slotNumber: slotNum }, { names });
        clearedCount++;
      }

      if (!command) {
        continue;
      }

      try {
        const data = encoder.encode(command);

        // Set up ACK listener BEFORE writing to avoid race condition
        const ackPromise = waitForSlotAck(slotNum);

        await serial.writer.write(data);

        // Wait for firmware echo ACK — if it arrives we move on immediately,
        // if not we continue after timeout (command was already sent)
        const { ok } = await ackPromise;

        if (ok) {
          ackedCount++;
        }
      } catch (error) {
        errorCount++;
        const errorMsg = t('memorySlots.upload.slotError', { slotIndex, message: error.message });
        errorMessages.push(errorMsg);
        eventBus.emit('addLog', { message: t('memorySlots.upload.errorUploading', { slotIndex, message: error.message }) });
      }

      uploadedCount++;

      if (onProgress) {
        onProgress(uploadedCount, maxSlotNumber);
      }

      if (uploadedCount % 10 === 0) {
        eventBus.emit('addLog', { message: t('memorySlots.upload.progress', { current: uploadedCount, total: maxSlotNumber }) });
      }

      // Small delay between commands for stability
      await new Promise(resolve => setTimeout(resolve, POST_COMMAND_DELAY_MS));
    }

    const successMessage = t('memorySlots.upload.complete', {
      updatedCount: validSlots.length,
      clearedCount,
      ackedCount,
      errorCount,
    });

    eventBus.emit('addLog', { message: successMessage });

    return { success: errorCount === 0, uploadedCount: validSlots.length, errorCount, clearedCount, errorMessages };
  } catch (error) {
    const fatalError = t('memorySlots.upload.fatalError', { message: error.message });
    eventBus.emit('addLog', { message: fatalError });
    errorMessages.push(fatalError);
    return { success: false, uploadedCount, errorCount: errorCount + 1, clearedCount, errorMessages };
  }
};

export default uploadMemorySlots;
