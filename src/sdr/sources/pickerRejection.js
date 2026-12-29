// App code, written for ATS Mini Controller (2026).
//
// What the browser's USB picker rejected with, kept from the picker to the
// status that follows it. connectOnce (byte-locked with its call log,
// tests/unit/sdrConnectCallLog.test.js) turns every picker rejection into a
// silent cancel; the driver's requestDevice notes the rejection's class here
// and SdrService.setStatus hands it to the analytics on the IDLE status that
// cancel ends in, so a picker the person dismissed (NotFoundError) is told
// apart from one that failed (SecurityError: the click's activation ran out
// while the driver's code loaded). A fixed word only (causeClass), never a
// message.
//
// Imports only the error vocabulary (no imports of its own): the service,
// the drivers and the tests read it.

import { causeClass } from './sourceErrors.js';

let last = null;

/**
 * Notes a picker rejection. One that carries no browser error at all (a
 * test double) is not noted: nothing is known, so nothing is said.
 */
export function notePickerRejection(e) {
  last = causeClass(e);
}

/** The class noted since the last call, or null; clears it. */
export function takePickerRejection() {
  const noted = last;
  last = null;
  return noted;
}
