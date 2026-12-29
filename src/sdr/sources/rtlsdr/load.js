// App code, written for ATS Mini Controller (2026).
//
// What the driver catalog's load() closure imports for the RTL stick: the one way
// into the driver's heavy files (the session shell, the RTL2832U, the tuner
// drivers), and only through that import(), so none of them is in an SDR
// chunk before a stick is connected (tests/unit/sdrDriverBoundary.test.js).
//
// requestDevice() stays RTL2832U.requestDevice() while the catalog has one
// USB driver: the service's connect calls it today and ten test files mock
// that module.

import { RTL2832U } from '../../device/rtl2832u.js';
import { notePickerRejection } from '../pickerRejection.js';
import { RtlSdrSource } from './RtlSdrSource.js';

export { RtlSdrSource };

/**
 * A stopped source: Radio's options ({ sampleRate, frequency, gain,
 * fftSize }) plus { device, hfMode } (RtlSdrSource's constructor).
 */
export function createSource(options) {
  return new RtlSdrSource(options);
}

/**
 * The browser's picker for an RTL stick (RTL2832U's filters). A rejection
 * is noted (its browser error class, pickerRejection.js) before it goes on
 * to the connect, which treats every one as a cancel.
 */
export async function requestDevice() {
  try {
    return await RTL2832U.requestDevice();
  } catch (e) {
    notePickerRejection(e);
    throw e;
  }
}
