import { expect, test } from '../../support/test.mjs';

// The redesign's content pages: the article frame (contents with scroll-spy,
// FAQ, previous / next), the guides hub's filter, resources' "Show all", the
// documents, the sponsors summary states and the 404 — and axe on each.

const desktop = page => page.viewportSize().width >= 1280;

async function settle(page) {
  await page.evaluate(() => Promise.all(document.getAnimations().map(a => a.finished.catch(() => {}))));
}

test.describe('content pages', () => {
  test('guide: the contents follow the reading, and a link jumps to its section', async ({ page }) => {
    test.skip(!desktop(page), 'the sticky contents card is desktop');
    await page.goto('/en/guides/installing-firmware');
    const toc = page.getByRole('navigation', { name: 'On this page' });
    await expect(toc.getByRole('link').first()).toHaveAttribute('aria-current', 'location');
    await toc.getByRole('link', { name: 'What goes where' }).click();
    await expect(page).toHaveURL(/#what-goes-where$/);
    await expect(toc.getByRole('link', { name: 'What goes where' })).toHaveAttribute('aria-current', 'location');
    await expect(page.getByRole('heading', { level: 2, name: 'What goes where' })).toBeInViewport();
  });

  test('guide: contents as a disclosure on smaller screens; FAQ opens; previous / next', async ({ page }) => {
    test.skip(desktop(page), 'tablet and phone');
    await page.goto('/en/guides/installing-firmware');
    const toggle = page.getByRole('button', { name: /^On this page · \d+ sections$/ });
    await toggle.click();
    await page.getByRole('navigation', { name: 'On this page' }).getByRole('link', { name: 'What goes where' }).click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const faq = page.locator('details').nth(1);
    await faq.locator('summary').click();
    await expect(faq).toHaveAttribute('open', '');
    await expect(page.getByRole('navigation', { name: 'More guides' }).getByRole('link', { name: /^Next/ })).toBeVisible();
  });

  test('guides hub: a topic shows all its guides, search narrows them', async ({ page }) => {
    await page.goto('/en/guides');
    await page.getByRole('radio', { name: 'Tuning' }).click();
    await expect(page.getByRole('main').getByRole('heading', { level: 2 })).toHaveText(['Tuning']);
    await page.getByRole('searchbox', { name: 'Search the guides' }).fill('bluetooth');
    await expect(page.getByRole('status').filter({ hasText: /shown/ })).toHaveText(/\d+ guides? shown/);
    await page.getByRole('link', { name: /Connecting your ATS Mini/ }).click();
    await expect(page).toHaveURL(/\/en\/guides\/connecting-usb-bluetooth$/);
  });

  test('resources: three links per section until "Show all"', async ({ page }) => {
    await page.goto('/en/resources');
    const section = page.getByRole('region', { name: /Broadcast schedules/ });
    const cards = section.locator('li');
    const total = await cards.count();
    await expect(cards.filter({ visible: true })).toHaveCount(3);
    await section.getByRole('button', { name: `Show all ${total}` }).click();
    await expect(cards.filter({ visible: true })).toHaveCount(total);
    await expect(section.getByRole('link', { name: /EiBi Shortwave Schedules.*opens in a new tab/ })).toHaveAttribute('target', '_blank');
  });

  test('sponsors: loading, then the summary; empty; unavailable', async ({ page, api, consoleGuard }) => {
    const today = new Date().toISOString().slice(0, 10);
    const gate = await api.gate('/api/sponsors', route => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ windowDays: 30, count: 1, totals: [{ currency: 'USD', amountCents: 500 }], payments: [{ date: today, amountCents: 500, currency: 'USD' }] }),
    }));
    await page.goto('/en/sponsors');
    const card = page.getByRole('region', { name: 'Last 30 days' });
    await expect(card).toHaveAttribute('aria-busy', 'true');
    await gate.release();
    await expect(card).toHaveAttribute('aria-busy', 'false');
    await expect(card.getByRole('definition').first()).toHaveText('$5');
    await expect(card.getByRole('img', { name: /Support per day/ })).toBeVisible();

    await api.mock('/api/sponsors', { json: { windowDays: 30, count: 0, totals: [], payments: [] } });
    await page.reload();
    await expect(card.getByText(/No support in the last 30 days yet/)).toBeVisible();

    consoleGuard.allow(/status of 503/);
    await api.mock('/api/sponsors', { status: 503 });
    await page.reload();
    await expect(card.getByRole('status')).toHaveText(/unavailable right now/);
  });

  test('a missing page says so and offers three ways on', async ({ page, consoleGuard }) => {
    consoleGuard.allow(/status of 404/);
    await page.goto('/en/no-such-page');
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open the controller' })).toHaveAttribute('href', '/en');
    const popular = page.getByRole('navigation', { name: 'Popular pages' });
    await expect(popular.getByRole('link', { name: 'Firmware installer' })).toHaveAttribute('href', '/en/firmware');
    // The design's phone frame lists three of the four.
    await expect(popular.getByRole('link')).toHaveCount(page.viewportSize().width < 640 ? 3 : 4);
    await page.getByRole('button', { name: 'Search the site' }).click();
    await expect(page.getByRole('dialog', { name: 'Search' })).toBeVisible();
  });

  for (const path of ['/en/guides', '/en/guides/installing-firmware', '/en/resources', '/en/about', '/en/privacy-policy', '/en/support', '/en/gear', '/en/gear/antennas']) {
    test(`no axe violations: ${path}`, async ({ page, axe }) => {
      await page.goto(path);
      await expect(page.getByRole('main')).toBeVisible();
      await settle(page);
      expect(await axe.scan({ include: 'main' })).toEqual([]);
    });
  }
});
