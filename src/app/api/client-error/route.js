import { knownChip, knownTuner } from '@/const/sdrModels';
import { isSourceWord } from '@/reporting/errorSource';
import { isForeignOrigin, isJsonContentType, readBoundedBodyText } from '@/functions/apiGuards';

// Technical error reports from people who allowed analytics (the client sends
// nothing otherwise: src/reporting/clientErrors.js).
//
// The single console.log below is the only trace: invocation logs are off in
// wrangler.jsonc, so what is logged is exactly what this route chose to log.
// Only the validated fields are logged, never the request as received, and no
// IP or User-Agent is read. The body is echoed in no response: every answer
// is empty. Rate limiting is the dashboard rule, as for /api/consent.

const MAX_BODY_BYTES = 8 * 1024;
const MAX_MESSAGE = 300;
const MAX_STACK = 4000;
const KINDS = new Set(['error', 'rejection', 'render', 'render_header', 'render_footer', 'global', 'connection']);
const BROWSERS = new Set(['chrome', 'edge', 'firefox', 'safari', 'other']);
// A hyphen: the RTL-SDR connect codes ('no-usb', 'linux-busy').
const CODE = /^[A-Za-z][A-Za-z0-9-]{0,39}$/;
const FAMILIES = new Set(['ats', 'rtlsdr']);
const PLAIN_ID = /^[a-z0-9_-]{1,20}$/i;
const BUILD = /^[A-Za-z0-9._-]{1,40}$/;
const VID_PID = /^usb:\d{1,6}:\d{1,6}$/;

const text = (value, max) => typeof value === 'string' && value.length <= max;

// Returns the fields to log, or null when the shape is wrong.
function validate(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const { kind, code, message, stack, route, build, browser, source, transport, vid_pid: vidPid, firmware, family, tuner, chip } = body;
  if (!KINDS.has(kind) || !CODE.test(code ?? '') || !BUILD.test(build ?? '')) return null;
  if (!text(message, MAX_MESSAGE) || !text(stack, MAX_STACK) || !text(route, 200)) return null;
  if (!BROWSERS.has(browser)) return null;
  const out = { kind, code, message, stack, route, build, browser };
  if (source !== undefined) {
    if (!isSourceWord(source)) return null;
    out.source = source;
  }
  if (transport !== undefined) {
    if (transport !== 'usb' && transport !== 'ble') return null;
    out.transport = transport;
  }
  if (vidPid !== undefined) {
    if (typeof vidPid !== 'string' || !VID_PID.test(vidPid)) return null;
    out.vid_pid = vidPid;
  }
  if (firmware !== undefined) {
    if (typeof firmware !== 'string' || !PLAIN_ID.test(firmware)) return null;
    out.firmware = firmware;
  }
  if (family !== undefined) {
    if (!FAMILIES.has(family)) return null;
    out.family = family;
  }
  if (tuner !== undefined) {
    // Unknown names become 'other': a new tuner must not lose the report.
    if (typeof tuner !== 'string') return null;
    out.tuner = knownTuner(tuner);
  }
  if (chip !== undefined) {
    if (typeof chip !== 'string') return null;
    out.chip = knownChip(chip);
  }
  return out;
}

export async function POST(request) {
  if (isForeignOrigin(request)) return new Response(null, { status: 403 });
  if (!isJsonContentType(request)) return new Response(null, { status: 415 });

  let report;
  try {
    const read = await readBoundedBodyText(request, MAX_BODY_BYTES);
    if (read.status) return new Response(null, { status: read.status });
    report = validate(JSON.parse(read.text));
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!report) return new Response(null, { status: 400 });

  console.log('[client-error]', JSON.stringify(report));
  return new Response(null, { status: 204 });
}
