// "Share in recently heard": from a station Seek found and from the radio
// display. Nothing goes out before the first-time dialog is answered.
import { expect, scanAxe, test } from '../../support/test.mjs';

const NAME = 'Share in recently heard';
const display = page => page.getByRole('region', { name: 'Radio display' });
const dialogOf = page => page.getByRole('dialog', { name: NAME });
const noSideways = page => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

async function connect(page) {
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(display(page)).toContainText('103.90 MHz');
}
// The fake radio hears 9420 kHz at RSSI 38, SNR 15.
async function goTo9420(page) {
  await page.evaluate(() => { window.location.hash = ''; });
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('combobox').fill('9420');
  await page.getByRole('option', { name: /9420/ }).first().click();
  await expect(display(page)).toContainText('9420', { timeout: 20_000 });
}
async function mockFeed(page) {
  const posts = [];
  await page.context().route('**/api/heard', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: [] });
    posts.push(route.request().postDataJSON());
    return route.fulfill({ status: 201 });
  });
  return posts;
}

test('no button on FM; on short wave the first press asks, then publishes once', async ({ page }, testInfo) => {
  const posts = await mockFeed(page);
  if (page.viewportSize().width < 640) await page.setViewportSize({ width: 320, height: 800 });
  await connect(page);
  await expect(page.getByRole('button', { name: NAME })).toHaveCount(0);
  await goTo9420(page);
  const share = display(page).getByRole('button', { name: NAME });
  await expect(share).toBeVisible();
  await expect(share).not.toHaveAttribute('aria-disabled', 'true', { timeout: 10_000 });
  expect(await noSideways(page)).toBe(true);
  await display(page).screenshot({ path: testInfo.outputPath('display.png') });

  await share.click();
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Detect my location' })).toBeVisible();
  expect((await scanAxe(page)).map(v => v.id)).toEqual([]);
  expect(await noSideways(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('dialog.png') });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(share).toBeFocused();
  expect(posts).toEqual([]);

  await share.click();
  await dialog.getByLabel('Latitude').fill('52.23');
  await dialog.getByLabel('Longitude').fill('21.01');
  await dialog.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page.getByText('Shared in recently heard.')).toBeVisible();
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ freqHz: 9420000, mode: 'AM', rssi: 38, snr: 15, grid6: 'KO02mf' });

  await share.click();
  await expect(page.getByText('You shared this station within the last hour.')).toBeVisible();
  expect(posts).toHaveLength(1);
});

test('a weak signal keeps the button in place, disabled with its reason', async ({ page, radio }) => {
  await connect(page);
  await goTo9420(page);
  await radio.set({ stations: [] });
  const share = display(page).getByRole('button', { name: NAME });
  await expect(share).toHaveAttribute('aria-disabled', 'true', { timeout: 10_000 });
  await expect(share).toHaveAccessibleDescription('The signal is too weak to share.');
});

test('a station Seek found on short wave can be shared from its dialog', async ({ page, radio, isMobile }, testInfo) => {
  test.skip(isMobile, 'the tool menu differs; the dialog is the same');
  const posts = await mockFeed(page);
  await page.addInitScript(() => {
    localStorage.setItem('ats-mini-location', JSON.stringify({ latitude: 52.23, longitude: 21.01 }));
    localStorage.setItem('ats-mini-heard-share-seen', '1');
  });
  await connect(page);
  await goTo9420(page);
  await radio.set({ stations: Array.from({ length: 10 }, (_, i) => ({ hz: 9421000 + i * 1000, rssi: 33, snr: 12 })) });
  await page.getByRole('button', { name: 'Radio tools' }).click();
  await page.getByRole('button', { name: /^Seek station/ }).click();
  const seek = page.getByRole('dialog', { name: 'Seek station' });
  await expect(seek.getByRole('button', { name: NAME })).toHaveCount(0);
  await seek.getByRole('button', { name: 'Seek up' }).click();
  const share = seek.getByRole('button', { name: NAME });
  await expect(share).toBeVisible({ timeout: 15_000 });
  expect((await scanAxe(page)).map(v => v.id)).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('seek.png') });
  await share.click();
  await expect(page.getByText('Shared in recently heard.')).toBeVisible();
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ mode: 'AM', rssi: 33, snr: 12 });
});
