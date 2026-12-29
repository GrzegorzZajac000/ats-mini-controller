import { SECTION_IDS } from '@/devices/sections';

// Every dashboard section a device may leave out, mapped to the sentence
// that explains the hole where the panel would have been. A section a
// device drops without an entry here is a panel that vanishes with no word
// about why — the gap TunePanel's own `unavailable` copy already closes for
// the frequency box. Rendered from the ACTIVE device's dashboard, so this
// covers any future device that drops a section too, not just Berndt's
// memory. Null-prototype for the reason Dashboard.js's LAYOUT_SLOT is: a
// section id of 'toString' must miss, not resolve through Object.prototype.
// Keys are ControlButtons message keys. Shared by the current UI's
// ControlButtons and the redesign's controls card.
export const OMITTED_SECTION_NOTES = Object.freeze({
  __proto__: null,
  [SECTION_IDS.MEMORY]: 'omittedSections.memory',
});

/**
 * The notes for the sections this device's dashboard leaves out. Only
 * `memory` today (on Berndt), but the walk is over the whole section
 * vocabulary, so any section a device drops is explained rather than
 * silently absent.
 */
export function omittedSectionNotesFor(profile) {
  const omittedSectionNotes = Object.values(SECTION_IDS)
    .filter(id => !profile.dashboard.some(section => section.id === id))
    .map(id => OMITTED_SECTION_NOTES[id])
    .filter(Boolean);
  return omittedSectionNotes;
}
