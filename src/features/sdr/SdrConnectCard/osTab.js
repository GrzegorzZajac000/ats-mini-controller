// App code (not a port).
//
// Which "Before you connect" tab fits the visitor's system. UA-CH
// `navigator.userAgentData.platform` first ("Windows", "macOS", "Linux",
// "Android", "Chrome OS", "Chromium OS"), the user-agent string second
// (Firefox and Safari have no UA-CH; a frozen UA still names the platform).
// Returns null when nothing fits (iPhone, iPad, an unknown system): the
// caller shows Windows then, and says nothing about the system.
//
// Not SdrService's platformFamily(): that one answers 'mac' and folds
// ChromeOS into Linux, which is what the service's USB advice needs.

export const OS_TABS = Object.freeze(['windows', 'linux', 'macos', 'android', 'chromeos']);
export const DEFAULT_OS_TAB = 'windows';

function fromPlatform(platform) {
  const p = platform.toLowerCase();
  if (!p) return null;
  if (p.includes('chrome os') || p.includes('chromium os') || p.includes('cros')) return 'chromeos';
  if (p.includes('android')) return 'android';
  if (p.includes('win')) return 'windows';
  if (p.includes('mac')) return 'macos';
  if (p.includes('linux')) return 'linux';
  return null;
}

function fromUserAgent(ua) {
  if (!ua) return null;
  if (/\bCrOS\b/.test(ua)) return 'chromeos';
  if (/Android/i.test(ua)) return 'android';
  // iPhone and iPad say "like Mac OS X": no tab of theirs.
  if (/iPhone|iPad|iPod/.test(ua)) return null;
  if (/Windows/.test(ua)) return 'windows';
  if (/Macintosh|Mac OS X/.test(ua)) return 'macos';
  if (/Linux|X11/.test(ua)) return 'linux';
  return null;
}

/**
 * @param {{ userAgentData?: { platform?: string }, userAgent?: string } | undefined} nav
 * @returns {'windows'|'linux'|'macos'|'android'|'chromeos'|null}
 */
export function detectOsTab(nav = typeof navigator === 'undefined' ? undefined : navigator) {
  if (!nav) return null;
  return fromPlatform(nav.userAgentData?.platform ?? '') ?? fromUserAgent(nav.userAgent ?? '');
}
