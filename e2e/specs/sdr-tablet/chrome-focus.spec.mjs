import { expect, test } from '../../support/test.mjs';
import { pair } from '../../support/sdr.mjs';

// The controller page's sticky chrome in RTL-SDR mode on a tablet:
// the site header plus the SDR strip end lower than base.css's 72 px
// scroll padding, so the controller page keeps its own (ControllerView).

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

test.describe('RTL-SDR on a tablet: Tab never leaves a control under the sticky header and strip', () => {
  for (const [width, height] of [[844, 390], [1024, 768]]) {
    test(`${width} × ${height}, paired`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      test.setTimeout(90_000);
      await page.setViewportSize({ width, height });
      await page.goto('/en');
      await pair(page);
      const { problems, stops } = await chromeWalk(page);
      expect(stops, 'stops in the page flow').toBeGreaterThan(10);
      expect(problems).toEqual([]);
    });
  }
});
