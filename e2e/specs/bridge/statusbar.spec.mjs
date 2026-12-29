import { expect, test } from '../../support/bridge.mjs';
import { connectRadio, joinAs, openShareDialog, startSharing } from '../../support/bridgeFlows.mjs';

// The status bar and the site header while the radio is shared (a manual
// test: at 768 px the controller's bar was 965 px wide, the page
// scrolled sideways, and the orange "Sharing · N guests" chip made it worse).
// Measures bounding boxes at tablet and desktop widths with a radio connected,
// with and without the chip, in all four languages (German, Polish and Italian
// carry the longest labels; the 10-guest case uses each locale's real plural
// text): no sideways page scroll,
// every item of the bar inside the window, no two items overlapping, no clipped
// text (an ellipsis on purpose, as in the search field, is not clipping).

const WIDTHS = [640, 768, 834, 1023, 1024, 1279, 1280, 1360, 1440, 1599, 1600, 1920];
const CHIP_NAME = {
  en: /^Sharing · \d+ guests?$/,
  de: /^Geteilt · \d+ (Gast|Gäste)$/,
  pl: /^Udostępniasz · \d+ (gość|gości|gościa)$/,
  it: /^Condivisione · \d+ (ospite|ospiti)$/,
};
// Bridge.chip.label for count 10 in each locale (the widest real text), and the bar's own buttons by name.
const TEN_GUESTS = { en: 'Sharing · 10 guests', de: 'Geteilt · 10 Gäste', pl: 'Udostępniasz · 10 gości', it: 'Condivisione · 10 ospiti' };
const RADIO_TOOLS = { en: 'Radio tools', de: 'Radio-Werkzeuge', pl: 'Narzędzia radia', it: 'Strumenti radio' };
const PANELS = { en: 'Panels', de: 'Panels', pl: 'Panele', it: 'Pannelli' };

/** Problems with the status bar (`controller`) and the site header, as strings. */
async function layoutProblems(page, { controller }) {
  return page.evaluate(isController => {
    const problems = [];
    const root = document.documentElement;
    if (root.scrollWidth > window.innerWidth) problems.push(`page scrolls sideways: ${root.scrollWidth} > ${window.innerWidth}`);
    const bars = [];
    if (isController) bars.push(['status bar', [...document.querySelectorAll('section')].find(s => [...s.classList].some(c => /(?:^|_)bar$/.test(c)))?.firstElementChild]);
    // The site header, not the header of a closed <dialog> (the cookie settings and report dialogs are always mounted, ahead of it).
    bars.push(['header', [...([...document.querySelectorAll('header')].find(h => !h.closest('dialog'))?.children ?? [])].find(el => el.tagName === 'DIV' && el.children.length > 2)]);
    for (const [name, bar] of bars) {
      if (!bar) { problems.push(`${name} not found`); continue; }
      if (bar.scrollWidth > bar.clientWidth + 0.5) problems.push(`${name} overflows: ${bar.scrollWidth} > ${bar.clientWidth}`);
      const items = [...bar.children]
        .map(el => ({ el, box: el.getBoundingClientRect(), style: getComputedStyle(el) }))
        .filter(({ box, style }) => box.width > 0 && style.display !== 'none' && style.position !== 'absolute');
      const nameOf = ({ el, box }) => `${String(el.className).replace(/.*_/, '') || el.tagName} ${Math.round(box.left)}-${Math.round(box.right)}`;
      for (const item of items) {
        if (item.box.left < -0.5 || item.box.right > window.innerWidth + 0.5) problems.push(`${name}: ${nameOf(item)} outside the window`);
        for (const inner of item.el.querySelectorAll('*')) {
          const style = getComputedStyle(inner);
          if (inner.clientWidth > 1 && style.textOverflow !== 'ellipsis' && style.overflow !== 'visible' && inner.scrollWidth > inner.clientWidth + 1) {
            problems.push(`${name}: text clipped in ${nameOf(item)}`);
          }
        }
      }
      for (let a = 0; a < items.length; a++) {
        for (let b = a + 1; b < items.length; b++) {
          const x = items[a].box, y = items[b].box;
          if (x.left < y.right - 0.5 && y.left < x.right - 0.5 && x.top < y.bottom - 0.5 && y.top < x.bottom - 0.5) {
            problems.push(`${name}: ${nameOf(items[a])} overlaps ${nameOf(items[b])}`);
          }
        }
      }
    }
    return [...new Set(problems)];
  }, controller);
}

// The chip with 10 guests: the label is the locale's real plural text for 10, the compact form's number is "10".
async function showTenGuests(page, locale) {
  await page.evaluate(label => {
    for (const el of document.querySelectorAll('[data-sharing-chip] [data-chip-label]')) el.textContent = label;
    for (const el of document.querySelectorAll('[data-sharing-chip] [data-chip-count]')) el.textContent = '10';
  }, TEN_GUESTS[locale]);
}

async function sweep(page, { controller, chip, locale, guests = 1 }) {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    if (chip && guests === 10) await showTenGuests(page, locale);
    // A resize re-lays the page out over a few frames (container queries, the dock and the cards
    // settle after the viewport change), so a check made in the same tick can see the previous
    // width's layout. Poll until the layout is clean; a real overflow never clears and still fails
    // with its last list of problems after the deadline.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect
      .poll(() => layoutProblems(page, { controller }), { message: `${controller ? 'controller' : 'content page'} at ${width} px`, timeout: 5_000, intervals: [50, 100, 250, 500] })
      .toEqual([]);
    if (controller && width === 640) {
      // Radio tools stays (icon-only here): reachable by its name, the share entry lives in it.
      await expect(page.getByRole('button', { name: RADIO_TOOLS[locale] }), 'Radio tools at 640 px').toBeVisible();
    }
    if (controller && chip && width === 1360) {
      // 1280-1599 while sharing the panel buttons fold into one "Panels" menu that still lists them.
      const panels = page.getByRole('button', { name: PANELS[locale], exact: true });
      await expect(panels, 'Panels at 1360 px while sharing').toBeVisible();
      await panels.click();
      await expect(panels).toHaveAttribute('aria-expanded', 'true');
      const popoverId = await panels.getAttribute('aria-controls');
      expect(popoverId, 'the Panels button names its popover').toBeTruthy();
      await expect(page.locator(`[id="${popoverId}"]`).getByRole('button').first(), 'the Panels popover lists the toggles').toBeVisible();
      // The items read like Radio tools' (icon column, text at the start), not centred: every item's
      // icon and text start at the same x, within one padding (16 px) of the item's own left edge.
      const starts = await page.locator(`[id="${popoverId}"]`).getByRole('button').evaluateAll(items => items.map(item => {
        const box = item.getBoundingClientRect();
        const icon = item.querySelector('svg').getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents([...item.querySelectorAll('span')].find(el => el.textContent.trim()) ?? item);
        return { item: box.left, icon: icon.left - box.left, text: text.getBoundingClientRect().left - box.left };
      }));
      expect(starts.length, 'the Panels popover items').toBeGreaterThan(1);
      for (const start of starts) expect(start.icon, 'icon starts within the item padding').toBeLessThanOrEqual(17);
      expect(new Set(starts.map(start => Math.round(start.text))).size, `item text starts at one x: ${JSON.stringify(starts)}`).toBe(1);
      await panels.click();
    }
    if (!chip) continue;
    const button = page.getByRole('button', { name: CHIP_NAME[locale] });
    await expect(button, `the chip at ${width} px`).toBeVisible();
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(button).toHaveAttribute('aria-controls', /.+/);
    const box = await button.boundingBox();
    expect(box.width, `chip width at ${width} px`).toBeGreaterThanOrEqual(24);
    expect(box.height, `chip height at ${width} px`).toBeGreaterThanOrEqual(24);
  }
}

async function sweepCounts(page, options) {
  // 1 guest is the real state; 10 guests the widest text. Polish and Italian: the 10-guest case
  // (their 1-guest label is shorter than the German one).
  const counts = options.locale === 'pl' || options.locale === 'it' ? [10] : [1, 10];
  for (const guests of counts) await sweep(page, { ...options, guests });
}

async function switchLanguage(page, locale) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('banner').locator('button:has(span[lang])').first().click();
  await page.locator(`a[lang=${locale}]:visible`).click();
  await page.waitForURL(url => url.pathname === `/${locale}`);
}

test.describe('the status bar and the header with a radio connected', () => {
  test('not shared (English, German): the bar fits at every width', async ({ page }) => {
    test.setTimeout(90_000);
    await connectRadio(page);
    await sweep(page, { controller: true, chip: false, locale: 'en' });
    await switchLanguage(page, 'de');
    await sweep(page, { controller: true, chip: false, locale: 'de' });
  });

  test('shared with a guest: the chip, the bar and the header fit in all four languages, on the controller and on a content page', async ({ page, guests }) => {
    test.setTimeout(240_000);
    await connectRadio(page);
    await openShareDialog(page);
    const { link, password } = await startSharing(page);
    const guest = await guests.open({ device: 'phone' });
    await joinAs(guest.page, link, password);
    await expect(page.getByRole('button', { name: 'Sharing · 1 guest' })).toBeVisible();
    for (const locale of ['en', 'de', 'pl', 'it']) {
      if (locale !== 'en') await switchLanguage(page, locale);
      await sweepCounts(page, { controller: true, chip: true, locale });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.locator('footer a[href$="/guides"]').first().click();
      await page.waitForURL('**/guides');
      await sweepCounts(page, { controller: false, chip: true, locale });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.locator('a[data-bridge-return="header"]:visible').click();
      await page.waitForURL(url => url.pathname === `/${locale}`);
    }
  });
});
