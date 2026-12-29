// "Share reception": the picture made of the radio's screen or a logbook
// entry, the ways to send it, and the demo that shares nothing.
import { expect, scanAxe, test } from '../../support/test.mjs';

const dialogOf = page => page.getByRole('dialog', { name: 'Share reception' });

async function connect(page) {
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
}
const imageSize = image => image.evaluate(el => [el.naturalWidth, el.naturalHeight]);
const noSideways = page => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test('a capture becomes a captioned picture, from the display and from the gallery', async ({ page }, testInfo) => {
  await connect(page);
  const display = page.getByRole('region', { name: 'Radio display' });
  await page.getByRole('button', { name: 'Capture' }).click();
  await expect(display.getByRole('img', { name: /^Radio screen: 103\.90 MHz/ })).toBeVisible();
  // The caption comes with the first status frame after the capture.
  await page.waitForTimeout(2500);
  await display.getByRole('button', { name: 'Share the screen' }).click();
  const dialog = dialogOf(page);
  const picture = dialog.getByRole('img', { name: /^Radio screen, .*103.* · FM, .* UTC, atsminiradio\.com$/ });
  await expect(picture).toBeVisible();
  expect(await imageSize(picture)).toEqual([1080, 720]);
  expect((await scanAxe(page)).map(v => v.id)).toEqual([]);
  expect(await noSideways(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('share.png') });

  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download PNG' }).click();
  expect((await download).suggestedFilename()).toMatch(/^ats-mini-103900kHz-FM-\d{8}-\d{4}Z\.png$/);
  await expect(dialog.getByText('Image downloaded.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(display.getByRole('button', { name: 'Share the screen' })).toBeFocused();

  await display.getByRole('button', { name: /^Screenshot gallery/ }).click();
  const gallery = page.getByRole('dialog', { name: 'Screenshot gallery' });
  await gallery.getByRole('button', { name: /^Share screenshot taken at/ }).first().click();
  await expect(dialogOf(page).getByRole('img', { name: /103.* · FM/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(gallery).toBeVisible();
});

test('a logbook entry becomes a card, and the row still fits a small phone', async ({ page }, testInfo) => {
  if (page.viewportSize().width < 640) await page.setViewportSize({ width: 320, height: 700 });
  await connect(page);
  await page.keyboard.press('h');
  await page.evaluate(() => document.activeElement?.blur());
  // The new share button must not push the controller sideways either.
  expect(await noSideways(page)).toBe(true);
  expect(await page.evaluate(() => [...document.querySelectorAll('main button')].filter(b => b.getBoundingClientRect().right > window.innerWidth).length)).toBe(0);
  await page.screenshot({ path: testInfo.outputPath('controller.png') });
  const create = page.getByRole('button', { name: /^Create an image of 103/ });
  if (page.viewportSize().width < 640) {
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('dialog', { name: 'More' }).getByRole('button', { name: 'Logbook' }).click();
  } else {
    await page.getByRole('region', { name: 'Radio status' }).getByRole('button', { name: 'Logbook' }).click();
  }
  await expect(create).toBeVisible();
  const row = page.getByRole('listitem').filter({ has: create });
  const clipped = await row.evaluate(el => {
    const box = el.getBoundingClientRect();
    return [...el.querySelectorAll('button')].filter(b => b.getBoundingClientRect().right > Math.min(box.right, window.innerWidth) + 0.5).map(b => b.getAttribute('aria-label'));
  });
  expect(clipped).toEqual([]);
  // Nothing in the log makes its panel scroll sideways.
  expect(await page.getByRole('button', { name: 'Export' }).evaluate(el => el.getBoundingClientRect().right <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('row.png') });
  await create.click();
  await expect(dialogOf(page).getByRole('img', { name: /^Reception, .*103.*FM.*RSSI/ })).toBeVisible();
  expect(await noSideways(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('card.png') });
});

test('the demo shares nothing', async ({ page }) => {
  await page.goto('/en');
  await page.getByRole('button', { name: 'Try it without a radio' }).click();
  const share = page.getByRole('button', { name: 'Share the screen' });
  await expect(share).toHaveAttribute('aria-disabled', 'true');
  await share.click({ force: true });
  await expect(page.getByRole('status').filter({ hasText: 'Needs a real radio' })).toBeVisible();
  await expect(dialogOf(page)).toBeHidden();
});
