// App code (not a port).
import { readFileSync } from 'node:fs';
import { expect, test } from '../../support/test.mjs';
import { decoderNames, expectFocusNotOnBody, pair, startDecoder, tuneVfoTo } from '../../support/sdr.mjs';
import { FAKE_BEACONS } from '../../support/fakeBeaconLoops.mjs';
import { ncdxfBeaconAt } from '../../../tests/unit/helpers/ncdxfGen.js';

// The navaid, beacon and packet decoders end to end against the fake stick's `decodersBeacons`
// antenna (e2e/support/fakeRtlsdr.mjs, createBeaconModulator: copies of the unit tests'
// generators, data in fakeBeaconLoops.mjs): a VOR on 113.400 MHz (the real
// Okecie VOR-DME of the shipped aviation tiles, ident OKE), an ILS localizer
// "IWAR" on 110.300 MHz, two 406 MHz beacons (an EPIRB with a position and
// a PLB; FAKE-ONLY cadence, every 5 s), the 121.5 MHz ELT sweep, two G3RUH
// frames every 2 s on 435.000 MHz and the NCDXF beacon of 14.100 MHz on the
// UTC schedule (a Playwright clock). Selcall: decoders-signalling.spec.mjs.

test.use({ rtlsdrScenario: 'decodersBeacons' });

const AVIATION = '/data/aviation/v1/';
const NAMES = decoderNames();

async function download(page, trigger) {
  const [file] = await Promise.all([page.waitForEvent('download'), trigger()]);
  return { name: file.suggestedFilename(), bytes: readFileSync(await file.path()) };
}

/** Every request to the aviation tiles, as it happens. */
function watchTiles(page) {
  const urls = [];
  page.on('request', request => {
    if (request.url().includes(AVIATION)) urls.push(request.url());
  });
  return urls;
}

async function exportAs(page, card, format) {
  const saved = await download(page, async () => {
    await card.getByRole('button', { name: /^Export/ }).click();
    await page.getByRole('button', { name: new RegExp(`^${format}`) }).click();
  });
  // The menu may stay open after a save: a second press on the trigger would close it.
  await expect(card.getByRole('button', { name: /^Export/ })).toHaveAttribute('aria-expanded', 'false');
  return saved;
}

test.describe('RTL-SDR decoders (desktop): VOR, ILS, 406 MHz beacons, ELT, G3RUH, selcall', () => {
  test('vor on 113.400 MHz: the ident and radial first, "not for navigation", no tile request without a locator, same-origin tiles with one', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    const tiles = watchTiles(page);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '113.4', 'am');
    const card = await startDecoder(page, 'vor');
    await expect(card).toHaveAttribute('data-runs-in', 'worker');
    // "Not for navigation" is on the card, before anything is decoded.
    await expect(card.getByText('Not for navigation', { exact: false }).first()).toBeVisible();

    const table = card.getByRole('table', { name: NAMES.vor });
    const row = table.getByRole('row').nth(1);
    await expect(row).toContainText('OKE', { timeout: 60_000 });
    await expect(row).toContainText('VOR');
    // The radial is the generator's, +-3 degrees (the decoder's own RMS is 0.7).
    await expect.poll(async () => {
      const text = await row.getByRole('cell').nth(2).textContent();
      return Math.abs(Number.parseFloat(text) - FAKE_BEACONS.vor.radialDeg);
    }, { timeout: 30_000 }).toBeLessThanOrEqual(3);
    // Nothing asked for a tile: no locator, no request (the privacy rule).
    expect(tiles).toEqual([]);
    expect(await axe.scan({ include: '[data-decoder-id="vor"]' })).toEqual([]);

    // With a stored locator the station is found: its name and a distance, from same-origin tiles only.
    const views = card.getByRole('group', { name: 'View' });
    await views.getByRole('button', { name: 'Map', exact: true }).click();
    await card.getByRole('textbox', { name: 'Locator' }).fill(FAKE_BEACONS.vor.locator);
    await card.getByRole('button', { name: 'Set locator' }).click();
    await expect(card.getByText(`Receiver locator: ${FAKE_BEACONS.vor.locator}`)).toBeVisible();
    await views.getByRole('button', { name: 'Table', exact: true }).click();
    await expect(table.getByRole('row').nth(1)).toContainText(FAKE_BEACONS.vor.navaid.name, { timeout: 30_000 });
    expect(tiles.length).toBeGreaterThan(0);
    const origin = new URL(page.url()).origin;
    for (const url of tiles) {
      expect(url.startsWith(`${origin}${AVIATION}`), url).toBe(true);
      expect(url, url).toMatch(/\/v1\/(index|t-?\d+_-?\d+)\.json$/);
      // A tile and nothing finer: the locator and the position are in no URL.
      expect(url.toLowerCase(), url).not.toMatch(/ko02|lat|lon|\?/);
    }
    // The tile of the station is among them (t40_0, Europe).
    expect(tiles.some(u => u.endsWith('/t40_0.json'))).toBe(true);
    expect(await axe.scan({ include: '[data-decoder-id="vor"]' })).toEqual([]);
    await expectFocusNotOnBody(page, 'the vor card');
  });

  test('vor on 110.300 MHz: the ILS localizer ident', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(120_000);
    const tiles = watchTiles(page);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '110.3', 'am');
    const card = await startDecoder(page, 'vor');
    const row = card.getByRole('table', { name: NAMES.vor }).getByRole('row').nth(1);
    await expect(row).toContainText(FAKE_BEACONS.localizer.ident, { timeout: 60_000 });
    await expect(row).toContainText('ILS localizer');
    expect(tiles).toEqual([]);
    expect(await axe.scan({ include: '[data-decoder-id="vor"]' })).toEqual([]);
  });

  test('sarsat on 406.050 MHz: both beacons, the distress note, and both in the exports', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    const [epirb, plb] = FAKE_BEACONS.sarsat;
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '406.05', 'nfm');
    const card = await startDecoder(page, 'sarsat');
    await expect(card).toHaveAttribute('data-runs-in', 'worker');
    await expect(card.getByText('Cospas-Sarsat system already receives', { exact: false }).first()).toBeVisible();
    // The Messages view lists both; the Table view has their types.
    await expect(card.getByText(epirb.hexId).first()).toBeVisible({ timeout: 60_000 });
    await expect(card.getByText(plb.hexId).first()).toBeVisible({ timeout: 60_000 });
    await card.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Table', exact: true }).click();
    const table = card.getByRole('table', { name: NAMES.sarsat });
    await expect(table.getByRole('row').filter({ hasText: epirb.hexId })).toContainText('EPIRB (ship)');
    await expect(table.getByRole('row').filter({ hasText: plb.hexId })).toContainText('PLB (person)');
    expect(await axe.scan({ include: '[data-decoder-id="sarsat"]' })).toEqual([]);

    // Both beacons, the PLB too, are in the CSV and the JSON.
    const csv = await exportAs(page, card, 'CSV');
    expect(csv.name).toMatch(/^ats-sdr-sarsat-\d{8}T\d{6}Z\.csv$/);
    expect(csv.bytes.toString('utf8')).toContain(epirb.hexId);
    expect(csv.bytes.toString('utf8')).toContain(plb.hexId);
    const json = await exportAs(page, card, 'JSON');
    expect(json.bytes.toString('utf8')).toContain(epirb.hexId);
    expect(json.bytes.toString('utf8')).toContain(plb.hexId);
  });

  test('elt on 121.5 MHz AM: the swept distress tone is heard', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(120_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '121.5', 'am');
    const card = await startDecoder(page, 'elt');
    await expect(card).toHaveAttribute('data-runs-in', 'main');
    await expect(card.getByText('real distress beacon', { exact: false }).first()).toBeVisible();
    await expect(card.getByText('Swept distress tone heard', { exact: true }).first()).toBeVisible({ timeout: 45_000 });
    expect(await axe.scan({ include: '[data-decoder-id="elt"]' })).toEqual([]);
  });

  test('packet9600 on 435.000 MHz NFM: G3RUH frames as lines, a CSV', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(120_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '435', 'nfm');
    const card = await startDecoder(page, 'packet9600');
    await expect(card).toHaveAttribute('data-runs-in', 'main');
    await expect(card.getByText('ATS Mini fake 9600 baud one', { exact: false }).first()).toBeVisible({ timeout: 45_000 });
    await expect(card.getByText('ATS Mini fake 9600 baud two', { exact: false }).first()).toBeVisible();
    await expect(card.getByText('SP0TST-9', { exact: false }).first()).toBeVisible();
    expect(await axe.scan({ include: '[data-decoder-id="packet9600"]' })).toEqual([]);
    const csv = await exportAs(page, card, 'CSV');
    expect(csv.bytes.toString('utf8')).toContain('ATS Mini fake 9600 baud one');
  });
});

// NCDXF: the fake keys the 14.100 MHz carrier on the UTC schedule of the
// page's clock, which this spec installs at a fixed time (the clock runs on
// from there), so every run starts in the same slot.
test.describe('NCDXF beacons on 14.100 MHz', () => {
  test('a CW VFO on the HF path: a row per slot, the scheduled beacon in each; a beacon is "Heard" through the real CW chain', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(240_000);
    const T0 = Date.UTC(2026, 9, 30, 12, 0, 0);
    await page.clock.install({ time: T0 });
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '14.1', 'cw');
    const card = await startDecoder(page, 'ncdxf');
    await expect(card).toHaveAttribute('data-runs-in', 'main');
    await expect(card.getByText('Beacon status is not verified', { exact: false }).first()).toBeVisible();
    const table = card.getByRole('table', { name: NAMES.ncdxf });
    // A slot is judged 5 s after it ends: rows for the slots of the schedule, each with the beacon of ITS slot.
    await expect(table.getByRole('row')).not.toHaveCount(2, { timeout: 90_000 });
    await expect.poll(async () => table.getByRole('row').count(), { timeout: 90_000 }).toBeGreaterThanOrEqual(4);
    const rows = await table.getByRole('row').all();
    for (const row of rows.slice(1)) {
      const [slot, call, freq] = await row.getByRole('cell').allTextContents();
      const [h, m, sec] = slot.trim().split(':').map(Number);
      const day = Math.floor(T0 / 86_400_000) * 86_400_000;
      const expected = ncdxfBeaconAt(day + ((h * 60 + m) * 60 + sec) * 1000 + 1, 14_100_000);
      expect(call.trim(), slot).toBe(expected.call);
      expect(freq).toContain('14.100');
    }
    expect(await axe.scan({ include: '[data-decoder-id="ncdxf"]' })).toEqual([]);
    // Through the real CW chain the 100 W and 10 W dashes read the window's leakage floor, which the
    // decoder now treats as "at least" (tests/unit/sdrDecoderNcdxfChain.test.js).
    await expect(table.getByRole('row').filter({ has: page.getByRole('cell', { name: 'Heard', exact: true }) }).first()).toBeVisible({ timeout: 30_000 });
  });
});
