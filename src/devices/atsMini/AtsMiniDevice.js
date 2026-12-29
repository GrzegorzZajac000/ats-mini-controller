// Shared wire-format knowledge across ATS Mini firmwares that descend from
// the official base: the `#XX,BAND,FREQ,MODE` memory-slot format, and the
// memory/status/theme line-classification order. A firmware that does not
// share this shape (e.g. Berndt) does not extend this class: that firmware
// is a sibling of Device rather than a child of this family.
import { Device } from '../Device.js';
import regex from '../../const/regex.js';
import { formatMemoryWrite } from '../../functions/memoryNames.js';

// Slot count and wire-format label for the shared `#XX,BAND,FREQ,MODE`
// memory protocol this family speaks (see parseMemoryLine/buildMemoryWrite
// below). Every official-derived variant that has not diverged from this
// format reports this count as its `capabilities.memory.slots`; a firmware
// with a different count (Berndt's 64) or no confirmed format at all
// declares its own shape instead of importing this one.
export const ATS_MINI_MEMORY_SLOTS = 99;
export const ATS_MINI_MEMORY_FORMAT = 'ats-slots';

export class AtsMiniDevice extends Device {
  /**
   * `#XX,BAND,FREQ,MODE` memory slot line, shared by every ATS Mini
   * firmware in this family, plus the `,NAME` official 2.42+ appends to a
   * named slot ('' when there is none; older firmware never sends one).
   * @param {string} line
   * @returns {{index: number|null, band: string|null, frequency: number|null, mode: string|null, name: string}|null}
   */
  parseMemoryLine(line) {
    const match = line.match(regex.memorySlot);
    if (!match) return null;
    return {
      index: match[1] ? parseInt(match[1], 10) : null,
      band: match[2] || null,
      frequency: match[3] ? parseInt(match[3], 10) : null,
      mode: match[4] || null,
      name: match[5] ?? '',
    };
  }

  /**
   * `#XX,BAND,FREQ,MODE\r` — the per-slot wire format every ATS Mini
   * firmware in this family accepts; `{ names: true }` (official 2.42+,
   * capabilities.memory.names) adds the slot's name. See memoryNames.js.
   * @param {{slotNumber?: number, index?: number, band: string, frequency: number, mode: string, name?: string}} slot
   * @param {{names?: boolean}} [options]
   * @returns {string}
   */
  buildMemoryWrite(slot, options) {
    return formatMemoryWrite(slot, options);
  }

  /**
   * Memory slot, then status frame, then theme dump, in that order — a
   * later check must never run for a line an earlier one also matches.
   * Calls `this.parseStatusLine` polymorphically so each variant's own
   * status shape drives classification without redeclaring this method.
   * @param {string} line
   * @returns {{kind: 'memory'|'status'|'theme', payload: string}|null}
   */
  classifyLine(line) {
    if (regex.memorySlot.test(line)) return { kind: 'memory', payload: line };
    if (this.parseStatusLine(line)) return { kind: 'status', payload: line };
    if (line.includes('Color theme') || /x[0-9a-fA-F]{4}/.test(line)) {
      return { kind: 'theme', payload: line };
    }
    return null;
  }
}
