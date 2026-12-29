import { expect, test } from '../../support/test.mjs';

// A failed RTL-SDR connect, read where it leaves the app. With
// analytics consent: the dataLayer and /api/client-error get the family, the
// tuner/chip/vid_pid and the connect CODE, with the browser's error class
// under it (the fake's refused open is a NetworkError, so
// `winusb-NetworkError`). Without: nothing, and "Send a report" still works
// with the stick in its preview (the card's code only). A closed picker: no
// report button; with consent a `cancelled` result, and a picker the browser
// refused (no user gesture) an error `picker-SecurityError`. The
// fake stick's serial is 00000001 (default scenario, see fakeRtlsdr.mjs); it
// must appear nowhere.

test.use({ rtlsdrScenario: 'openFail' });

const dialog = page => page.getByRole('dialog', { name: 'Send a report' });
const previewOf = async page => JSON.parse(await dialog(page).getByRole('region', { name: 'Content of the report' }).textContent());
const events = page => page.evaluate(() => (window.dataLayer ?? [])
  .map(a => [...a]).filter(a => a[0] === 'event' && a[1] !== 'page_view').map(([, name, params]) => ({ name, ...params })));

const onWindows = page => page.addInitScript(() => {
  Object.defineProperty(navigator, 'userAgentData', { configurable: true, get: () => ({ platform: 'Windows', mobile: false, brands: [] }) });
});

function record(page) {
  const seen = { reports: [], clientErrors: [], google: [] };
  page.on('request', request => {
    const { pathname } = new URL(request.url());
    if (pathname === '/api/report') seen.reports.push(request.postDataJSON());
    if (pathname === '/api/client-error') seen.clientErrors.push(request.postDataJSON());
    if (/google/.test(request.url())) seen.google.push(request.url());
  });
  return seen;
}

test.describe('with analytics consent', () => {
  test.use({ consentState: 'none' });

  test('a failed connect: GA4 and client-error get the code and the stick, never the serial or the detail', async ({ page, context, api, rtlsdr }) => {
    void rtlsdr; // arms the fake stick and the RTL-SDR family
    await api.mock('/api/consent', { status: 204 });
    await api.mock('/api/client-error', { status: 204 });
    await context.route('https://www.googletagmanager.com/**', route => route.fulfill({ contentType: 'text/javascript', body: '', headers: { 'Access-Control-Allow-Origin': '*' } }));
    const seen = record(page);
    await onWindows(page);
    await page.goto('/en');
    await page.getByRole('region', { name: 'Cookies and your privacy' }).getByRole('button', { name: 'Accept all' }).click();
    await page.getByTestId('sdr-connect').getByRole('button', { name: 'Choose your receiver' }).click();
    await expect(page.getByTestId('sdr-error-winusb')).toBeVisible({ timeout: 15_000 });

    await expect.poll(async () => (await events(page)).some(e => e.name === 'device_connect_result')).toBe(true);
    const all = await events(page);
    expect(all.find(e => e.name === 'device_connect_start')).toMatchObject({ family: 'rtlsdr', transport: 'usb' });
    const result = all.find(e => e.name === 'device_connect_result');
    expect(result).toMatchObject({ family: 'rtlsdr', transport: 'usb', result: 'error', error_code: 'winusb-NetworkError', chip: 'RTL2832U' });
    expect(result.vid_pid).toMatch(/^usb:\d+:\d+$/);
    await expect.poll(() => seen.clientErrors.length).toBe(1);
    expect(seen.clientErrors[0]).toMatchObject({ kind: 'connection', code: 'winusb-NetworkError', family: 'rtlsdr', transport: 'usb', vid_pid: result.vid_pid });
    const everything = JSON.stringify([all, seen.clientErrors]);
    expect(everything).not.toContain('00000001');
    expect(everything).not.toMatch(/busy|Unable to open/);
  });
});

test.describe('consent refused', () => {
  test('nothing leaves; "Send a report" works, shows the stick, and focus returns to the button', async ({ page, api, axe, rtlsdr }) => {
    void rtlsdr;
    await api.mock('/api/report', { status: 204 });
    const seen = record(page);
    await onWindows(page);
    await page.goto('/en');
    await page.getByTestId('sdr-connect').getByRole('button', { name: 'Choose your receiver' }).click();
    const banner = page.getByTestId('sdr-error-winusb');
    await expect(banner).toBeVisible({ timeout: 15_000 });
    expect(await page.evaluate(() => window.dataLayer ?? null)).toBeNull();
    expect(seen.clientErrors).toEqual([]);

    const trigger = banner.getByRole('button', { name: 'Send a report' });
    await trigger.click();
    await expect(dialog(page)).toBeVisible();
    const shown = await previewOf(page);
    expect(shown).toMatchObject({ source: 'connect_failed', family: 'rtlsdr', transport: 'usb', chip: 'RTL2832U', error_code: 'winusb' });
    expect(shown.vid_pid).toMatch(/^usb:\d+:\d+$/);
    expect(shown).not.toHaveProperty('firmware');
    expect(shown.log_text).toContain('SDR connect failed code=winusb');
    expect(JSON.stringify(shown)).not.toContain('00000001');
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await page.screenshot({ path: process.env.T10_SHOT ?? 'test-results/t10-sdr-report.png' });

    await dialog(page).getByRole('button', { name: 'Send report' }).click();
    await expect(dialog(page).getByRole('status').filter({ hasText: 'Report sent' })).toHaveText('Report sent. Thank you.');
    expect(seen.reports).toEqual([shown]);
    expect(seen.google).toEqual([]);
    await dialog(page).getByRole('button', { name: 'Done' }).click();
    await expect(dialog(page)).toBeHidden();
    await expect(trigger).toBeFocused();
  });
});

test.describe('the picker, with analytics consent', () => {
  test.use({ consentState: 'none' });

  const accept = async (page, context, api) => {
    await api.mock('/api/consent', { status: 204 });
    await api.mock('/api/client-error', { status: 204 });
    await context.route('https://www.googletagmanager.com/**', route => route.fulfill({ contentType: 'text/javascript', body: '', headers: { 'Access-Control-Allow-Origin': '*' } }));
    await page.goto('/en');
    await page.getByRole('region', { name: 'Cookies and your privacy' }).getByRole('button', { name: 'Accept all' }).click();
  };

  test.describe('closed without a choice', () => {
    test.use({ rtlsdrScenario: 'pickerCancel' });
    test('is a cancelled result: no error code, no stick, no client error', async ({ page, context, api, rtlsdr }) => {
      void rtlsdr;
      const seen = record(page);
      await accept(page, context, api);
      const card = page.getByTestId('sdr-connect');
      await card.getByRole('button', { name: 'Choose your receiver' }).click();
      await expect(card.getByRole('status').filter({ hasText: /\S/ })).toBeVisible();
      await expect.poll(async () => (await events(page)).some(e => e.name === 'device_connect_result')).toBe(true);
      const result = (await events(page)).find(e => e.name === 'device_connect_result');
      expect(result).toMatchObject({ family: 'rtlsdr', transport: 'usb', result: 'cancelled' });
      for (const key of ['error_code', 'vid_pid']) expect(result).not.toHaveProperty(key);
      expect(seen.clientErrors).toEqual([]);
    });
  });

  // A click a script makes carries no user activation: the browser refuses
  // the chooser with a SecurityError, as when a slow first load of the
  // driver outlasts the person's click. The card still says only "No stick
  // chosen"; the analytics now say what happened.
  test('refused for want of a user gesture is an error picker-SecurityError', async ({ page, context, api, rtlsdr }) => {
    void rtlsdr;
    const seen = record(page);
    await accept(page, context, api);
    const card = page.getByTestId('sdr-connect');
    await expect(card.getByRole('button', { name: 'Choose your receiver' })).toBeVisible();
    // Playwright's evaluate() runs with a user gesture, so the page is told it
    // has none: the fake stick's requestDevice then refuses as Chromium does.
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'userActivation', { value: { isActive: false, hasBeenActive: true }, configurable: true });
      const button = [...document.querySelectorAll('[data-testid="sdr-connect"] button')].find(b => b.textContent.trim() === 'Choose your receiver');
      button.click();
    });
    await expect.poll(async () => (await events(page)).some(e => e.name === 'device_connect_result')).toBe(true);
    const result = (await events(page)).find(e => e.name === 'device_connect_result');
    expect(result).toMatchObject({ family: 'rtlsdr', transport: 'usb', result: 'error', error_code: 'picker-SecurityError' });
    await expect.poll(() => seen.clientErrors.length).toBe(1);
    expect(seen.clientErrors[0]).toMatchObject({ kind: 'connection', code: 'picker-SecurityError', family: 'rtlsdr' });
    expect((await rtlsdr.counters()).pickerCalls).toBe(0);
  });
});

test.describe('a closed picker', () => {
  test.use({ rtlsdrScenario: 'pickerCancel' });
  test('is the quiet line: no report button, nothing sent', async ({ page, rtlsdr }) => {
    void rtlsdr;
    const seen = record(page);
    await page.goto('/en');
    const card = page.getByTestId('sdr-connect');
    await card.getByRole('button', { name: 'Choose your receiver' }).click();
    await expect(card.getByRole('status').filter({ hasText: /\S/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send a report' })).toHaveCount(0);
    expect(seen.clientErrors).toEqual([]);
    expect(await page.evaluate(() => window.dataLayer ?? null)).toBeNull();
  });
});
