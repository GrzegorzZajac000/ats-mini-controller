/**
 * Saves memory slots to a JSON file
 * @param {Array} memorySlots - Array of memory slot objects
 * @param {number} slotCount - The active device's memory-slot count (e.g.
 *   official/Monster's 99) — the saved file always has exactly this many
 *   entries, matching what the device can hold. Not a fallback default:
 *   callers must supply the real device count rather than restate one here.
 *   Required and validated — omitting it throws rather than silently
 *   degrading. `Array(undefined)` is not treated as a length by JS; it
 *   produces a one-element array, so an omitted count used to write a
 *   plausible-looking one-slot backup file instead of failing.
 * @throws {Error} If slotCount is not a positive integer.
 * @returns {void}
 */
const saveMemorySlots = (memorySlots, slotCount) => {
  if (!Number.isInteger(slotCount) || slotCount <= 0) {
    throw new Error(`saveMemorySlots: slotCount is required and must be a positive integer (received ${slotCount})`);
  }

  const slotsToSave = Array(slotCount).fill(null).map((_, index) => {
    const slotNumber = index + 1;
    // Match strictly by slotNumber — a positional fallback could save a slot
    // under the wrong number once the array stops being 1:1 (EiBi "Save" and
    // "add new" push entries to the end).
    const slot = memorySlots.find(s => s?.slotNumber === slotNumber);

    // `name` (firmware 2.42+) only when the slot has one, so a file without
    // names keeps the shape older app versions wrote and read.
    return slot ? {
      slotNumber,
      band: slot.band || '',
      freq: slot.frequency || 0,
      mode: slot.mode || '',
      ...(slot.name ? { name: slot.name } : {}),
    } : {
      slotNumber,
      band: '',
      freq: 0,
      mode: ''
    };
  });

  const blob = new Blob([JSON.stringify(slotsToSave, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `ats-memories-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
};

export default saveMemorySlots;
