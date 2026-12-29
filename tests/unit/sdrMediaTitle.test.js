import { render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SdrSessionHost from '@/features/sdr/SdrProvider/SdrSessionHost';
import sdrService from '@/sdr/SdrService';

// The OS media controls (lock screen, notification, the
// browser's media hub) name the active VFO in the page's language: the
// session host (SdrSessionHost) hands the service its locale (setUiLocale), the service never
// imports next-intl.

class FakeMetadata {
  constructor(init) { Object.assign(this, init); }
}

describe('SdrService media-session title', () => {
  const saved = {
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    activeVfoId: sdrService.activeVfoId,
    backgroundPlay: sdrService.settings.backgroundPlay,
    mediaTitle: sdrService.mediaTitle,
    uiLocale: sdrService.uiLocale,
  };
  const hadSession = Object.getOwnPropertyDescriptor(navigator, 'mediaSession');
  let session;

  beforeEach(() => {
    session = { metadata: null, playbackState: 'none', setActionHandler: vi.fn(), setPositionState: vi.fn() };
    Object.defineProperty(navigator, 'mediaSession', { value: session, configurable: true });
    vi.stubGlobal('MediaMetadata', FakeMetadata);
    sdrService.settings.backgroundPlay = true;
    sdrService.mediaTitle = null;
    const vfo = sdrService.getActiveVfo();
    vfo.freqHz = 145_500_000;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (hadSession) Object.defineProperty(navigator, 'mediaSession', hadSession);
    else delete navigator.mediaSession;
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.activeVfoId = saved.activeVfoId;
    sdrService.settings.backgroundPlay = saved.backgroundPlay;
    sdrService.mediaTitle = saved.mediaTitle;
    sdrService.uiLocale = saved.uiLocale;
  });

  it('should write the title in English until the page says otherwise', () => {
    sdrService.uiLocale = 'en';
    sdrService.updateMediaTitle();
    expect(session.metadata.title).toBe(`VFO ${sdrService.activeVfoId} · 145.500 MHz`);
  });

  it.each([['de', '145,500'], ['pl', '145,500'], ['it', '145,500'], ['en', '145.500']])(
    'should rewrite the title when the page locale becomes %s',
    (locale, mhz) => {
      sdrService.setUiLocale('en');
      sdrService.updateMediaTitle();
      sdrService.setUiLocale(locale);
      expect(session.metadata.title).toBe(`VFO ${sdrService.activeVfoId} · ${mhz} MHz`);
    },
  );

  it('should keep the current locale when given something that is not a locale', () => {
    sdrService.setUiLocale('de');
    sdrService.setUiLocale(undefined);
    sdrService.setUiLocale('');
    expect(sdrService.uiLocale).toBe('de');
  });

  it('should not touch the media session while background play is off', () => {
    sdrService.settings.backgroundPlay = false;
    sdrService.setUiLocale('de');
    expect(session.metadata).toBeNull();
  });
});

describe('SdrSessionHost hands the page locale to the service', () => {
  const savedLocale = sdrService.uiLocale;
  afterEach(() => { sdrService.uiLocale = savedLocale; });

  const host = locale => (
    <NextIntlClientProvider locale={locale} messages={{}} timeZone="UTC"><SdrSessionHost /></NextIntlClientProvider>
  );

  it('should pass the locale on mount and on a language switch', () => {
    sdrService.uiLocale = 'en';
    const { rerender } = render(host('de'));
    expect(sdrService.uiLocale).toBe('de');
    rerender(host('pl'));
    expect(sdrService.uiLocale).toBe('pl');
  });
});
