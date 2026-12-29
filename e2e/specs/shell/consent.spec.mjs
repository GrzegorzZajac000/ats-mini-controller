import { expect, test } from '../../support/test.mjs';

// The cookie banner and the settings dialog in Chromium: what jsdom cannot
// show (layout, the padding that keeps the focused control visible, real
// focus behaviour) and the requests that do or do not leave the page. The
// build sets NEXT_PUBLIC_GA_ID (yarn e2e:build); every other spec runs with a
// refusal stored (support/test.mjs `consentState`) so the banner never
// stands in their way.

test.use({ consentState: 'none' });

const width = page => page.viewportSize().width;
const banner = page => page.getByRole('region', { name: 'Cookies and your privacy' });
const dialog = page => page.getByRole('dialog', { name: 'Cookie settings' });
const CONSENT_KEY = 'ats-mini-cookie-consent';
const GOOGLE_HOST = /(^|\.)(googletagmanager|google-analytics|analytics\.google|doubleclick)\.[a-z.]+$|^www\.google\.com$/;

// Google is never reached: the tag request is answered with an empty script.
// `googleUrls` is every URL the page sent to a Google host, in order.
test.beforeEach(async ({ context }) => {
  await context.route('https://www.googletagmanager.com/**', route => route.fulfill({ contentType: 'text/javascript', body: '', headers: { 'Access-Control-Allow-Origin': '*' } }));
});
function recordGoogle(page) {
  const urls = [];
  page.on('request', request => {
    if (GOOGLE_HOST.test(new URL(request.url()).hostname)) urls.push(request.url());
  });
  return urls;
}

/** Every POST /api/consent the page makes, parsed. */
function recordConsentLog(page) {
  const bodies = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/consent') bodies.push(request.postDataJSON());
  });
  return bodies;
}

test.describe('first visit', () => {
  test('shows a labelled, non-modal banner with two identical choices and no way to dismiss it', async ({ page, axe }) => {
    await page.goto('/en/guides');
    const region = banner(page);
    await expect(region).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(region.getByRole('button', { name: /close|dismiss/i })).toHaveCount(0);
    const [reject, accept] = await Promise.all([
      region.getByRole('button', { name: 'Reject all' }).boundingBox(),
      region.getByRole('button', { name: 'Accept all' }).boundingBox(),
    ]);
    expect(reject.width).toBeCloseTo(accept.width, 0);
    expect(reject.height).toBeCloseTo(accept.height, 0);
    expect(await axe.scan({ include: '[data-consent-banner]' })).toEqual([]);

    // Not a trap: Tab walks on through the banner and out into the page.
    const seen = new Set();
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      seen.add(await page.evaluate(() => (document.activeElement.closest('[data-consent-banner]') ? 'banner' : 'page')));
    }
    expect([...seen].sort()).toEqual(['banner', 'page']);
  });

  test('"Reject all": the banner goes, focus lands on <main>, a status confirms, and nothing is sent', async ({ page, storage }) => {
    const sent = recordConsentLog(page);
    await page.goto('/en/guides');
    await banner(page).getByRole('button', { name: 'Reject all' }).click();
    await expect(banner(page)).toHaveCount(0);
    await expect(page.locator('main')).toBeFocused();
    await expect(page.getByRole('status').filter({ hasText: 'Your choices are saved' })).toBeVisible();
    expect(JSON.parse((await storage.dump())[CONSENT_KEY])).toMatchObject({ analytics: false, consentId: null });
    await page.reload();
    await expect(page.getByRole('main')).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
    expect(sent).toEqual([]);
  });

  test('"Accept all": one log request with the eight wire fields, and the banner stays gone on the next visit', async ({ page, api, storage }) => {
    await api.mock('/api/consent', { status: 204 });
    const sent = recordConsentLog(page);
    await page.goto('/en/guides');
    await banner(page).getByRole('button', { name: 'Accept all' }).click();
    await expect(banner(page)).toHaveCount(0);
    await expect.poll(() => sent.length).toBe(1);
    expect(Object.keys(sent[0]).sort()).toEqual(['action', 'analytics', 'build', 'consent_id', 'locale', 'source', 'text_sha256', 'version']);
    expect(sent[0]).toMatchObject({ action: 'grant', source: 'banner', analytics: true, locale: 'en', version: 1 });
    expect(sent[0].text_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.parse((await storage.dump())[CONSENT_KEY]).consentId).toBe(sent[0].consent_id);
    await expect.poll(async () => (await storage.dump())['ats-mini-consent-queue']).toBeUndefined();
    await page.reload();
    await expect(page.getByRole('main')).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
    expect(sent).toHaveLength(1);
  });
});

test.describe('analytics tag', () => {
  test('nothing goes to Google before "Accept all"; the tag loads after it, and a fragment or query never leaves the page', async ({ page }) => {
    const google = recordGoogle(page);
    await page.route('**/api/consent', route => route.fulfill({ status: 204 }));
    await page.goto('/en/guides');
    await expect(banner(page)).toBeVisible();
    await page.waitForTimeout(500);
    expect(google).toEqual([]);
    expect(await page.evaluate(() => document.querySelectorAll('script[src*="googletagmanager"]').length)).toBe(0);
    await banner(page).getByRole('button', { name: 'Accept all' }).click();
    await expect.poll(() => google.length).toBe(1);
    expect(google[0]).toBe('https://www.googletagmanager.com/gtag/js?id=G-TEST000000');
    // A full load of the guest page with a room fragment and a query.
    await page.goto('/en/remote?x=1#room123');
    await expect(page.getByRole('main')).toBeVisible();
    await page.waitForTimeout(500);
    expect(google.join('\n')).not.toMatch(/room123|x=1/);
    const layer = await page.evaluate(() => JSON.stringify((window.dataLayer ?? []).map(a => [...a])));
    expect(layer).not.toMatch(/room123|x=1/);
    expect(layer).toContain('page_view');
  });

  test('a click on an in-app link sends exactly one more page_view, with the new path only', async ({ page }) => {
    await page.route('**/api/consent', route => route.fulfill({ status: 204 }));
    await page.goto('/en/guides?utm=1');
    await banner(page).getByRole('button', { name: 'Accept all' }).click();
    const views = () => page.evaluate(() => (window.dataLayer ?? []).map(a => [...a]).filter(a => a[0] === 'event' && a[1] === 'page_view').map(a => a[2].page_location));
    await expect.poll(views).toHaveLength(1);
    await page.evaluate(() => { window.__noReload = true; });
    const link = page.locator('main a[href^="/en/guides/"]').first();
    const href = await link.getAttribute('href');
    await link.click();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    await expect.poll(views).toHaveLength(2);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.__noReload)).toBe(true); // a client-side navigation, not a load
    const seen = await views();
    expect(seen).toHaveLength(2);
    expect(new URL(seen[1]).pathname).toBe(href);
    expect(seen[1]).not.toMatch(/[?#]/);
  });

  test('"Reject all" sends nothing to Google, now or on the next page', async ({ page }) => {
    const google = recordGoogle(page);
    await page.route('**/api/consent', route => route.fulfill({ status: 204 }));
    await page.goto('/en/guides');
    await banner(page).getByRole('button', { name: 'Reject all' }).click();
    await page.goto('/en/remote#room123');
    await expect(page.getByRole('main')).toBeVisible();
    await page.waitForTimeout(500);
    expect(google).toEqual([]);
    expect(await page.evaluate(() => window.dataLayer)).toBeUndefined();
  });
});

test.describe('tab order', () => {
  // The skip link is the first stop of every page and the banner the next one
  // (the WCAG rule: "right after the skip link").
  for (const [name, path, skip] of [['a page with the site header', '/en/guides', 'Skip to content'], ['the bare guest page', '/en/remote', /Skip to/]]) {
    test(`${name}: skip link first, then the banner`, async ({ page }) => {
      await page.goto(path);
      await expect(banner(page)).toBeVisible();
      await page.keyboard.press('Tab');
      await expect(page.getByRole('link', { name: skip }).first()).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(banner(page).getByRole('button', { name: 'Cookie settings' })).toBeFocused();
      // And the banner is still the floating bar at the bottom, not stuck in the header.
      const box = await banner(page).boundingBox();
      expect(box.y + box.height).toBeGreaterThan(page.viewportSize().height / 2);
    });
  }
});

test.describe('the settings dialog', () => {
  test('opens from the banner on the title, closes with Escape back onto its opener, and saves what the switch shows', async ({ page, api, axe }) => {
    await api.mock('/api/consent', { status: 204 });
    const sent = recordConsentLog(page);
    await page.goto('/en/guides');
    const opener = banner(page).getByRole('button', { name: 'Cookie settings' });
    await opener.click();
    const modal = dialog(page);
    await expect(modal).toBeVisible();
    await expect(modal.getByRole('heading', { level: 2, name: 'Cookie settings' })).toBeFocused();
    await expect(modal.getByRole('switch', { name: 'Analytics' })).toHaveAttribute('aria-checked', 'false');
    await expect(modal.getByText('Marketing')).toHaveCount(0);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);

    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    await expect(opener).toBeFocused();
    expect(sent).toEqual([]);

    await opener.click();
    await modal.getByRole('switch', { name: 'Analytics' }).click();
    await modal.getByRole('button', { name: 'Show details: Necessary' }).click();
    await expect(modal.getByText('NEXT_LOCALE').filter({ visible: true }).first()).toBeVisible();
    await modal.getByRole('button', { name: 'Show details: Analytics' }).click();
    // The table (desktop) and the cards (phones) both carry it; CSS shows one.
    await expect(modal.getByText('Google Ireland Limited').filter({ visible: true }).first()).toBeVisible();
    await modal.getByRole('button', { name: 'Save my choices' }).click();
    await expect(modal).toBeHidden();
    await expect(banner(page)).toHaveCount(0);
    await expect(page.locator('main')).toBeFocused();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toMatchObject({ action: 'grant', source: 'dialog', analytics: true });
  });

  test('the footer link reopens it with the stored choice, and "Reject all" there withdraws it', async ({ page, api }) => {
    await api.mock('/api/consent', { status: 204 });
    const sent = recordConsentLog(page);
    await page.goto('/en/guides');
    await banner(page).getByRole('button', { name: 'Accept all' }).click();
    await expect.poll(() => sent.length).toBe(1);
    await page.getByRole('contentinfo').getByRole('button', { name: 'Cookie settings' }).click();
    const modal = dialog(page);
    await expect(modal.getByRole('switch', { name: 'Analytics' })).toHaveAttribute('aria-checked', 'true');
    await expect(modal.getByText(sent[0].consent_id)).toBeVisible();
    await modal.getByRole('button', { name: 'Reject all' }).click();
    await expect(modal).toBeHidden();
    await expect.poll(() => sent.length).toBe(2);
    expect(sent[1]).toMatchObject({ action: 'withdraw', source: 'dialog', analytics: false, consent_id: sent[0].consent_id });
  });
});

test.describe('layout', () => {
  test('while fixed it never covers the end of the page: the page gets padding equal to its height', async ({ page }) => {
    await page.goto('/en/guides');
    const region = banner(page);
    await expect(region).toBeVisible();
    const box = await region.boundingBox();
    const { position, padding, scrollPadding } = await page.evaluate(() => ({
      position: getComputedStyle(document.querySelector('[data-consent-banner]')).position,
      padding: parseFloat(getComputedStyle(document.body).paddingBottom),
      scrollPadding: parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom),
    }));
    expect(position).toBe('fixed');
    expect(padding).toBeCloseTo(box.height, 0);
    // The height is rounded up to a whole pixel; 1 px of tolerance for the fraction the box reports.
    expect(scrollPadding).toBeGreaterThan(box.height + 96 - 1);
    // Gone, and so is the space it asked for.
    await region.getByRole('button', { name: 'Reject all' }).click();
    await expect.poll(() => page.evaluate(() => parseFloat(getComputedStyle(document.body).paddingBottom))).toBe(0);
  });

  test('at 320 px wide (400 % zoom) it fits without sideways scroll and the choices stack', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('/en/guides');
    const region = banner(page);
    await expect(region).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const [reject, accept] = await Promise.all([
      region.getByRole('button', { name: 'Reject all' }).boundingBox(),
      region.getByRole('button', { name: 'Accept all' }).boundingBox(),
    ]);
    expect(accept.y).toBeGreaterThan(reject.y + reject.height - 1);
    expect(accept.x).toBeCloseTo(reject.x, 0);
  });

  test('under 480 px of height it is not fixed: it sits at the top of the content', async ({ page }) => {
    await page.setViewportSize({ width: Math.max(width(page), 800), height: 400 });
    await page.goto('/en/guides');
    await expect(banner(page)).toBeVisible();
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('[data-consent-banner]')).position)).toBe('static');
    expect(await page.evaluate(() => parseFloat(getComputedStyle(document.body).paddingBottom))).toBe(0);
  });
});

test.describe('where it appears', () => {
  test('after Welcome, not over it', async ({ page, storage }) => {
    test.skip(width(page) < 640, 'Welcome opens on the controller page; the phone layout is covered by the unit test');
    await storage.seed({ 'ats-mini-welcome-dismissed': null });
    await page.goto('/en');
    const welcome = page.getByRole('dialog', { name: 'Welcome to ATS Mini Controller' });
    await expect(welcome).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
    await welcome.getByRole('button', { name: /Get started/ }).click();
    await expect(banner(page)).toBeVisible();
  });

  test('on the bare guest page too, with its own way back to the settings and the privacy link in a new tab', async ({ page }) => {
    await page.goto('/en/remote');
    await expect(banner(page)).toBeVisible();
    await expect(banner(page).getByRole('link', { name: /Privacy policy/ })).toHaveAttribute('target', '_blank');
    await banner(page).getByRole('button', { name: 'Reject all' }).click();
    await expect(banner(page)).toHaveCount(0);
    await page.getByRole('contentinfo').getByRole('button', { name: 'Cookie settings' }).click();
    await expect(dialog(page)).toBeVisible();
  });
});
