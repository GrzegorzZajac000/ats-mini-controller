// The last lines of the connection log, in memory, for the manual "Send
// report" flow. It listens to the same 'addLog' events the terminal does and
// keeps them as the terminal shows them (`[time] message`), so a report holds
// what the person saw. It starts when this module loads, writes no storage
// and makes no request: nothing here leaves the page. Only buildReport reads
// it, and only when the person pressed "Send report".
import eventBus from '@/class/EventBus';
import { onFamilyChange } from './deviceFacts';
import { isUnstartedFailure, sdrDevice, sdrErrorCode } from './sdrFacts';

export const MAX_LOG_LINES = 200;

let lines = [];

function onLog(event) {
  const message = event?.message;
  if (typeof message !== 'string') return;
  lines.push(`[${new Date().toLocaleTimeString()}] ${message}`);
  if (lines.length > MAX_LOG_LINES) lines = lines.slice(-MAX_LOG_LINES);
}

// The RTL-SDR's diagnostic events, as fixed strings: the connection, a failure
// (the code the connect card uses), a lost stream and its recovery, with the
// tuner and the chip at most. No frequency, no file name, no decoded content,
// no error detail, no serial number. A cancelled picker leaves no line, and a
// file is not a receiver.
let sdrAttempt = false;
let sdrLost = false;
let lastError = null;

function addLine(text) {
  lines.push(`[${new Date().toLocaleTimeString()}] ${text}`);
  if (lines.length > MAX_LOG_LINES) lines = lines.slice(-MAX_LOG_LINES);
}

function onSdrStatus({ status, error, facts } = {}) {
  const device = sdrDevice(facts);
  const named = `${device.tuner ? ` tuner=${device.tuner}` : ''}${device.chip ? ` chip=${device.chip}` : ''}`;
  if (status === 'starting') { sdrAttempt = true; lastError = null; return; }
  // 'no-usb' comes with no 'starting' before it: an attempt too, once per error.
  const repeated = status === 'error' && error === lastError; // the service re-publishes its error
  const attempt = sdrAttempt || (status === 'error' && !repeated && isUnstartedFailure(error, facts));
  if (status === 'error') lastError = error;
  if (status === 'running' || status === 'error' || status === 'idle') sdrAttempt = false;
  if (device.kind === 'file') { sdrLost = false; return; }
  if (status === 'running' && attempt) {
    addLine(`SDR ${sdrLost ? 'stream recovered' : 'connected'}${named}`);
    sdrLost = false;
  } else if (status === 'error' && attempt) {
    addLine(`SDR connect failed code=${sdrErrorCode(error?.code)}${named}`);
  } else if (status === 'error' && error?.code === 'lost' && !repeated) {
    sdrLost = true;
    addLine(`SDR stream lost${named}`);
  } else if (status === 'idle') {
    sdrLost = false;
  }
}

const onSdrStatusSafe = event => { try { onSdrStatus(event); } catch { /* never break the app for a report */ } };

/** Idempotent. Runs at load; tests call it again after the bus is cleared. */
export function attachLogBuffer() {
  eventBus.off('addLog', onLog);
  eventBus.on('addLog', onLog);
  eventBus.off('sdrStatus', onSdrStatusSafe);
  eventBus.on('sdrStatus', onSdrStatusSafe);
  stopFamily?.();
  // The other family's lines would sit in this one's report.
  stopFamily = onFamilyChange(() => { lines = []; sdrAttempt = false; sdrLost = false; });
}
let stopFamily = null;

/** The last 200 lines of the log, oldest first. A copy. */
export function recentLogLines() {
  return [...lines];
}

/** Unit tests only. */
export function resetLogBufferForTests() {
  lines = [];
  sdrAttempt = false;
  sdrLost = false;
  lastError = null;
}

attachLogBuffer();
