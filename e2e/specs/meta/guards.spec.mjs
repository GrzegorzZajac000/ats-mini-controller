import { expect, test } from '../../support/test.mjs';

// The fixtures in e2e/support/test.mjs are what make "0 failed" mean
// something: a page error or an unmocked API call must fail the test even when
// every assertion in it passed. These tests are expected to fail (test.fail),
// so Playwright reports an error only if a guard stopped working.

test.describe('fixture guards', () => {
  test('an uncaught page error fails the test', async ({ page }) => {
    test.fail();
    await page.goto('/en');
    await page.evaluate(() => setTimeout(() => { throw new Error('boom from e2e guard test'); }, 0));
    await expect(page.getByRole('main')).toBeVisible();
    await page.evaluate(() => new Promise(r => setTimeout(r, 50)));
  });

  test('console.error fails the test', async ({ page }) => {
    test.fail();
    await page.goto('/en');
    await page.evaluate(() => console.error('e2e guard test'));
  });

  test('an allowed console error does not', async ({ page, consoleGuard }) => {
    consoleGuard.allow(/expected by this test/);
    await page.goto('/en');
    await page.evaluate(() => console.error('expected by this test'));
  });

  test('an /api request the spec did not mock fails the test', async ({ page }) => {
    test.fail();
    await page.goto('/en');
    await page.evaluate(() => fetch('/api/solar').catch(() => {}));
  });

  test('a mocked /api request does not', async ({ page, api }) => {
    await api.mock('/api/solar', { json: { ok: true } });
    await page.goto('/en');
    const body = await page.evaluate(() => fetch('/api/solar').then(r => r.json()));
    expect(body).toEqual({ ok: true });
  });

  test('a request to an external host is blocked and fails the test', async ({ page, network }) => {
    test.fail();
    await page.goto('/en');
    const failed = await page.evaluate(() => fetch('https://example.com/').then(() => false, () => true));
    expect(failed).toBe(true);
    expect(network.blocked).toContain('https://example.com/');
  });

  test('an external host the spec routes itself does not', async ({ page, context }) => {
    await context.route('https://example.com/**', route => route.fulfill({ status: 200, body: 'hi', headers: { 'access-control-allow-origin': '*' } }));
    await page.goto('/en');
    expect(await page.evaluate(() => fetch('https://example.com/x').then(r => r.text()))).toBe('hi');
  });

  test('a failed same-origin asset is still reported', async ({ page }) => {
    test.fail();
    await page.goto('/en');
    await page.evaluate(() => new Promise(resolve => {
      const img = new Image();
      img.onerror = resolve;
      img.src = '/definitely-missing.png';
    }));
  });

  test('api.gate holds a request until released', async ({ page, api }) => {
    const gate = await api.gate('/api/weather', route => route.fulfill({ status: 200, body: '{}' }));
    await page.goto('/en');
    const pending = page.evaluate(() => fetch('/api/weather?lat=1&lon=2').then(r => r.status));
    await expect.poll(() => gate.pending).toBe(1);
    await gate.release();
    expect(await pending).toBe(200);
  });
});
