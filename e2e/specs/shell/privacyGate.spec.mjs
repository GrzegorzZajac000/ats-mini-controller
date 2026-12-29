import { expect, test } from '../../support/test.mjs';

// The promise, end to end: without an analytics consent nothing leaves the
// page by itself. Telemetry = Google hosts, Cloudflare Web Analytics and
// /api/client-error. /api/consent is not sent on an undecided page or on a
// first refusal either. Requests are recorded from the page's own `request`
// event (it fires whatever the routes do), then aborted, so the check does not
// depend on a mock being in place.

test.use({ consentState: 'none' });

const isTelemetry = url => /google-analytics|googletagmanager|cloudflareinsights|\/api\/client-error|\/api\/consent/.test(url);
const banner = page => page.getByRole('region', { name: 'Cookies and your privacy' });

const PAGES = [
  ['/en/guides', /guides/i],
  ['/en/gear', /gear/i],
  ['/en/remote#room123', null],
];

for (const scenario of ['undecided', 'rejected']) {
  test(`${scenario}: nothing leaves automatically, even on errors`, async ({ page, context, consoleGuard }) => {
    consoleGuard.allow(/boom/);
    const seen = [];
    const errors = [];
    page.on('request', request => { if (isTelemetry(request.url())) seen.push(request.url()); });
    page.on('pageerror', error => errors.push(error.message));
    await context.route('**/*', route => (isTelemetry(route.request().url()) ? route.abort() : route.fallback()));

    await page.goto('/en');
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    await expect(banner(page)).toBeVisible();
    if (scenario === 'rejected') {
      await banner(page).getByRole('button', { name: 'Reject all' }).click();
      await expect(banner(page)).toBeHidden();
    }
    for (const [path, heading] of PAGES) {
      await page.goto(path);
      const h1 = page.getByRole('heading', { level: 1 }).first();
      await expect(h1).toBeVisible();
      if (heading) await expect(h1).toHaveText(heading);
    }
    await page.goto('/en');
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();

    // An event the app would track (opening search): without consent it must not
    // reach the dataLayer either. No tag is loaded, so a request alone would not show it.
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');

    await page.evaluate(() => {
      setTimeout(() => { throw new Error('boom'); }, 0);
      setTimeout(() => { Promise.reject(new Error('boom2')); }, 0);
    });
    // The errors really fired in the page: otherwise "nothing was sent" proves nothing.
    await expect.poll(() => errors.filter(m => /^boom2?$/.test(m)).length).toBeGreaterThanOrEqual(2);
    await page.waitForTimeout(500);

    expect(seen).toEqual([]);
    expect(await page.evaluate(() => window.dataLayer ?? null)).toBeNull();
    const cookies = await context.cookies();
    expect(cookies.filter(c => c.name.startsWith('_ga'))).toEqual([]);
  });
}

test('after consent the tag loads and never carries the room fragment', async ({ page, context, api }) => {
  await api.mock('/api/consent', { status: 204 });
  const seen = [];
  await context.route(/google-analytics|googletagmanager/, route => {
    seen.push(route.request().url() + ' ' + (route.request().postData() ?? ''));
    // The tag loads as a CORS script: answer like Google, or Chromium logs a CORS error.
    return route.fulfill({ status: 204, body: '', headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  await page.goto('/en');
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await banner(page).getByRole('button', { name: 'Accept all' }).click();
  await page.goto('/en/remote#room123');
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await page.waitForTimeout(500);
  // The route above answers the loader with an empty body, so no hit is ever
  // sent here: the loader URL is the only request. What a real tag would send
  // comes from the commands it would read, so those are checked as well.
  await expect.poll(() => seen.filter(s => /googletagmanager\.com\/gtag\/js/.test(s)).length).toBeGreaterThan(0);
  expect(seen.join('\n')).not.toContain('room123');
  const queued = await page.evaluate(() => JSON.stringify((window.dataLayer ?? []).map(entry => Array.from(entry))));
  // Not an empty queue that would pass anything: the config and the page view are there.
  expect(queued).toContain('"config"');
  expect(queued).toContain('page_view');
  expect(queued).toContain('/en/remote');
  expect(queued).not.toContain('room123');
});
