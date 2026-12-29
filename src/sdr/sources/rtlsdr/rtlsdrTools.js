// App code, written for ATS Mini Controller (2026).
//
// The RTL stick's device tools behind IqSource#tool(id): the USB
// throughput sweep, the config EEPROM (read-only: there is no write path)
// and the tuner IF-filter measurement. Only the device's part lives here:
// what SdrService#runUsbTest, #readEepromDump, #hashEeprom and
// #runTunerFilterMeasurement ask the RTL2832U for, with the same arguments
// (tests/unit/sdrRtlSdrSource.test.js). The session rules around them (one
// sweep at a time, the exclusive measurement, pausing the stream, stopping
// a capture, the schedule clearance) are the service's and stay there;
// the service methods are thin façades over these.
//
// Two ways in. A running RtlSdrSource (the catalog's import() of load.js)
// hands these out through tool(id). SdrService also imports this file
// statically, for a radio that is not an IqSource: the bare RTL session
// shells about twenty test files assign to `service.radio`,
// driven by createRtlsdrTools(radio) with the radio passed in; that path
// goes when the tests move to the fake source, and a
// running app never takes it. Either way this file talks to the device only
// through the radio it is given (duck-typed): it imports nothing of the
// driver, only numbers and the clean-room filter rules, so the service's
// static import pulls no driver code into the SDR chunks
// (tests/unit/sdrDriverBoundary.test.js).

import { TUNER_BW_OPTIONS_HZ, USB_TEST_RATES_HZ, USB_TEST_SECONDS_PER_RATE } from '../../tuning.js';
import { measurementTargets } from '../../tuner/r8xx-filter.js';
import { RTLSDR_EEPROM_BYTES, RTLSDR_SAMPLE_RATES } from './rtlsdrCapabilities.js';

/**
 * The first 16 hex characters of SHA-256 over the EEPROM bytes: what tells
 * two sticks with one serial number apart (when their EEPROMs differ), and
 * part of a measured filter table's fingerprint. Null without Web Crypto.
 * @param {Uint8Array} bytes
 * @returns {Promise<string|null>}
 */
export async function eepromHashOf(bytes) {
  if (!bytes || typeof crypto?.subtle?.digest !== 'function') return null;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest.subarray(0, 8), b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The tools of one RTL source. `radio` is the RtlSdrSource (a Radio): its
 * device (getDevice(), the RTL2832U, or null when closed) is read at each
 * call, so a tool object outlives a reconnect of the same source.
 */
export function createRtlsdrTools(radio) {
  const device = () => radio.getDevice?.() ?? null;
  return Object.freeze({
    usbTest: Object.freeze({
      ratesHz: USB_TEST_RATES_HZ,
      secondsPerRate: USB_TEST_SECONDS_PER_RATE,
      /**
       * The sweep, each rate for secondsPerRate (the device restores its
       * own rate after it). Null with no device. The caller pauses the
       * stream first: the sweep owns the bulk endpoint.
       */
      async run({ onRate, cancelled } = {}) {
        const d = device();
        if (!d) return null;
        return d.testAllSampleRates({ onRate, cancelled });
      },
      /** Flush the FIFO after the sweep, before the stream resumes. */
      async flush() {
        await device()?.resetBuffer();
      },
    }),
    eeprom: Object.freeze({
      bytes: RTLSDR_EEPROM_BYTES,
      /** The 256 config bytes; throws with no device. */
      async read() {
        const d = device();
        if (!d) throw new Error('no-radio');
        return d.readEeprom();
      },
      /** eepromHashOf the bytes, or null when they cannot be read. */
      async hash() {
        try {
          const bytes = await device()?.readEeprom();
          return bytes ? await eepromHashOf(bytes) : null;
        } catch {
          return null;
        }
      },
    }),
    tunerFilter: Object.freeze({
      /**
       * Why the stick cannot measure now, as the service's refusal codes:
       * 'unsupported-tuner' (no device, basic mode, a tuner without filter
       * codes), 'direct-sampling' (the tuner is bypassed), 'bias-t' (the
       * measurement needs the antenna input quiet); null when it can.
       */
      blockedBy() {
        const d = device();
        if (!d || radio.basicMode || typeof d.getTuner?.()?.programFilterCodes !== 'function') return 'unsupported-tuner';
        if (d.isDirectSamplingActive?.()) return 'direct-sampling';
        if (radio.isBiasTeeEnabled?.()) return 'bias-t';
        return null;
      },
      /**
       * The device's measurement over every width the Source panel offers
       * at every rate the stick offers (the device loads its orchestrator
       * itself, on the first run). The caller has parked the stream. Null
       * with no device, as usbTest.run.
       */
      async measure({ onProgress = null, cancelled, eepromHash = null } = {}) {
        const d = device();
        if (!d) return null;
        return d.measureTunerFilter({
          onProgress,
          cancelled,
          targetsHz: measurementTargets(TUNER_BW_OPTIONS_HZ, RTLSDR_SAMPLE_RATES),
          maxRate: Math.max(...RTLSDR_SAMPLE_RATES),
          eepromHash,
        });
      },
    }),
  });
}
