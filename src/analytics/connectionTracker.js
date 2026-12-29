// How connecting goes, per transport and receiver variant. Fed only by
// EventBus events the connection code already emits (plus connectStart,
// connectPicked and connectDone). Sends the transport, the outcome, the
// error class, a coarse duration, the family ('ats'), the firmware family id
// (or a fixed word saying why there is none) and, for USB only, the
// vendor/product key. Never a name, serial, address or message.
import eventBus from '@/class/EventBus';
import { classifyError, durationBucket } from './errorClass';
import { reportClientError } from '@/reporting/clientErrors';
import { track } from './track';

// How long an open port may stay unidentified before its result goes out
// anyway. A healthy radio of any family is identified by ~5.2 s (official
// 2.43+ with its log off); an unrecognised reply is settled by ~11 s. A
// closed connection, a new connect or a closed page sends the result at once.
export const IDENTIFY_DEADLINE_MS = 15000;
const PLAIN_ID = /^[a-z0-9_-]{1,20}$/i;
// error_code words for the computer's setup, not the app or the radio
// (src/services/portLock.js, BleTransport): GA4 counts them, no error report.
const ENVIRONMENT_CODES = new Set(['busy-tab', 'busy-installer', 'no-usb-id', 'bt-no-adapter', 'bt-disabled', 'bt-unsupported', 'bt-permission']);
const VID_PID = /^usb:\d{1,6}:\d{1,6}$/;

// What the detector said about a receiver it could not name, as the fixed
// word `firmware` carries instead of a family id. 'cat' and 'unidentified'
// end the wait; 'silent' and 'ask_berndt' still wait for the person (Ad hoc
// switched on, a Berndt confirmation).
const ASK_REASONS = { silence: 'silent', cat: 'cat', fingerprint: 'ask_berndt' };
const FINAL_REASONS = new Set(['cat', 'unidentified']);
// No reason recorded, and the connection ended before identification.
const CLOSED = 'closed';
// No reason recorded, and nothing ended the wait but the deadline or the page.
const UNKNOWN = 'unknown';

// { transport, startedAt, errorName, failedVidPid, picked, done: { ms, vidPid } | null, reason, timer }
let attempt = null;

/** The step of a connect still in progress, or null: 'picker' until a device was chosen, then 'opening'. */
export function activeConnectStep() {
  // Once the port is open the person got what they came for: identifying the
  // receiver is not a step they can abandon.
  if (!attempt || attempt.done) return null;
  return attempt.picked ? 'opening' : 'picker';
}

function flush(firmware) {
  const a = attempt;
  if (!a?.done) return;
  clearTimeout(a.timer);
  attempt = null;
  const params = { family: 'ats', transport: a.transport, result: 'ok', duration_bucket: durationBucket(a.done.ms) };
  // Never a guess: a receiver nobody identified is a fixed word saying why.
  params.firmware = typeof firmware === 'string' && PLAIN_ID.test(firmware) ? firmware : UNKNOWN;
  if (a.transport === 'usb' && a.done.vidPid) params.vid_pid = a.done.vidPid;
  track('device_connect_result', params);
}

// A connection that ends while its receiver is still unnamed: report it now
// (with what the detector said, if anything) instead of losing the result.
const flushEnded = fallback => { if (attempt?.done) flush(attempt.reason ?? fallback); };

function onStart({ transport } = {}) {
  // A new connect means the previous connection is gone.
  flushEnded(CLOSED);
  clearTimeout(attempt?.timer);
  attempt = {
    transport: transport === 'ble' ? 'ble' : 'usb',
    startedAt: Date.now(),
    errorName: null,
    failedVidPid: null,
    picked: false,
    done: null,
    reason: null,
    timer: null,
  };
  track('device_connect_start', { family: 'ats', transport: attempt.transport });
}

// The chooser returned a device: from here the attempt is opening it.
function onPicked({ transport } = {}) {
  if (!attempt || attempt.done) return;
  if (transport && (transport === 'ble' ? 'ble' : 'usb') !== attempt.transport) return;
  attempt.picked = true;
}

function onError(info) {
  if (!attempt) return;
  attempt.errorName = classifyError({ name: info?.name });
  // The port is chosen before open(), so a failed open still knows which
  // receiver it was: the one fact that helps when an unknown receiver fails.
  const key = info?.deviceKey;
  if (attempt.transport === 'usb' && typeof key === 'string' && VID_PID.test(key)) attempt.failedVidPid = key;
}

function onDone({ ok, deviceKey, profileId } = {}) {
  const a = attempt;
  if (!a || a.done) return;
  const ms = Date.now() - a.startedAt;
  if (!ok) {
    attempt = null;
    // The pickers emit no error when the person closes them, so any recorded
    // error (a missing BLE service included) is a real failure.
    const cancelled = !a.errorName;
    track('device_connect_result', {
      family: 'ats',
      transport: a.transport,
      result: cancelled ? 'cancelled' : 'error',
      ...(cancelled ? {} : { error_code: a.errorName }),
      ...(a.failedVidPid ? { vid_pid: a.failedVidPid } : {}),
      duration_bucket: durationBucket(ms),
    });
    // A closed picker is not an error. A failure also goes to
    // /api/client-error (a no-op without consent): the error class only, no
    // stack, and no firmware because nothing was identified. Not a failure of
    // the computer's setup that the card already explains (another tab holds
    // the port, no Bluetooth): a log line would teach nothing new.
    if (!cancelled && !ENVIRONMENT_CODES.has(a.errorName)) {
      reportClientError({ name: a.errorName }, {
        kind: 'connection',
        device: { family: 'ats', transport: a.transport, vid_pid: a.failedVidPid, firmware: 'unknown' },
      });
    }
    return;
  }
  // A connected port is not yet a known receiver: wait for the firmware
  // family, or report without it when the receiver stays unnamed.
  const vidPid = typeof deviceKey === 'string' && deviceKey.startsWith('usb:') ? deviceKey : null;
  a.done = { ms, vidPid };
  // Only a profile the service already trusts (persisted and confirmed) is
  // known now. The default applied before detection is not a finding.
  if (typeof profileId === 'string' && profileId) return flush(profileId);
  a.timer = setTimeout(safe(() => flushEnded(UNKNOWN)), IDENTIFY_DEADLINE_MS);
}

// Identification after the connect: an automatic Official/Monster decision
// from the status stream, or the person's confirmation.
const identified = data => { if (attempt?.done && typeof data?.profileId === 'string') flush(data.profileId); };

// Every other detector decision: remember the latest reason the receiver is
// still unnamed, and stop waiting when nothing more can come of it.
function onDecision(decision) {
  if (!decision || typeof decision !== 'object') return;
  if (decision.type === 'auto') return identified(decision);
  const a = attempt;
  if (!a?.done) return;
  const reason = decision.type === 'unidentified' ? 'unidentified'
    : decision.type === 'ask' ? ASK_REASONS[decision.evidence] : null;
  if (!reason) return;
  a.reason = reason;
  if (FINAL_REASONS.has(reason)) flush(reason);
}

// A tracker must never break connecting: EventBus.emit has no try/catch, so a
// throw here would reject ConnectionService.connect().
const safe = fn => (...args) => { try { fn(...args); } catch { /* analytics only */ } };

/** Starts listening; returns the function that stops. */
export function startConnectionTracker() {
  attempt = null;
  const handlers = {
    connectStart: safe(onStart),
    connectPicked: safe(onPicked),
    usbConnectError: safe(onError),
    bleConnectError: safe(onError),
    connectDone: safe(onDone),
    profileConfirmed: safe(identified),
    firmwareDetection: safe(onDecision),
    connectionChange: safe(connected => { if (connected === false) flushEnded(CLOSED); }),
    deviceLost: safe(() => flushEnded(CLOSED)),
  };
  for (const [name, fn] of Object.entries(handlers)) eventBus.on(name, fn);
  // Its own listener, so the order against the friction tracker's does not
  // matter. A closed page is not a closed connection: without a reason the
  // receiver stays plain 'unknown'.
  const onPageHide = safe(() => flushEnded(UNKNOWN));
  if (typeof window !== 'undefined') window.addEventListener('pagehide', onPageHide);
  return () => {
    for (const [name, fn] of Object.entries(handlers)) eventBus.off(name, fn);
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide);
    clearTimeout(attempt?.timer);
    attempt = null;
  };
}
