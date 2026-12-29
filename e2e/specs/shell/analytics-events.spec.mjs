import { expect, test } from '../../support/test.mjs';

// What the trackers send, read where it leaves the app: the dataLayer. The
// tag request is answered with an empty script, so Google is never reached
// (and, with no real gtag.js, no collect request is made either).

test.use({ consentState: 'none' });

test.beforeEach(async ({ context, api }) => {
  await api.mock('/api/consent', { status: 204 });
  await context.route('https://www.googletagmanager.com/**', route => route.fulfill({ contentType: 'text/javascript', body: '', headers: { 'Access-Control-Allow-Origin': '*' } }));
});

const events = page => page.evaluate(() => (window.dataLayer ?? [])
  .map(a => [...a]).filter(a => a[0] === 'event' && a[1] !== 'page_view').map(([, name, params]) => ({ name, ...params })));
const banner = page => page.getByRole('region', { name: 'Cookies and your privacy' });

async function connect(page) {
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
}

test.describe('with analytics consent', () => {
  test('a USB connect reports start and result with the vid_pid and the firmware family, and opening a tool reports the feature', async ({ page }) => {
    await page.goto('/en');
    await banner(page).getByRole('button', { name: 'Accept all' }).click();
    await connect(page);
    await expect.poll(async () => (await events(page)).filter(e => e.name === 'device_connect_result').length).toBe(1);
    const all = await events(page);
    expect(all.find(e => e.name === 'device_connect_start')).toEqual({ name: 'device_connect_start', family: 'ats', transport: 'usb' });
    const result = all.find(e => e.name === 'device_connect_result');
    expect(result).toMatchObject({ family: 'ats', transport: 'usb', result: 'ok', firmware: 'official' });
    expect(result.vid_pid).toMatch(/^usb:\d+:\d+$/);
    // Allowed parameters only: nothing read from the radio.
    expect(Object.keys(result).sort()).toEqual(['duration_bucket', 'family', 'firmware', 'name', 'result', 'transport', 'vid_pid']);

    await page.keyboard.press('Control+k');
    await expect.poll(async () => (await events(page)).some(e => e.name === 'feature_use' && e.feature === 'search')).toBe(true);
  });

  test.describe('a Monster receiver', () => {
    test.use({ radioScenario: 'monster' });
    test('is reported as monster, never as the default profile applied first', async ({ page }) => {
      await page.goto('/en');
      await banner(page).getByRole('button', { name: 'Accept all' }).click();
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      await expect.poll(async () => (await events(page)).some(e => e.name === 'device_connect_result'), { timeout: 15000 }).toBe(true);
      expect((await events(page)).find(e => e.name === 'device_connect_result').firmware).toBe('monster');
    });
  });

  // A receiver nobody identified carries a fixed word saying why, never a
  // guess: here the detector's own questions, sent when the connection closes
  // (silence: the person may still switch the radio to Ad hoc) or at once
  // (CAT mode: nothing more can come of it).
  const results = async page => (await events(page)).filter(e => e.name === 'device_connect_result');

  test.describe('a silent radio', () => {
    test.use({ radioScenario: 'silent' });
    test('is reported as silent when the connection closes', async ({ page, radio }) => {
      await page.goto('/en');
      await banner(page).getByRole('button', { name: 'Accept all' }).click();
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      await expect(page.getByText('No reply from the radio')).toBeVisible({ timeout: 15_000 });
      expect(await results(page)).toEqual([]); // still waiting: Ad hoc may yet be switched on
      // Unplugged: the same close on every viewport (the status-bar menu is desktop-only).
      await radio.unplug();
      await expect.poll(() => results(page)).toEqual([
        expect.objectContaining({ family: 'ats', transport: 'usb', result: 'ok', firmware: 'silent' }),
      ]);
    });
  });

  test.describe('a radio whose port is set to CAT', () => {
    test.use({ radioScenario: 'officialCat' });
    test('is reported as cat as soon as the app knows, without waiting for the deadline', async ({ page }) => {
      await page.goto('/en');
      await banner(page).getByRole('button', { name: 'Accept all' }).click();
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      // The CAT answer lands ~5 s after connecting; the deadline is 15 s.
      await expect.poll(() => results(page), { timeout: 12_000 }).toEqual([
        expect.objectContaining({ transport: 'usb', result: 'ok', firmware: 'cat' }),
      ]);
    });
  });

  test('rage_click names the control, not the spot the pointer hit; a triple-click that selects text is not one', async ({ page }) => {
    await page.goto('/en/guides');
    await banner(page).getByRole('button', { name: 'Accept all' }).click();
    // Selecting the heading's text with a triple-click is reading.
    await page.getByRole('heading', { level: 1 }).click({ clickCount: 3 });
    // Three quick presses on one chip, landing on its padding and on its count.
    const chip = page.getByRole('radiogroup', { name: 'Device' }).getByRole('radio', { name: /All devices/ });
    const box = await chip.boundingBox();
    const count = await chip.locator('span').last().boundingBox();
    await page.mouse.click(box.x + 3, box.y + box.height / 2);
    await page.mouse.click(count.x + count.width / 2, count.y + count.height / 2);
    await page.mouse.click(box.x + 3, box.y + box.height / 2);
    await expect.poll(async () => (await events(page)).filter(e => e.name === 'rage_click')).toHaveLength(1);
    const [rage] = (await events(page)).filter(e => e.name === 'rage_click');
    expect(rage).toMatchObject({ target: 'button/radio' });
    expect(rage).not.toHaveProperty('state');
  });

  test.describe('a port that fails to open', () => {
    test.use({ radioScenario: 'openFails' });
    test('is a device_connect_result with result error and the error class, and one client-error report', async ({ page, api }) => {
      await api.mock('/api/client-error', { status: 204 });
      const reports = [];
      page.on('request', r => { if (new URL(r.url()).pathname === '/api/client-error') reports.push(r.postDataJSON()); });
      await page.goto('/en');
      await banner(page).getByRole('button', { name: 'Accept all' }).click();
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      await expect.poll(async () => (await events(page)).some(e => e.name === 'device_connect_result')).toBe(true);
      const result = (await events(page)).find(e => e.name === 'device_connect_result');
      expect(result).toMatchObject({ transport: 'usb', result: 'error', error_code: 'NetworkError' });
      expect(JSON.stringify(result)).not.toMatch(/Failed to open/);
      await expect.poll(() => reports.length).toBe(1);
      expect(reports[0]).toMatchObject({ kind: 'connection', code: 'NetworkError', family: 'ats', transport: 'usb', firmware: 'unknown' });
      // The vid_pid is whatever the picked port reported, in both places.
      expect(result.vid_pid).toMatch(/^usb:\d+:\d+$/);
      expect(reports[0].vid_pid).toBe(result.vid_pid);
      expect(JSON.stringify(reports[0])).not.toMatch(/Failed to open/);
    });
  });
});

test('after "Reject all" the same actions send nothing', async ({ page }) => {
  await page.goto('/en');
  await banner(page).getByRole('button', { name: 'Reject all' }).click();
  await connect(page);
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await page.evaluate(() => window.dataLayer ?? null)).toBeNull();
});
