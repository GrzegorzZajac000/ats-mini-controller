import { expect, test } from '../../support/test.mjs';
import { pair } from '../../support/sdr.mjs';
import { boxOf, drag } from '../../support/touch.mjs';

// A vertical touch swipe on a VFO digit changes that digit,
// one step per 24 px, and the page does not scroll under the finger (the
// digits are `touch-action: pan-x`). Real touch input through CDP
// (e2e/support/touch.mjs), so Chromium decides the scrolling, not the app.

test('a swipe 50 px up on the 10 kHz digit tunes VFO A up 20 kHz and the page stays put', async ({ page, rtlsdr }) => {
  void rtlsdr; // the fixture installs the fake stick before the first load
  test.setTimeout(60_000);
  await page.goto('/en');
  await pair(page);
  const spin = page.getByRole('spinbutton', { name: 'VFO A frequency' });
  const startHz = Number(await spin.getAttribute('aria-valuenow'));
  // Ten digits, the leading zero kept: 145.5 MHz reads 0145.500.000.
  await expect(spin.locator('[data-digit]')).toHaveCount(10);
  await expect(spin.locator('[data-digit="9"]')).toHaveAttribute('data-lead', '');
  const digit = spin.locator('[data-digit="4"]'); // 10 kHz
  await digit.scrollIntoViewIfNeeded();
  // A scroll must be possible, or "the page stayed put" would prove nothing:
  // a finger moving up scrolls the page down.
  const room = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight - window.scrollY);
  expect(room, 'the page has room to scroll down').toBeGreaterThan(100);
  const scrollBefore = await page.evaluate(() => window.scrollY);

  const box = await boxOf(digit);
  await drag(page, { x: box.x, y: box.y }, { x: box.x, y: box.y - 50 });

  await expect(spin).toHaveAttribute('aria-valuenow', String(startHz + 20_000));
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
  // Announced once, at the end: the digit it moved, with its new value.
  const digitNow = String(startHz + 20_000).at(-5);
  await expect(page.getByText(`${digitNow}, 10 kHz digit`)).toBeAttached();
});
