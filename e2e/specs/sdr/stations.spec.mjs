import { expect, test } from '../../support/test.mjs';
import { expectFits, openSidePanel, openSidePanelTab, pair } from '../../support/sdr.mjs';
import { EIBI_TEXT } from '../../fixtures/eibi.mjs';

// Where pairing leaves the capture: VFO A (145.5 MHz) a quarter of 2.4 MS/s
// off DC (connect follows the VFO too).
const PAIRED_CENTRE_HZ = 144_900_000;

// The side panel's Stations tab against the EiBi fixture
// (e2e/fixtures/eibi.mjs, mocked at /api/eibi): the RTL-SDR side never
// downloads the schedule by itself. The first visit offers
// the download; after it the browser's cache serves every visit, a reload
// included, with no request at all. Nothing here asserts the fixture's
// time-limited stations (they depend on the hour the suite runs).

/**
 * Every /api/eibi request the page makes, before and after the Download
 * press, counted from the page's side (page.on('request')). Nothing may ask
 * before the press: not the workspace, the tune card, the tab, nor the
 * controller page's ATS overlays, which render on the RTL-SDR side too and
 * whose EiBi reader starts the service only on the ATS side. A request that slips through is answered 503, so the cache stays
 * empty and the press is still what fills it; its count fails the test.
 */
async function eibiRequests(page, consoleGuard, body = EIBI_TEXT) {
  const counts = { pressed: false, before: 0, after: 0 };
  page.on('request', request => {
    if (new URL(request.url()).pathname !== '/api/eibi') return;
    if (counts.pressed) counts.after += 1;
    else counts.before += 1;
  });
  // Chrome logs the held answer as a failed load.
  consoleGuard.allow(/status of 503/);
  await page.context().route('**/api/eibi', route => (counts.pressed
    ? route.fulfill({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      headers: { 'last-modified': 'Sun, 20 Sep 2026 00:00:00 GMT' },
      body,
    })
    : route.fulfill({ status: 503, body: 'held until the press' })));
  return counts;
}

const panel = page => page.getByTestId('sdr-side-panel');
const stationList = page => panel(page).getByRole('list', { name: 'On air now' });
const rowFor = (page, name) => stationList(page).getByRole('listitem').filter({ hasText: name });

async function pressDownload(page, counts) {
  counts.pressed = true;
  await panel(page).getByRole('button', { name: 'Download the schedule' }).click();
}

test.describe('RTL-SDR: the Stations tab', () => {
  test('downloads on the press only, tunes with EiBi\'s mode, filters by band, and a reload reads the cache', async ({ page, rtlsdr, axe, consoleGuard }) => {
    test.setTimeout(60_000);
    const eibi = await eibiRequests(page, consoleGuard);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);

    await openSidePanelTab(page, /^Stations/);
    await expect(panel(page).getByText('No EiBi schedule in this browser yet.')).toBeVisible();
    await expect(panel(page).getByText(/About 1 MB from EiBi/)).toBeVisible();
    // Nothing fetched by the workspace, the tune card, the tab or the
    // controller page's overlays on their own (the ATS frame a fresh load
    // hydrates first included).
    await page.waitForTimeout(1_000);
    expect(eibi.before).toBe(0);
    expect(await axe.scan({ include: '[data-testid="sdr-side-panel"]' })).toEqual([]);

    await pressDownload(page, eibi);
    await expect(rowFor(page, 'CFRX Toronto')).toContainText('6070');
    await expect(rowFor(page, 'ERT Foní tis Elládas')).toContainText('9420');
    await expect(rowFor(page, 'CFRX Toronto')).toContainText('On air');
    expect(eibi.after).toBe(1);
    await expect(panel(page).getByText(/^EiBi schedule, cached offline\. Updated today\.$/)).toBeVisible();
    // The Download button that had focus is gone: Update took its job.
    await expect(panel(page).getByRole('button', { name: 'Update' })).toBeFocused();
    expect(await axe.scan({ include: '[data-testid="sdr-side-panel"]' })).toEqual([]);

    await panel(page).getByRole('button', { name: 'Tune to CFRX Toronto, 6070 kHz' }).click();
    const spin = page.getByRole('spinbutton', { name: 'VFO A frequency' });
    await expect(spin).toHaveAttribute('aria-valuenow', '6070000');
    await expect(page.getByTestId('sdr-tune-section').getByRole('combobox', { name: 'Mode' })).toHaveValue('am');

    // 6.07 MHz is the 49 m broadcast band: ERT on 9420 kHz is not in it.
    const band = panel(page).getByRole('radio', { name: 'This band' });
    await expect(band).not.toHaveAttribute('aria-disabled', 'true');
    await band.click();
    await expect(band).toHaveAttribute('aria-checked', 'true');
    await expect(rowFor(page, 'CFRX Toronto')).toBeVisible();
    await expect(stationList(page).getByRole('listitem').filter({ hasText: '9420' })).toHaveCount(0);
    expect(eibi.after).toBe(1);

    // A reload: the cache serves the list at once, with no request at all
    // (and the ATS frame the reload hydrates first starts no download).
    eibi.after = 0;
    await page.reload();
    await pair(page);
    await openSidePanelTab(page, /^Stations/);
    await expect(rowFor(page, 'CFRX Toronto')).toBeVisible({ timeout: 5_000 });
    await page.waitForTimeout(1_000);
    expect(eibi.after).toBe(0);
  });

  test('"This band" says why on VHF', async ({ page, rtlsdr, consoleGuard }) => {
    test.setTimeout(45_000);
    const eibi = await eibiRequests(page, consoleGuard);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    await openSidePanelTab(page, /^Stations/);
    await expect(panel(page).getByRole('button', { name: 'Download the schedule' })).toBeVisible();
    await page.waitForTimeout(500);
    await pressDownload(page, eibi);
    await expect(rowFor(page, 'CFRX Toronto')).toBeVisible();
    const band = panel(page).getByRole('radio', { name: 'This band' });
    await expect(band).toHaveAttribute('aria-disabled', 'true');
    await expect(band).toHaveAccessibleDescription('This band needs a VFO on a broadcast band.');
    await expect(panel(page).getByText('This band needs a VFO on a broadcast band.')).toBeVisible();
  });
});

// A POTA activation in the ATS stations spec's shape (/api/pota's `spots`),
// and a DX cluster spot in /api/dxc's (src/app/api/dxc/route.js).
const POTA_FT8 = { activator: 'K1ABC', reference: 'US-0001', park: 'Acadia', freqKHz: 7074, freqHz: 7_074_000, mode: 'FT8', spotTime: '2026-09-28T12:25:00' };
const DXC_SSB = { spotter: 'K9ZZZ', freqKHz: 14_200, freqHz: 14_200_000, dx: 'JA1AAA', time: '2026-09-28T12:27:00Z', band: '20m', country: 'Japan', mode: 'SSB' };

/** Every /api/pota request the page makes, counted from the page's side. */
function potaRequests(page) {
  const counts = { pota: 0, dxc: 0 };
  page.on('request', request => {
    const { pathname } = new URL(request.url());
    if (pathname === '/api/pota') counts.pota += 1;
    if (pathname === '/api/dxc') counts.dxc += 1;
  });
  return counts;
}

// Spots: the ATS spot feeds in the Stations tab. The requests are
// the ATS ones, and none goes out before Spots is chosen: not the
// workspace, the tab, nor the controller page's ATS overlays (whose
// favourite alerts poll POTA only with alerts on and a favourite saved).
test.describe('RTL-SDR: Spots in the Stations tab', () => {
  test('ask nothing until Spots is chosen, then POTA once; Tune puts VFO A on the spot in USB', async ({ page, rtlsdr, api, axe }) => {
    test.setTimeout(60_000);
    await api.mock('/api/pota', { json: { spots: [POTA_FT8] } });
    const asked = potaRequests(page);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    await openSidePanelTab(page, /^Stations/);
    const source = panel(page).getByRole('radiogroup', { name: 'Source' });
    const eibiRadio = source.getByRole('radio', { name: 'EiBi' });
    const spots = source.getByRole('radio', { name: 'Spots' });
    await expect(eibiRadio).toHaveAttribute('aria-checked', 'true');
    await expect(spots).not.toHaveAttribute('aria-disabled', 'true');
    await page.waitForTimeout(1_000);
    expect(asked.pota).toBe(0);

    // A radiogroup: the arrow moves and chooses (4.1.2).
    await eibiRadio.focus();
    await page.keyboard.press('ArrowRight');
    await expect(spots).toBeFocused();
    await expect(spots).toHaveAttribute('aria-checked', 'true');
    const feeds = panel(page).getByRole('radiogroup', { name: 'Spots source' });
    await expect(feeds.getByRole('radio', { name: 'POTA' })).toHaveAttribute('aria-checked', 'true');
    const list = panel(page).getByRole('list', { name: 'Live spots' });
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list).toContainText('K1ABC · US-0001');
    expect(asked.pota).toBe(1);
    expect(asked.dxc).toBe(0);
    // The feed's own count line (a status), and its attribution.
    await expect(panel(page).getByRole('status').filter({ hasText: /spot/ })).toHaveText('1 spot');
    await expect(panel(page).getByRole('link', { name: 'Parks on the Air' })).toBeVisible();
    expect(await axe.scan({ include: '[data-testid="sdr-side-panel"]' })).toEqual([]);

    await list.getByRole('button', { name: 'Tune to K1ABC, 7074 kHz' }).click();
    await expect(page.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveAttribute('aria-valuenow', '7074000');
    await expect(page.getByTestId('sdr-tune-section').getByRole('combobox', { name: 'Mode' })).toHaveValue('usb');

    // EiBi again: the feed is gone, and nothing more is asked.
    await eibiRadio.click();
    await expect(feeds).toHaveCount(0);
    await page.waitForTimeout(1_000);
    expect(asked.pota).toBe(1);
  });

  test('DX Cluster: chosen, it asks /api/dxc once and POTA no more; Tune puts VFO A on the spot, SSB above 10 MHz in USB', async ({ page, rtlsdr, api, axe }) => {
    test.setTimeout(60_000);
    await api.mock('/api/pota', { json: { spots: [POTA_FT8] } });
    await api.mock('/api/dxc', { json: { spots: [DXC_SSB] } });
    const asked = potaRequests(page);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    await openSidePanelTab(page, /^Stations/);
    await panel(page).getByRole('radiogroup', { name: 'Source' }).getByRole('radio', { name: 'Spots' }).click();
    const list = panel(page).getByRole('list', { name: 'Live spots' });
    await expect(list).toContainText('K1ABC · US-0001');
    expect(asked.dxc).toBe(0);

    const feeds = panel(page).getByRole('radiogroup', { name: 'Spots source' });
    await feeds.getByRole('radio', { name: 'DX Cluster' }).click();
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list).toContainText('JA1AAA');
    await expect(list).toContainText('Japan · 20m · de K9ZZZ');
    await expect(panel(page).getByRole('link', { name: 'HamQTH.com' })).toBeVisible();
    expect(asked.dxc).toBe(1);
    expect(asked.pota).toBe(1);
    expect(await axe.scan({ include: '[data-testid="sdr-side-panel"]' })).toEqual([]);

    await list.getByRole('button', { name: 'Tune to JA1AAA, 14200 kHz' }).click();
    await expect(page.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveAttribute('aria-valuenow', '14200000');
    await expect(page.getByTestId('sdr-tune-section').getByRole('combobox', { name: 'Mode' })).toHaveValue('usb');
    await page.waitForTimeout(1_000);
    expect(asked.pota).toBe(1);
    expect(asked.dxc).toBe(1);
  });

  // PSK Reporter streams over WSS from mqtt.pskreporter.info, which
  // no spec may reach. Without a saved location and before a locator is
  // typed, it asks nothing and connects nothing; a typed locator opens the
  // socket, here to Playwright's own WebSocket route (no server behind it,
  // so the feed stays "Connecting…"): the unit tests drive the stream.
  test('PSK: no locator, no connection; a typed one opens the feed\'s socket and nothing else', async ({ page, rtlsdr, api, axe }) => {
    test.setTimeout(60_000);
    await api.mock('/api/pota', { json: { spots: [POTA_FT8] } });
    const sockets = [];
    page.on('websocket', ws => sockets.push(ws.url()));
    const routed = [];
    await page.routeWebSocket(/pskreporter/, ws => { routed.push(ws.url()); });
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    await openSidePanelTab(page, /^Stations/);
    await panel(page).getByRole('radiogroup', { name: 'Source' }).getByRole('radio', { name: 'Spots' }).click();
    const feeds = panel(page).getByRole('radiogroup', { name: 'Spots source' });
    await expect(feeds.getByRole('radio')).toHaveText(['POTA', 'DX Cluster', 'PSK']);
    await feeds.getByRole('radio', { name: 'PSK' }).click();
    const body = panel(page).getByTestId('sdr-spots-psk');
    await expect(body).toContainText('Type your locator to see what is heard near you.');
    const field = body.getByRole('textbox', { name: 'Locator' });
    await expect(field).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(sockets.filter(url => /pskreporter/.test(url))).toEqual([]);
    expect(await axe.scan({ include: '[data-testid="sdr-side-panel"]' })).toEqual([]);

    // An invalid locator says why and connects nothing.
    await field.fill('ZZ12');
    await page.keyboard.press('Enter');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(body.getByRole('alert')).toContainText('two letters A–R and two digits');
    await page.waitForTimeout(500);
    expect(routed).toEqual([]);

    // A valid one: the field gives way, focus goes to "Change locator", and
    // the feed opens its socket (to the route, never to the internet).
    await field.fill('jo91ab');
    await page.keyboard.press('Enter');
    await expect(body.getByRole('button', { name: 'Change locator' })).toBeFocused();
    await expect(body).toContainText('Heard in grid JO91');
    await expect.poll(() => routed.length).toBe(1);
    expect(routed[0]).toMatch(/^wss:\/\/mqtt\.pskreporter\.info:1886/);
    await expectFits(page, 1280, 'page', 'PSK feed at 1280 px');
    expect(await axe.scan({ include: '[data-testid="sdr-side-panel"]' })).toEqual([]);
  });
});

/**
 * The header's language switch from any locale (switchLocale in sdr.mjs reads
 * the English labels only): `button` and `list` are the current locale's
 * names for them. The receiver outlives the remount.
 */
async function switchLanguage(page, { button, list, label, path }) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('banner').getByRole('button', { name: button }).click();
  await page.getByRole('banner').getByRole('list', { name: list }).getByRole('link', { name: label }).click();
  await page.waitForURL(url => url.pathname === path);
  await expect(page.getByTestId('sdr-workspace')).toBeVisible();
}

/** Commit a frequency in the active VFO's field, in any locale (typeFrequency reads the English name). */
async function tuneTo(page, text, hz) {
  const field = page.getByTestId('sdr-tune-section').locator('[data-sdr-freq]');
  await field.focus();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  await expect(field).toHaveAttribute('aria-valuenow', String(hz));
}

/** The S-meter's box at 1280 px, placed from the tune card's corner (a page scroll must not count). */
async function meterBoxAt1280(page) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return page.getByTestId('sdr-tune-section').evaluate(section => {
    const card = section.getBoundingClientRect();
    const meter = section.querySelector('[role="meter"]').getBoundingClientRect();
    return { left: meter.left - card.left, top: meter.top - card.top, width: meter.width, height: meter.height };
  });
}

function expectSameBox(named, plain, label) {
  for (const key of ['left', 'top', 'width', 'height']) {
    expect(Math.abs(named[key] - plain[key]), `${label}: the meter's ${key} is ${named[key]} with a name, ${plain[key]} without`)
      .toBeLessThanOrEqual(1);
  }
}

/** At 1280 px the page does not scroll sideways, and the short name is whole and clear of the S-meter. */
async function expectNameFits(page, path) {
  const tune = page.getByTestId('sdr-tune-section');
  await expect(tune.getByText('CFRX Toronto · EiBi', { exact: true })).toBeVisible();
  await expectFits(page, 1280, 'page', `${path} with the EiBi line`);
  // A name this short is whole (a long one ends in an ellipsis, with the
  // whole name in its tooltip; the Stations tab lists it too).
  const named = tune.getByText('CFRX Toronto · EiBi', { exact: true });
  await expect(named).toBeVisible();
  expect(await named.evaluate(el => {
    const problems = [];
    if (el.scrollWidth > el.clientWidth + 1) problems.push(`cut: ${el.scrollWidth} > ${el.clientWidth}`);
    const a = el.getBoundingClientRect();
    const b = el.closest('[data-testid="sdr-tune-section"]').querySelector('[role="meter"]').getBoundingClientRect();
    if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) problems.push('overlaps the meter');
    return problems;
  }), path).toEqual([]);
}

// The EiBi name under the tuned frequency (the design, "Radio Romania
// Int. · EiBi"), from the cache only: with none, an HF VFO shows no name and
// asks for nothing; the Download press brings the name. A name coming or
// going moves nothing beside it (the S-meter keeps its box), a cut one shows
// whole in its tooltip, and the line fits the two longest locales at the
// narrowest desktop width.
test.describe('RTL-SDR: the EiBi name under the frequency', () => {
  test.use({ rtlsdrScenario: 'stations' });

  test('shows only what the cache holds, keeps the S-meter still, and fits at 1280 px in Polish and German', async ({ page, rtlsdr, consoleGuard }) => {
    test.setTimeout(120_000);
    const eibi = await eibiRequests(page, consoleGuard);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    // The panel starts collapsed; open from the start, so the
    // meter box measured before and after the schedule has the same column.
    await openSidePanel(page);
    const tune = page.getByTestId('sdr-tune-section');
    await tuneTo(page, '6.07M', 6_070_000);
    await page.keyboard.press('a');
    await expect(tune.getByRole('combobox', { name: 'Mode' })).toHaveValue('am');
    // No schedule in this browser: no name, and no request for one.
    await page.waitForTimeout(1_000);
    await expect(tune.getByText(/· EiBi/)).toHaveCount(0);
    expect(eibi.before).toBe(0);
    const plainEn = await meterBoxAt1280(page);

    await openSidePanelTab(page, /^Stations/);
    await pressDownload(page, eibi);
    await expect(rowFor(page, 'CFRX Toronto')).toBeVisible();
    const line = tune.getByText('CFRX Toronto · EiBi', { exact: true });
    await expect(line).toBeVisible();
    expect(await line.evaluate(el => !!el.closest('[aria-live], [role="status"], [role="alert"]'))).toBe(false);
    expect(eibi.after).toBe(1);

    // The longest name the fixture keeps on the air all day.
    await tuneTo(page, '9.42M', 9_420_000);
    const longest = tune.getByText('ERT Foní tis Elládas · EiBi', { exact: true });
    await expect(longest).toBeVisible();
    await expect(longest).toHaveAttribute('title', 'ERT Foní tis Elládas · EiBi');
    expectSameBox(await meterBoxAt1280(page), plainEn, 'en');

    await switchLanguage(page, { button: 'Language: English', list: 'Language', label: 'Polski', path: '/pl' });
    await expect(longest).toBeVisible();
    const namedPl = await meterBoxAt1280(page);
    await tuneTo(page, '6.1M', 6_100_000);
    await expect(tune.getByText(/· EiBi/)).toHaveCount(0);
    expectSameBox(namedPl, await meterBoxAt1280(page), 'pl');

    await tuneTo(page, '6.07M', 6_070_000);
    await expectNameFits(page, '/pl');
    await switchLanguage(page, { button: 'Język: Polski', list: 'Język', label: 'Deutsch', path: '/de' });
    await expectNameFits(page, '/de');
    expect(eibi.after).toBe(1);
  });
});
