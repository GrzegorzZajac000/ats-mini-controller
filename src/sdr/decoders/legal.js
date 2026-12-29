// App code (not a port).
// Every decoder is treated the same.
// There is ONE class, L0: its output is shown, logged, recorded and
// exported like any other, and the first decoder start waits for the one
// neutral responsibility notice (the user decides what is lawful where
// they are). The former L1 class (live only, no export) is gone; L2 (and
// anything else) is never registered (registry.js#validateDecoderEntry).
// `legalClass` stays on entries and outputs so their shapes do not move.

const rules = (persist, exportable, notice) => Object.freeze({ persist, export: exportable, bridge: false, notice });

/**
 * What a decoder may do with what it decodes: store it, export it, and
 * its first start waits for the notice. Bridging decoder output is
 * not built, so `bridge` stays false.
 */
export const LEGAL_RULES = Object.freeze({
  L0: rules(true, true, true),
});

/**
 * The notice's text version: a new text asks again (decoders.noticeAck
 * below it). 2 = the one responsibility notice; an acknowledgement of
 * the old L1 notice (1) asks again.
 */
export const NOTICE_VERSION = 2;

/** The rules of an entry's or an output's class; null for anything else (L2 included). */
export function legalRules(entryOrOutput) {
  const cls = entryOrOutput?.legalClass;
  return Object.hasOwn(LEGAL_RULES, cls ?? '') ? LEGAL_RULES[cls] : null;
}

/** May this entry's (or this output's) data leave as a file? Every registered class. */
export function canExport(entryOrOutput) {
  return legalRules(entryOrOutput)?.export === true;
}

/** May it be stored (storage, IndexedDB, a file)? Every registered class. */
export function canPersist(entryOrOutput) {
  return legalRules(entryOrOutput)?.persist === true;
}

/**
 * Must the user see the notice before this entry starts? True until the
 * stored acknowledgement reaches NOTICE_VERSION (once for all decoders),
 * and always for anything whose class is unknown (never started).
 */
export function needsNotice(entry, ackVersion) {
  const r = legalRules(entry);
  if (!r) return true;
  if (!r.notice) return false;
  return !(Number.isInteger(ackVersion) && ackVersion >= NOTICE_VERSION);
}
