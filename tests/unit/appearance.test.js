import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { APPEARANCE_SCRIPT } from '@/shell/appearance/appearanceScript';
import { APPEARANCE_KEY, applyAppearance, readAppearance, setAppearance } from '@/shell/appearance/appearanceStore';
import useAppearance from '@/shell/appearance/useAppearance';
import { SPONSOR_CARD_ATTRIBUTE, SPONSOR_CARD_KEY } from '@/shell/sponsorCardStore';
import { CANVAS_COLOR } from '@/styles/tokens.meta';
import { setMedia } from '../setup/browserStubs';

// The same string the layout inlines: a build-time constant, run the way the
// browser runs an inline script.
const runScript = () => new Function(APPEARANCE_SCRIPT)();
const html = () => document.documentElement;

function addThemeColorMetas() {
  for (const scheme of ['light', 'dark']) {
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'theme-color');
    meta.setAttribute('media', `(prefers-color-scheme: ${scheme})`);
    meta.setAttribute('content', CANVAS_COLOR[scheme]);
    document.head.append(meta);
  }
  return () => document.head.querySelectorAll('meta[name="theme-color"]').forEach(m => m.remove());
}
const metaContents = () => [...document.querySelectorAll('meta[name="theme-color"]')].map(m => m.content);

beforeEach(() => {
  document.head.querySelectorAll('meta[name="theme-color"]').forEach(m => m.remove());
});

describe('pre-paint script', () => {
  it.each(['light', 'dark'])('applies a stored "%s" choice before paint', choice => {
    const cleanup = addThemeColorMetas();
    localStorage.setItem(APPEARANCE_KEY, choice);
    runScript();
    expect(html().getAttribute('data-theme')).toBe(choice);
    expect(metaContents()).toEqual([CANVAS_COLOR[choice], CANVAS_COLOR[choice]]);
    cleanup();
  });

  it.each([null, 'system', 'sepia'])('leaves the page to prefers-color-scheme for %s', stored => {
    if (stored !== null) localStorage.setItem(APPEARANCE_KEY, stored);
    runScript();
    expect(html().hasAttribute('data-theme')).toBe(false);
  });

  it('hides a sponsor card the visitor already hid, before paint', () => {
    runScript();
    expect(html().hasAttribute(SPONSOR_CARD_ATTRIBUTE)).toBe(false);
    localStorage.setItem(SPONSOR_CARD_KEY, '1');
    runScript();
    expect(html().getAttribute(SPONSOR_CARD_ATTRIBUTE)).toBe('dismissed');
    html().removeAttribute(SPONSOR_CARD_ATTRIBUTE);
  });

  it.each([
    ['MacIntel', 'apple'], ['iPhone', 'apple'], ['Win32', 'other'], ['Linux x86_64', 'other'],
  ])('marks the platform for the search key cap (%s → %s)', (platform, expected) => {
    const spy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
    runScript();
    expect(html().getAttribute('data-platform')).toBe(expected);
    spy.mockRestore();
    html().removeAttribute('data-platform');
  });

  it('reads Chromium’s userAgentData.platform ("macOS", lower-case m) as Apple', () => {
    const spy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'macOS' }, configurable: true });
    runScript();
    expect(html().getAttribute('data-platform')).toBe('apple');
    delete navigator.userAgentData;
    spy.mockRestore();
    html().removeAttribute('data-platform');
  });

  it('survives storage that throws (blocked cookies/storage)', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError'); });
    expect(runScript).not.toThrow();
    expect(html().hasAttribute('data-theme')).toBe(false);
  });

  it('agrees with applyAppearance for every choice', () => {
    const cleanup = addThemeColorMetas();
    for (const choice of ['light', 'dark']) {
      localStorage.setItem(APPEARANCE_KEY, choice);
      runScript();
      const fromScript = [html().getAttribute('data-theme'), ...metaContents()];
      html().removeAttribute('data-theme');
      applyAppearance(choice);
      expect([html().getAttribute('data-theme'), ...metaContents()]).toEqual(fromScript);
    }
    cleanup();
  });
});

describe('appearance store', () => {
  it('persists a forced theme and forgets it for System', () => {
    setAppearance('light');
    expect(localStorage.getItem(APPEARANCE_KEY)).toBe('light');
    expect(html().getAttribute('data-theme')).toBe('light');
    setAppearance('system');
    expect(localStorage.getItem(APPEARANCE_KEY)).toBeNull();
    expect(html().hasAttribute('data-theme')).toBe(false);
    expect(readAppearance()).toBe('system');
  });

  it('restores each scheme\'s own browser-chrome colour when going back to System', () => {
    const cleanup = addThemeColorMetas();
    setAppearance('dark');
    expect(metaContents()).toEqual([CANVAS_COLOR.dark, CANVAS_COLOR.dark]);
    setAppearance('system');
    expect(metaContents()).toEqual([CANVAS_COLOR.light, CANVAS_COLOR.dark]);
    cleanup();
  });

  it('rejects an unknown value', () => {
    expect(() => setAppearance('sepia')).toThrow(/Unknown appearance/);
  });
});

describe('useAppearance', () => {
  it('resolves System through prefers-color-scheme and follows OS changes', () => {
    setMedia({ '(prefers-color-scheme: light)': false });
    const { result } = renderHook(() => useAppearance());
    expect(result.current).toMatchObject({ preference: 'system', resolved: 'dark' });
    act(() => setMedia({ '(prefers-color-scheme: light)': true }));
    expect(result.current.resolved).toBe('light');
  });

  it('re-renders on a choice made here or in another tab', () => {
    const { result } = renderHook(() => useAppearance());
    act(() => result.current.setPreference('light'));
    expect(result.current).toMatchObject({ preference: 'light', resolved: 'light' });

    act(() => {
      localStorage.setItem(APPEARANCE_KEY, 'dark');
      window.dispatchEvent(new StorageEvent('storage', { key: APPEARANCE_KEY, newValue: 'dark' }));
    });
    expect(result.current.preference).toBe('dark');
    expect(html().getAttribute('data-theme')).toBe('dark');
  });
});

describe('PrePaintScript', () => {
  const clearHtml = () => ['data-theme', 'data-platform', 'data-sponsor-card'].forEach(a => html().removeAttribute(a));

  it('on a client-side mount (a language switch) renders no <script> and re-applies the attributes before paint', async () => {
    const { render } = await import('@testing-library/react');
    const { default: PrePaintScript } = await import('@/shell/appearance/PrePaintScript');
    clearHtml();
    localStorage.setItem(APPEARANCE_KEY, 'light');
    localStorage.setItem(SPONSOR_CARD_KEY, '1');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = render(<PrePaintScript />);
    expect(container.querySelector('script')).toBeNull();
    expect(html().getAttribute('data-theme')).toBe('light');
    expect(html().getAttribute(SPONSOR_CARD_ATTRIBUTE)).toBe('dismissed');
    expect(html().getAttribute('data-platform')).toMatch(/^(apple|other)$/);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
    localStorage.clear();
    clearHtml();
  });

  it('keeps the inline script in the server HTML and hydrates it without a mismatch', async () => {
    const { renderToString } = await import('react-dom/server');
    const { hydrateRoot } = await import('react-dom/client');
    const { default: PrePaintScript } = await import('@/shell/appearance/PrePaintScript');
    const markup = renderToString(<PrePaintScript />);
    expect(markup).toContain('<script>');
    expect(markup).toContain(APPEARANCE_KEY);
    const container = document.createElement('div');
    container.innerHTML = markup;
    document.body.append(container);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onRecoverableError = vi.fn();
    let root;
    await act(async () => { root = hydrateRoot(container, <PrePaintScript />, { onRecoverableError }); });
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
    act(() => root.unmount());
    container.remove();
    clearHtml();
  });
});
