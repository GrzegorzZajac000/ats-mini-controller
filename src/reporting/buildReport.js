// The object a person sees in the preview and the very same object that is
// sent. Everything in it is made safe here (scrubReport), nothing is added
// after: the dialog shows JSON.stringify of it and posts JSON.stringify of it.
//
// What it holds, and what it never does: the page route without query or
// fragment, the build, the language, a COARSE browser and OS (family and major
// version, derived here; the user agent itself is never read into the report),
// the receiver's transport, VID/PID and firmware family and version (no serial
// number, no name), the error's class and scrubbed stack, the person's own
// words and, if they leave the switch on, the last lines of the connection log.
import { classifyError } from '@/analytics/errorClass';
import { recentLogLines } from './connectionLogBuffer';
import { deviceFacts } from './deviceFacts';
import { scrubReport } from './scrubReport';
import { currentSecrets } from './secretSources';

export const MAX_DESCRIPTION = 2000;
export const MAX_STACK = 4000;
// The server refuses a body over 32 KiB; stay clear of it.
export const MAX_REPORT_BYTES = 30 * 1024;

const BUILD = process.env.NEXT_PUBLIC_BUILD_ID || 'dev';
const encoder = new TextEncoder();
const bytes = report => encoder.encode(JSON.stringify(report)).length;
const major = (ua, pattern) => ua.match(pattern)?.[1] ?? null;
const named = (family, version) => (version ? `${family} ${version}` : family);

function browserOf(ua) {
  if (/Edg(?:e|A|iOS)?\//.test(ua)) return named('edge', major(ua, /Edg(?:e|A|iOS)?\/(\d+)/));
  if (/OPR\//.test(ua)) return named('opera', major(ua, /OPR\/(\d+)/));
  if (/Firefox\/|FxiOS\//.test(ua)) return named('firefox', major(ua, /(?:Firefox|FxiOS)\/(\d+)/));
  if (/Chrome\/|CriOS\//.test(ua)) return named('chrome', major(ua, /(?:Chrome|CriOS)\/(\d+)/));
  if (/Safari\//.test(ua) && /Version\//.test(ua)) return named('safari', major(ua, /Version\/(\d+)/));
  return 'other';
}

// macOS and Windows put a frozen or misleading number in the user agent, so
// they get no version; Android and iOS do tell it.
function osOf(ua) {
  if (/iPhone|iPad|iPod/.test(ua)) return named('ios', major(ua, /OS (\d+)_/));
  if (/Android/.test(ua)) return named('android', major(ua, /Android (\d+)/));
  if (/Windows/.test(ua)) return 'windows';
  if (/CrOS/.test(ua)) return 'chromeos';
  if (/Macintosh|Mac OS X/.test(ua)) return 'macos';
  if (/Linux/.test(ua)) return 'linux';
  return 'other';
}

function secrets(extra) {
  const hash = typeof window === 'undefined' ? '' : window.location.hash.slice(1);
  return [...currentSecrets(), ...extra, hash];
}

function cutLogHead(text) {
  const at = text.indexOf('\n');
  return at === -1 ? '' : text.slice(at + 1);
}

// Over the limit: the oldest log lines go first, then the stack, then the text.
function fit(report) {
  while (bytes(report) > MAX_REPORT_BYTES) {
    if (report.log_text) {
      const shorter = cutLogHead(report.log_text);
      if (shorter) report.log_text = shorter; else delete report.log_text;
    } else if (report.error_stack && report.error_stack.length > 200) {
      report.error_stack = report.error_stack.slice(0, Math.floor(report.error_stack.length / 2));
    } else if (report.description && report.description.length > 200) {
      report.description = report.description.slice(0, Math.floor(report.description.length / 2));
    } else break;
  }
  return report;
}

/**
 * `source`: 'error_view' | 'connect_failed' | 'footer' | 'radio_tools'.
 * `error`: an Error, or a plain `{ name }` for a connection failure.
 * `secrets`: more strings to remove, on top of the bridge's own.
 */
export function buildReport({ error, source, includeLog = false, description = '', secrets: extra = [] } = {}) {
  const secret = secrets(extra);
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent || '';
  // The address names the page's language; <html lang> does not once a page
  // translator has rewritten it (Chrome sets the target language there).
  const lang = /^\/([a-z]{2})(?:\/|$)/.exec(window.location.pathname)?.[1]
    ?? (typeof document === 'undefined' ? '' : document.documentElement.lang);
  const report = {
    source,
    build: BUILD,
    locale: /^[a-z]{2}$/.test(lang) ? lang : 'en',
    route: window.location.pathname.slice(0, 200),
    browser: browserOf(ua),
    os: osOf(ua),
    ...deviceFacts(),
  };

  if (error != null) {
    const object = typeof error === 'object' ? error : null;
    report.error_code = classifyError(object);
    const raw = typeof object?.stack === 'string' ? object.stack : typeof object?.message === 'string' ? object.message : typeof error === 'string' ? error : '';
    const stack = scrubReport(raw, secret).slice(0, MAX_STACK);
    if (stack) report.error_stack = stack;
  }

  const words = scrubReport(typeof description === 'string' ? description : '', secret).trim().slice(0, MAX_DESCRIPTION).trim();
  if (words) report.description = words;

  if (includeLog) {
    const text = recentLogLines().map(line => scrubReport(line, secret)).join('\n');
    if (text) report.log_text = text;
  }
  return fit(report);
}
