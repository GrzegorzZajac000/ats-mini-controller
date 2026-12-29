import { expect, test } from '../../support/test.mjs';

// Automatic technical error reports, read where they leave the page: the
// request to /api/client-error. Without an analytics consent there is none.

const THROW = "setTimeout(() => { throw new TypeError('e2e boom'); }, 0)";

// gtag.js loads as a CORS script (crossorigin="anonymous"), so the stub must
// answer with Access-Control-Allow-Origin like Google does, or Chromium logs
// a CORS error that the console guard counts.
const GTAG_STUB = { contentType: 'text/javascript', body: '', headers: { 'Access-Control-Allow-Origin': '*' } };

test.beforeEach(async ({ context, consoleGuard }) => {
  consoleGuard.allow(/e2e boom/);
  await context.route('https://www.googletagmanager.com/**', route => route.fulfill(GTAG_STUB));
});

const appErrors = page => page.evaluate(() => (window.dataLayer ?? [])
  .map(entry => Array.from(entry))
  .filter(entry => entry[0] === 'event' && entry[1] === 'app_error')
  .map(entry => entry[2]));

function recordReports(page) {
  const bodies = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/client-error') bodies.push(request.postDataJSON());
  });
  return bodies;
}

test.describe('consent refused', () => {
  test.use({ consentState: 'refused' });
  test('an uncaught error and an unhandled rejection send no request and write no dataLayer entry', async ({ page }) => {
    const reports = recordReports(page);
    await page.goto('/en');
    await page.evaluate(THROW);
    await page.evaluate("setTimeout(() => { Promise.reject(new Error('e2e boom rejection')); }, 0)");
    await page.waitForTimeout(500);
    expect(reports).toEqual([]);
    expect(await page.evaluate(() => window.dataLayer ?? null)).toBeNull();
  });
});

test.describe('consent given', () => {
  test.use({ consentState: 'none' });
  test('one error gives one report, and the room fragment is not in it', async ({ page, api }) => {
    await api.mock('/api/consent', { status: 204 });
    await api.mock('/api/client-error', { status: 204 });
    const reports = recordReports(page);
    await page.goto('/en');
    await page.getByRole('region', { name: 'Cookies and your privacy' }).getByRole('button', { name: 'Accept all' }).click();
    await page.evaluate(() => { window.location.hash = 'room123'; });
    await page.evaluate(THROW);
    await expect.poll(() => reports.length).toBe(1);
    // `source`: fixed words only (src/reporting/errorSource.js), the same in GA4.
    expect(reports[0]).toMatchObject({ kind: 'error', code: 'TypeError', source: expect.stringMatching(/^other\.[a-z_]+\.ats\.none$/) });
    expect(JSON.stringify(reports[0])).not.toContain('room123');
    const ga = await appErrors(page);
    expect(ga.map(params => params.error_source)).toContain(reports[0].source);
  });

  test('a ResizeObserver loop is a GA4 count only, and a real error after it is still reported', async ({ page, api }) => {
    await api.mock('/api/consent', { status: 204 });
    await api.mock('/api/client-error', { status: 204 });
    const reports = recordReports(page);
    await page.goto('/en');
    await page.getByRole('region', { name: 'Cookies and your privacy' }).getByRole('button', { name: 'Accept all' }).click();
    // What Chromium fires for a ResizeObserver loop: an ErrorEvent with no error object.
    await page.evaluate(() => {
      for (let i = 0; i < 12; i++) {
        window.dispatchEvent(new ErrorEvent('error', { message: 'ResizeObserver loop completed with undelivered notifications.', filename: window.location.href }));
      }
    });
    await page.evaluate(THROW);
    await expect.poll(() => reports.length).toBe(1);
    expect(reports[0]).toMatchObject({ kind: 'error', code: 'TypeError' });
    const sources = (await appErrors(page)).map(params => params.error_source);
    expect(sources).toContain('resize_observer.page.ats.none');
    expect(sources.filter(source => source.startsWith('resize_observer.'))).toHaveLength(1);
    await page.waitForTimeout(300);
    expect(reports).toHaveLength(1);
  });
});
