// Linux only: serial ports need the dialout group there (UA-CH first, the
// user-agent string second; a copy of the rule in SdrConnectCard/osTab.js,
// which is lazy SDR code the initial load must not import).
export function isLinuxBrowser(nav = typeof navigator === 'undefined' ? undefined : navigator) {
  if (!nav) return false;
  const platform = String(nav.userAgentData?.platform ?? '').toLowerCase();
  if (platform) return platform.includes('linux') && !platform.includes('android');
  const ua = String(nav.userAgent ?? '');
  return /Linux|X11/.test(ua) && !/Android|CrOS/.test(ua);
}
