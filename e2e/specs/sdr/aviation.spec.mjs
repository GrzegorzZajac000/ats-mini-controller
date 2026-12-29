import { expect, test } from '../../support/test.mjs';
import { openSidePanelTab, pair, vfoFrequencyHz } from '../../support/sdr.mjs';
import { channelToHz } from '../../../src/sdr/aviation/channels.js';

// App code (not a port).
// The Stations tab's Aviation source against the committed data
// (public/data/aviation/v1, served by `next start` from public/, so nothing
// is mocked). Type EPWA, tune its tower (the readout shows the carrier the
// ICAO channel name converts to), Monitor → scan (the Scanner tab opens
// with the list; Undo puts the old plan back), the browser's location on a
// press (Playwright's geolocation, granted to this context), axe, and the
// network: the only aviation requests are same-origin tile files, and none
// carries the position.

const panel = page => page.getByTestId('sdr-side-panel');
const body = page => page.getByTestId('sdr-aviation');
const airport = (page, ident) => body(page).locator(`[data-airport="${ident}"]`);

async function openAviation(page) {
  await openSidePanelTab(page, /^Stations/);
  await panel(page).getByRole('radiogroup', { name: 'Source' }).getByRole('radio', { name: 'Aviation' }).click();
  await expect(body(page).getByText('Not for navigation')).toBeVisible();
  await expect(body(page).getByText(/^Data: OurAirports \(public domain\), /)).toBeVisible();
}

async function find(page, text) {
  const field = body(page).getByRole('searchbox', { name: 'Airport, code, locator or lat, lon' });
  await field.fill(text);
  await body(page).getByRole('button', { name: 'Find' }).click();
}

test.describe('RTL-SDR: Stations → Aviation', () => {
  test('EPWA: tune the tower, Monitor → scan with Undo, my location, axe, same-origin tiles only', async ({ page, context, rtlsdr, axe }) => {
    test.setTimeout(90_000);
    const requests = [];
    page.on('request', request => requests.push(request.url()));
    await page.goto('/en');
    await pair(page);
    await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes).toBeGreaterThan(0);

    await openAviation(page);
    await find(page, 'EPWA');
    await expect(body(page).getByTestId('sdr-aviation-status')).toHaveText(/^\d+ airports? near EPWA$/);
    const epwa = airport(page, 'EPWA');
    await expect(epwa.getByRole('heading', { level: 3 })).toContainText('Warsaw Chopin');
    // The first airport listed is the one asked for.
    await expect(body(page).locator('[data-airport]').first()).toHaveAttribute('data-airport', 'EPWA');

    // Tune the tower: AM, and the carrier of the channel as published.
    const twr = epwa.getByRole('button', { name: /^Tune to EPWA TWR, channel / }).first();
    const channel = (await twr.getAttribute('aria-label')).match(/channel ([\d.]+)/)[1];
    const { hz } = channelToHz(channel);
    await twr.click();
    await expect.poll(() => vfoFrequencyHz(page, 'A')).toBe(hz);
    await expect(page.getByLabel('Mode', { exact: true }).first()).toHaveValue('am');

    expect(await axe.scan({ include: '[data-testid="sdr-side-panel"]' })).toEqual([]);

    // Monitor → Scan these frequencies: the Scanner tab opens on the list.
    await epwa.getByRole('button', { name: 'Monitor EPWA' }).click();
    await epwa.getByRole('button', { name: /^Scan these frequencies/ }).click();
    await expect(panel(page).getByRole('tab', { name: /^Scanner/ })).toHaveAttribute('aria-selected', 'true');
    await expect(panel(page).getByRole('radio', { name: 'List' })).toHaveAttribute('aria-checked', 'true');
    await expect(panel(page).getByLabel('Frequencies')).toHaveValue(new RegExp(`^${(hz / 1e6).toFixed(6).replace(/0+$/, '').replace('.', '\\.')}M`));
    const toast = page.getByRole('status').filter({ hasText: /^Scanning \d+ frequencies of EPWA/ });
    await expect(toast).toBeVisible();
    await toast.getByRole('button', { name: 'Undo' }).click();
    await expect(panel(page).getByRole('radio', { name: 'List' })).toHaveAttribute('aria-checked', 'false');
    await expect(panel(page).getByRole('button', { name: 'Start scan' })).toBeVisible();

    // My location: granted to this context, asked only on the press.
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 50.0777, longitude: 19.7848 });
    const stored = await page.evaluate(() => JSON.stringify(Object.entries(localStorage).sort()));
    await openAviation(page);
    await body(page).getByRole('button', { name: 'Use my location' }).click();
    await expect(body(page).getByTestId('sdr-aviation-status')).toHaveText(/^\d+ airports? near your location$/);
    await expect(body(page).locator('[data-airport]').first()).toHaveAttribute('data-airport', 'EPKK');
    // Never saved: the storage is what it was.
    expect(await page.evaluate(() => JSON.stringify(Object.entries(localStorage).sort()))).toBe(stored);
    expect(await axe.scan({ include: '[data-testid="sdr-side-panel"]' })).toEqual([]);

    // The network: aviation requests are same-origin tile files and the
    // index, nothing finer; no request names the position.
    const origin = new URL(page.url()).origin;
    const aviation = requests.filter(url => url.includes('/data/aviation/'));
    expect(aviation.length).toBeGreaterThan(1);
    for (const url of aviation) {
      expect(url.startsWith(`${origin}/data/aviation/v1/`), url).toBe(true);
      expect(new URL(url).pathname, url).toMatch(/^\/data\/aviation\/v1\/(index|t-?\d+_-?\d+)\.json$/);
    }
    expect(requests.filter(url => /50\.07|19\.78/.test(url))).toEqual([]);
  });
});
