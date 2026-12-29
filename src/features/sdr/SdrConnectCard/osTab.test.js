import { describe, expect, it } from 'vitest';
import { DEFAULT_OS_TAB, OS_TABS, detectOsTab } from './osTab';

const UA = {
  win: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  linux: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36',
  cros: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
};

describe('detectOsTab', () => {
  it('reads UA-CH platform first, whatever the user agent says', () => {
    for (const [platform, tab] of [
      ['Windows', 'windows'], ['macOS', 'macos'], ['Linux', 'linux'],
      ['Android', 'android'], ['Chrome OS', 'chromeos'], ['Chromium OS', 'chromeos'],
    ]) {
      expect(detectOsTab({ userAgentData: { platform }, userAgent: UA.win })).toBe(tab);
    }
  });

  it('falls back to the user agent without UA-CH (Firefox, Safari) or with an empty platform', () => {
    expect(detectOsTab({ userAgent: UA.win })).toBe('windows');
    expect(detectOsTab({ userAgent: UA.mac })).toBe('macos');
    expect(detectOsTab({ userAgent: UA.linux })).toBe('linux');
    expect(detectOsTab({ userAgent: UA.android })).toBe('android');
    expect(detectOsTab({ userAgent: UA.cros })).toBe('chromeos');
    expect(detectOsTab({ userAgentData: { platform: '' }, userAgent: UA.mac })).toBe('macos');
  });

  it('answers null for systems without a tab and for no navigator', () => {
    expect(detectOsTab({ userAgent: UA.iphone })).toBeNull();
    expect(detectOsTab({ userAgentData: { platform: 'Fuchsia' }, userAgent: 'Something/1.0' })).toBeNull();
    expect(detectOsTab({})).toBeNull();
    expect(detectOsTab(undefined)).toBeNull();
  });

  it('every answer is a tab the card has, and the default is one too', () => {
    for (const ua of Object.values(UA)) {
      const tab = detectOsTab({ userAgent: ua });
      if (tab !== null) expect(OS_TABS).toContain(tab);
    }
    expect(OS_TABS).toContain(DEFAULT_OS_TAB);
  });
});
