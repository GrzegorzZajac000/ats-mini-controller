import { expect, test } from '../../support/test.mjs';

// The ATS controller's sticky chrome: the site
// header plus the radio status bar end lower than base.css's 72 px scroll
// padding, so the controller page keeps its own (ControllerView). Content
// pages keep 72 px (their TOC scroll-spy is tuned to it).

/**
 * Tab through the page from its first control and list every stop whose
 * visible top is above the bottom of the sticky chrome (the site header and
 * the status bar or SDR strip: the sticky elements outside <main>), WCAG
 * 2.4.11. Controls inside the chrome, a fixed layer (BottomBar, toasts) or a
 * dialog are not in the page flow and are skipped. Resolves to
 * { problems, stops }.
 */
async function chromeWalk(page, { max = 150 } = {}) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    const first = [...document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')]
      .find(n => n.tabIndex >= 0 && !n.disabled && n.checkVisibility() && !n.closest('[inert]'));
    first?.focus();
  });
  const problems = [];
  const seen = new Set();
  let stops = 0;
  for (let i = 0; i < max; i++) {
    const stop = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return { end: true };
      const key = el.getAttribute('data-s1-stop') ?? String(Math.random()).slice(2);
      el.setAttribute('data-s1-stop', key);
      const chrome = [...document.querySelectorAll('body *')]
        .filter(n => getComputedStyle(n).position === 'sticky' && !n.closest('main'))
        .map(n => n.getBoundingClientRect())
        .filter(r => r.height > 0 && r.top < window.innerHeight / 2);
      const chromeBottom = Math.max(0, ...chrome.map(r => r.bottom));
      for (let n = el; n && n !== document.body; n = n.parentElement) {
        const position = getComputedStyle(n).position;
        if (position === 'fixed' || (position === 'sticky' && !n.closest('main')) || n.matches('dialog, [role="dialog"]')) return { key, skip: true };
      }
      let box = el.getBoundingClientRect();
      if (box.width <= 2 || box.height <= 2) box = (el.closest('label') ?? el.labels?.[0] ?? el.parentElement).getBoundingClientRect();
      let top = box.top;
      for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
        const style = getComputedStyle(p);
        if (style.overflowX !== 'visible' || style.overflowY !== 'visible') top = Math.max(top, p.getBoundingClientRect().top);
      }
      const label = (el.getAttribute('aria-label') ?? el.textContent ?? el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
      const name = `${el.tagName.toLowerCase()} "${label}"`;
      return top < chromeBottom - 0.5 ? { key, name, problem: `top ${Math.round(top)} < chrome bottom ${Math.round(chromeBottom)}` } : { key, name };
    });
    if (stop.end || seen.has(stop.key)) break;
    seen.add(stop.key);
    if (!stop.skip) stops += 1;
    if (stop.problem) problems.push(`${stop.name}: ${stop.problem}`);
    await page.keyboard.press('Tab');
  }
  await page.evaluate(() => document.querySelectorAll('[data-s1-stop]').forEach(n => n.removeAttribute('data-s1-stop')));
  return { problems, stops };
}

async function connect(page) {
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
}

test.describe('ATS controller: Tab never leaves a control under the sticky header and status bar', () => {
  test('with a radio', async ({ page, radio }) => {
    void radio;
    test.setTimeout(90_000);
    await connect(page);
    const { problems, stops } = await chromeWalk(page);
    expect(stops, 'stops in the page flow').toBeGreaterThan(10);
    expect(problems).toEqual([]);
  });

  // A short window (a phone or tablet held sideways) is where a tall chrome
  // hides what Tab scrolls to.
  test('with a radio, 844 × 390', async ({ page, radio }) => {
    void radio;
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 844, height: 390 });
    await connect(page);
    const { problems, stops } = await chromeWalk(page);
    expect(stops, 'stops in the page flow').toBeGreaterThan(10);
    expect(problems).toEqual([]);
  });

  test('without a radio', async ({ page }) => {
    await page.goto('/en');
    const { problems, stops } = await chromeWalk(page);
    expect(stops, 'stops in the page flow').toBeGreaterThan(3);
    expect(problems).toEqual([]);
  });

  test('content pages keep the header-only padding', async ({ page }) => {
    await page.goto('/en/guides');
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingTop)).toBe('72px');
  });
});
