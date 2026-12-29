import { expect, test } from '../../support/test.mjs';

// "Try it without a radio": the app on a simulated radio (src/demo), in a
// browser that may have no way to connect to a real one.

const banner = page => page.locator('[data-demo-banner]');
const display = page => page.getByRole('region', { name: 'Radio display' });
const tryDemo = page => page.locator('[data-connect-card] [data-track="try-demo"]');

async function startDemo(page, path = '/en') {
  await page.goto(path);
  await tryDemo(page).click();
  await expect(banner(page).getByRole('button')).toBeVisible();
}

test('starts, says it is a demo, tunes, and gives way to the Connect card with focus', async ({ page, axe }) => {
  await startDemo(page);
  await expect(banner(page)).toBeFocused();
  await expect(display(page)).toContainText('100.60 MHz');
  expect(await axe.scan({ include: '[data-demo-banner]' })).toEqual([]);

  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('ArrowRight');
  await expect(display(page)).toContainText('100.70 MHz');

  await banner(page).getByRole('button', { name: 'Connect my radio' }).click();
  await expect(page.getByRole('heading', { name: 'Connect your ATS Mini' })).toBeFocused();
  await expect(banner(page)).toHaveCount(0);
  expect(await page.evaluate(() => Object.keys(localStorage).filter(k => /recent|firmware|transport/.test(k)))).toEqual([]);
});

test('“Buy one” leads to the radios; the demo goes on there, and ends at the installer', async ({ page }) => {
  await startDemo(page);
  const buy = banner(page).getByRole('link', { name: 'No radio yet? Buy one' });
  await expect(buy).toHaveAttribute('href', '/en/gear/ats-mini-radio');
  await buy.click();
  await expect(page).toHaveURL(/\/en\/gear\/ats-mini-radio$/);
  await expect(page.locator('#radio-dock')).toBeVisible();
  await page.evaluate(() => document.querySelector('a[href="/en/firmware"]').click());
  await expect(page).toHaveURL(/\/en\/firmware$/);
  await page.evaluate(() => [...document.querySelectorAll('a[href="/en"]')].at(0).click());
  await expect(tryDemo(page)).toBeVisible();
});

test('memory: the demo slots are listed', async ({ page, isMobile }) => {
  await startDemo(page);
  if (isMobile) await page.getByRole('button', { name: 'Memory' }).last().click();
  await expect(page.getByText('Demo 31 m').first()).toBeVisible();
});

test('the logbook, the decoder and sharing say they need a real radio', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the tools menu is the desktop way in');
  await startDemo(page);
  await expect(display(page)).toContainText('100.60 MHz');
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('h');
  await expect(page.getByText('Needs a real radio').filter({ visible: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Radio tools' }).click();
  await expect(page.getByRole('button', { name: /^Signal decoder|decoder/i }).first()).toHaveAttribute('aria-disabled', 'true');
});

test('from Welcome on a first visit: the dialog closes and focus goes to the demo', async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem('ats-mini-welcome-dismissed'));
  await page.goto('/en');
  await page.locator('dialog[open] [data-track="try-demo"]').click();
  await expect(banner(page)).toBeFocused();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
});

test('Seek finds a station and the scanner sweeps the band', async ({ page, api, isMobile }) => {
  await api.mock('/api/pota', { json: { spots: [] } });
  await api.mock('/api/dxc', { json: { spots: [] } });
  test.skip(isMobile, 'the tools menu is the desktop way in');
  test.setTimeout(60_000);
  await startDemo(page);
  await expect(display(page)).toContainText('100.60 MHz');
  const open = async name => {
    await page.getByRole('button', { name: 'Radio tools' }).click();
    await page.getByRole('button', { name }).click();
  };
  await open(/^Seek station/);
  const seek = page.getByRole('dialog', { name: 'Seek station' });
  await seek.getByRole('button', { name: 'Seek up' }).click();
  await expect(seek.getByText(/^Station: /).first()).toBeVisible({ timeout: 25_000 });
  await page.keyboard.press('Escape');

  await open(/^Spectrum scanner/);
  const scanner = page.getByRole('dialog', { name: 'Scanner' });
  await scanner.getByRole('combobox', { name: 'Band', exact: true }).selectOption('31M');
  await scanner.getByRole('button', { name: 'Start scan' }).click();
  await expect(scanner.getByText('No sweep yet')).toHaveCount(0);
  await expect(scanner.getByRole('button', { name: /Stop|Cancel/ }).first()).toBeVisible();
  // The sweep really moves the radio: into the band, then on through it.
  await expect(display(page)).toContainText(/9 ?\d{3}/, { timeout: 15_000 });
  const first = await display(page).textContent();
  await expect.poll(() => display(page).textContent(), { timeout: 10_000 }).not.toBe(first);
});

test('a memory slot recalls its frequency', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the list is beside the radio on desktop');
  await startDemo(page);
  await expect(display(page)).toContainText('100.60 MHz');
  const row = page.getByRole('listitem').filter({ hasText: 'Demo 31 m' }).first();
  await row.getByRole('button').first().click();
  await expect(display(page)).toContainText(/9 ?580/, { timeout: 15_000 });
});

test('a link to #demo points at the button and starts nothing', async ({ page }) => {
  await page.goto('/en#demo');
  await expect(tryDemo(page)).toBeInViewport();
  await page.waitForTimeout(500);
  await expect(banner(page)).toHaveCount(0);
});

test('the page as served does not draw the demo as the main button', async ({ request }) => {
  const html = await (await request.get('/en')).text();
  const button = html.match(/<button[^>]*data-track="try-demo"[^>]*>/g).at(-1);
  expect(button).toContain('_secondary');
});

test.describe('a browser with neither Web Serial nor Web Bluetooth', () => {
  test.use({ radioScenario: 'unsupported' });
  test('has the demo, and an End button instead of Connect', async ({ page }) => {
    await startDemo(page);
    await banner(page).getByRole('button', { name: 'End demo' }).click();
    await expect(page.getByRole('heading', { name: 'Connect your ATS Mini' })).toBeFocused();
  });
});

for (const locale of ['en', 'pl', 'de', 'it']) {
  test(`fits 320 px (${locale})`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await startDemo(page, `/${locale}`);
    const cut = await banner(page).evaluate(el => [el, ...el.querySelectorAll('*')].filter(n => {
      const r = n.getBoundingClientRect();
      return r.width && (r.left < -0.5 || r.right > 320.5 || n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).display !== 'inline');
    }).map(n => n.outerHTML.slice(0, 120)));
    expect(cut).toEqual([]);
  });
}
