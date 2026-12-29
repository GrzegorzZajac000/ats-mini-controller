// How connecting an RTL-SDR goes, as connectionTracker.js does for the ATS
// Mini. Fed by 'sdrStatus', which SdrService already emits on a status
// change (never per sample or per tune), and, only while an attempt waits
// for its stick, by the first 'sdrVfos' (connectOnce's first event after a
// device was chosen); this file imports nothing of the SDR engine. Sends the
// family, the receiver's tuner and chip, vid_pid, the outcome, a coarse
// duration and, on failure, the error CODE the connect card uses, with the
// browser's error class under it when there is one (`winusb-NetworkError`).
// Never the serial number, the product string, `detail`, a file name or a
// frequency: the facts come through sdrDevice(), which picks fields.
//
// The start is sent together with the outcome. A picker the person closed
// (the browser's NotFoundError) is `cancelled`, as on the ATS side; a picker
// that failed (a SecurityError: the click's activation ran out while the
// driver loaded) is an error `picker-<class>`. A connect that ends idle with
// no picker behind it (Disconnect or the switch to ATS while it opened) sends
// nothing. An IQ file is not a receiver: no device_connect event (its use is
// feature_use sdr_iq_file).
import eventBus from '@/class/EventBus';
import { reportClientError } from '@/reporting/clientErrors';
import { isUnstartedFailure, sdrDevice, sdrErrorCode, sdrTransferSource } from '@/reporting/sdrFacts';
import { durationBucket } from './errorClass';
import { trackSdrFeature } from './sdrFeatures';
import { track } from './track';

let attempt = null; // { startedAt, picked }
// The last error object handled: the service re-publishes the same one.
let lastError = null;
let stopPicked = null;

// A browser error class, as sourceErrors.js causeClass gives it (or 'other').
const CLASS = /^[A-Za-z]{1,30}$/;
const classOf = value => (typeof value === 'string' && CLASS.test(value) ? value : null);

/**
 * The step of an RTL-SDR connect still in progress, or null: what a tab
 * closed during 'starting' reports as flow_abandon { flow: 'connect', step }
 * (frictionTracker.js). 'sdr_picker' until a device was chosen (the browser
 * picker open, or the driver's code still loading before it), 'sdr_opening'
 * after (the stick opening and starting: an abandon here is a stick that
 * never answered).
 */
export function activeSdrConnectStep() {
  if (!attempt) return null;
  return attempt.picked ? 'sdr_opening' : 'sdr_picker';
}

// connectOnce emits 'sdrVfos' right after the device is resolved, before
// anything opens it (pinned, picker → sdrVfos, in sdrConnectCallLog.test.js's
// 'picker' and 'disconnectDuringPicker' cases). Heard only while an attempt
// waits for it: 'sdrVfos' also fires on every VFO change.
function listenForPick() {
  stopPicked?.();
  const onVfos = safe(() => {
    if (attempt) attempt.picked = true;
    stopPicked?.();
  });
  eventBus.on('sdrVfos', onVfos);
  stopPicked = () => {
    eventBus.off('sdrVfos', onVfos);
    stopPicked = null;
  };
}

function endAttempt() {
  attempt = null;
  stopPicked?.();
}

function sendPickerOutcome({ startedAt }, picker) {
  const base = { family: 'rtlsdr', transport: 'usb' };
  const duration = durationBucket(Date.now() - startedAt);
  track('device_connect_start', base);
  if (picker === 'NotFoundError') {
    track('device_connect_result', { ...base, result: 'cancelled', duration_bucket: duration });
    return;
  }
  const code = `picker-${classOf(picker) ?? 'other'}`;
  track('device_connect_result', { ...base, result: 'error', error_code: code, duration_bucket: duration });
  reportClientError({ name: code }, { kind: 'connection', device: base });
}

function onStatus({ status, error, facts } = {}) {
  if (status === 'starting') {
    // Only a stick is a connect attempt: opening an IQ file passes through
    // 'starting' too, and closing the tab during it abandons nothing.
    endAttempt();
    if (facts?.kind === 'usb') {
      attempt = { startedAt: Date.now(), picked: false };
      listenForPick();
    }
    lastError = null;
    return;
  }
  if (status !== 'running' && status !== 'error' && status !== 'idle') return;
  // connectOnce sets 'no-usb' with no 'starting' before it: still an attempt,
  // but only a new error of an attempt's own facts, never a page visit.
  const unstarted = !attempt && status === 'error' && error !== lastError && isUnstartedFailure(error, facts);
  if (!attempt && !unstarted) return;
  const ended = attempt ?? { startedAt: Date.now(), picked: false };
  endAttempt();
  if (status === 'error') lastError = error;
  if (status === 'idle') {
    // The picker's own outcome, when the browser said one (facts.picker,
    // from SdrService.setStatus). After a device was chosen, an idle is a
    // connect called off (Disconnect, the switch to ATS): nothing to send.
    if (!ended.picked && facts?.kind === 'usb' && typeof facts.picker === 'string') sendPickerOutcome(ended, facts.picker);
    return;
  }
  // A file is not a receiver.
  if (sdrDevice(facts).kind !== 'usb') return;

  const { vid_pid: vidPid, tuner, chip } = sdrDevice(facts);
  const base = { family: 'rtlsdr', transport: 'usb', ...(tuner ? { tuner } : {}), ...(chip ? { chip } : {}) };
  track('device_connect_start', base);
  const withDevice = { ...base, ...(vidPid ? { vid_pid: vidPid } : {}) };
  if (status === 'running') {
    track('device_connect_result', { ...withDevice, result: 'ok', duration_bucket: durationBucket(Date.now() - ended.startedAt) });
    return;
  }
  // The card's code, then the browser's error class under it when the error
  // has one: one `winusb` is a driver, a program holding the stick or a
  // stale handle, and only the class tells them apart. Fixed words only.
  // With no class, a generic `transfer` says the source code it hides
  // (`transfer-tuner`, `transfer-unknown`), from a fixed list only.
  const card = sdrErrorCode(error?.code);
  const cause = classOf(error?.cause) ?? (card === 'transfer' ? sdrTransferSource(error?.sourceCode) : null);
  const code = cause ? `${card}-${cause}` : card;
  track('device_connect_result', { ...withDevice, result: 'error', error_code: code, duration_bucket: durationBucket(Date.now() - ended.startedAt) });
  // The code as the error's class: no message, no stack, no firmware.
  reportClientError({ name: code }, { kind: 'connection', device: withDevice });
}

// A tracker must never break the service: EventBus.emit has no try/catch.
const safe = fn => (...args) => { try { fn(...args); } catch { /* analytics only */ } };

/** Starts listening; returns the function that stops. */
export function startSdrTracker() {
  endAttempt();
  const handler = safe(onStatus);
  // The engine says which feature the person used (a word, or a decoder's
  // registry id), once per use: trackSdrFeature validates and dedupes.
  const feature = safe(trackSdrFeature);
  eventBus.on('sdrStatus', handler);
  eventBus.on('sdrFeature', feature);
  return () => {
    eventBus.off('sdrStatus', handler);
    eventBus.off('sdrFeature', feature);
    endAttempt();
  };
}
