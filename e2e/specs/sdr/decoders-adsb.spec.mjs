// App code (not a port).
import { readFileSync } from 'node:fs';
import { expect, test } from '../../support/test.mjs';
import { expectFocusNotOnBody, injectDecoderView, pair, startDecoder, tuneVfoTo, watchDecoderWorkers } from '../../support/sdr.mjs';

// ADS-B and the FT8 → Logbook "Add" end to end on a desktop, against the
// fake stick's `decoders` antenna: two aircraft on 1090 MHz, A =
// 48A1B2 "LOT123" (a Polish address, FL350, squawk 2345, a Comm-B BDS 6,0
// reply) and B = 3C6DD4 "DLH7EM" (German, squawking 7700 with a TC 28
// emergency), both near Warsaw. The capture tap reads the capture, so the
// capture has to sit on 1090 MHz (decoders never move it: the menu says so
// first). FT8 audio is not on the antenna: the spot is handed
// to the card by a test-only injection of one Worker snapshot
// (watchDecoderWorkers / injectDecoderView in sdr.mjs; no app seam).

test.use({ rtlsdrScenario: 'decoders' });

async function download(page, trigger) {
  const [file] = await Promise.all([page.waitForEvent('download'), trigger()]);
  return { name: file.suggestedFilename(), text: readFileSync(await file.path(), 'utf8') };
}

async function exportAs(page, card, format) {
  return download(page, async () => {
    await card.getByRole('button', { name: /^Export/ }).click();
    await page.getByRole('button', { name: new RegExp(`^${format}`) }).click();
  });
}

const showView = async (card, name) => {
  const views = card.getByRole('group', { name: 'View' });
  await views.getByRole('button', { name }).click();
  await expect(views.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
};

const stamp = '\\d{8}T\\d{6}Z';

test.describe('RTL-SDR decoders (desktop): ADS-B and Add to log', () => {
  test('ADS-B on 1090 MHz: "centre the capture" first, then both aircraft, Comm-B, the 7700 alert, distances and the airport, every export', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });

    // The VFO on 1090 MHz leaves the capture centred 600 kHz below it (the
    // follow-recentre): too far for the 1.6 MHz the decoder reads.
    await tuneVfoTo(page, 'A', '1090');
    const output = page.getByTestId('sdr-output-bar');
    await output.getByRole('tab', { name: /^Decoders/ }).click();
    await output.getByRole('button', { name: /^Add decoder/ }).click();
    await expect(page.getByRole('button', { name: /^ADS-B \(aircraft\)/ })).toContainText(/Centre the capture on 1090\.000 MHz/);
    await page.keyboard.press('Escape');
    // 1090.6 MHz: the capture follows to a centre of exactly 1090.000 MHz.
    await tuneVfoTo(page, 'A', '1090.6');
    await rtlsdr.expectCentre(1_090_000_000);

    const card = await startDecoder(page, 'adsb');
    await expect(card).toHaveAttribute('data-runs-in', 'worker');
    await expect(card.getByText('1090.000 MHz', { exact: true })).toBeVisible();
    const table = card.getByRole('table', { name: 'ADS-B (aircraft)' });
    const rowA = table.getByRole('row', { name: /48A1B2/ });
    const rowB = table.getByRole('row', { name: /3C6DD4/ });
    await expect(rowA).toContainText('LOT123', { timeout: 20_000 });
    await expect(rowB).toContainText('DLH7EM', { timeout: 20_000 });
    await expect(rowA).toContainText('2345');
    await expect(rowB).toContainText('7700');
    // Comm-B BDS 6,0 (IAS 280 kn, Mach 0.78), the velocity (450 kn, track 90).
    await expect(rowA).toContainText('280', { timeout: 20_000 });
    await expect(rowA).toContainText('0.78');
    await expect(rowA).toContainText('450');
    await expect(card).toHaveAttribute('data-status', 'decoding');
    expect(await axe.scan({ include: '[data-decoder-id="adsb"]' })).toEqual([]);

    // The alert row: B's 7700, once.
    await showView(card, 'Messages');
    // The row shows the translated alert (its labelKey) with the
    // aircraft as its meta (the call too when the ident came first).
    const alertRow = card.getByRole('row').filter({ hasText: 'Squawk 7700: emergency' });
    await expect(alertRow).toHaveCount(1, { timeout: 20_000 });
    await expect(alertRow).toContainText(/3C6DD4( DLH7EM)?/);
    expect(await axe.scan({ include: '[data-decoder-id="adsb"]' })).toEqual([]);

    // The map with its table twin (1.1.1); a locator gives distances.
    await showView(card, 'Map');
    const twin = card.getByRole('table', { name: 'Positions on the map' });
    await expect(twin.getByRole('row', { name: /LOT123/ })).toBeVisible({ timeout: 20_000 });
    await expect(twin.getByRole('row', { name: /DLH7EM/ })).toBeVisible();
    await card.getByLabel('Locator', { exact: true }).fill('KO02me');
    await card.getByRole('button', { name: 'Set locator' }).click();
    await expect(card.getByText('Receiver locator: KO02me')).toBeVisible();
    await expectFocusNotOnBody(page, 'Set locator');
    expect(await axe.scan({ include: '[data-decoder-id="adsb"]' })).toEqual([]);

    // Back on the table: the distance and the nearest airport (OurAirports:
    // A, north-west of the city, is nearest Babice, B nearest Chopin).
    await showView(card, 'Table');
    await expect(rowA).toContainText('EPBC', { timeout: 30_000 });
    await expect(rowB).toContainText('EPWA', { timeout: 30_000 });
    await expect(rowA).toContainText(/\d+(\.\d)? km/);

    let file = await exportAs(page, card, 'KML');
    expect(file.name).toMatch(new RegExp(`^ats-sdr-adsb-${stamp}\\.kml$`));
    expect(file.text).toContain('<name>LOT123</name>');
    expect(file.text).toMatch(/21\.04\d*,52\.25\d*|21\.05\d*,52\.2[45]\d*/);
    file = await exportAs(page, card, 'CSV');
    expect(file.name).toMatch(new RegExp(`^ats-sdr-adsb-${stamp}\\.csv$`));
    expect(file.text.split('\r\n')[0].split(',')[0]).toBe('icao');
    expect(file.text).toMatch(/\r\n48A1B2,LOT123,/i);
    file = await exportAs(page, card, 'GPX');
    expect(file.name).toMatch(new RegExp(`^ats-sdr-adsb-${stamp}\\.gpx$`));
    expect(file.text).toMatch(/lat="52\.(09|1)\d*" lon="20\.(89|9)\d*"/);
    file = await exportAs(page, card, 'JSON');
    expect(file.name).toMatch(new RegExp(`^ats-sdr-adsb-${stamp}\\.json$`));
    const json = JSON.parse(file.text);
    expect(json).toMatchObject({ id: 'adsb', legalClass: 'L0' });
    expect(JSON.stringify(json.view.table.rows)).toContain('8D48A1B2');
    await expectFocusNotOnBody(page, 'the exports');
  });

  test('FT8: "Add to log" on a CQ spot writes one Logbook entry, never shared; a second press is "In the log"', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(120_000);
    await watchDecoderWorkers(page);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '14.074', 'usb');
    const card = await startDecoder(page, 'ft8');
    await expect(card).toHaveAttribute('data-runs-in', 'worker');
    await expect(card).toHaveAttribute('data-status', 'listening', { timeout: 20_000 });

    // One decode slot as the FT8 worker reports it (ft8/decoder.js's view):
    // a CQ with a grid (a spot, the spotIndex on its row) and a reply (none).
    const slotMs = Math.floor(Date.now() / 15_000) * 15_000;
    const view = {
      list: { rows: [
        { key: 'ft1-1', atMs: slotMs, freqHz: 14_075_500, text: 'CQ SP9FTX KO01' },
        { key: 'ft1-2', atMs: slotMs, freqHz: 14_074_800, text: 'SP9FTX SP5ABC KO02' },
      ], dropped: 0 },
      table: {
        columns: [
          { key: 'time', labelKey: 'SdrDecoderFt8.columns.time', kind: 'time' },
          { key: 'score', labelKey: 'SdrDecoderFt8.columns.score', kind: 'num' },
          { key: 'dt', labelKey: 'SdrDecoderFt8.columns.dt', kind: 'num' },
          { key: 'audioHz', labelKey: 'SdrDecoderFt8.columns.audioHz', kind: 'audioHz' },
          { key: 'message', labelKey: 'SdrDecoderFt8.columns.message', kind: 'text' },
        ],
        rows: [
          { key: 'ft1-1', cells: { time: slotMs, score: 12.5, dt: 0.1, audioHz: 1500, message: 'CQ SP9FTX KO01' }, spotIndex: 0 },
          { key: 'ft1-2', cells: { time: slotMs, score: 8, dt: 0.2, audioHz: 800, message: 'SP9FTX SP5ABC KO02' } },
        ],
      },
      spots: [{ call: 'SP9FTX', freqHz: 14_075_500, mode: 'FT8', atMs: slotMs, grid: 'KO01' }],
    };
    expect(await injectDecoderView(page, view)).toBeGreaterThan(0);
    await expect(card.getByText('CQ SP9FTX KO01').first()).toBeVisible({ timeout: 10_000 });
    await showView(card, 'Table');
    const table = card.getByRole('table', { name: 'FT8' });
    await expect(table.getByRole('row', { name: /CQ SP9FTX KO01/ })).toBeVisible({ timeout: 10_000 });
    // Only the CQ row has the action; the reply row has none.
    const add = table.getByRole('button', { name: 'Add to log: SP9FTX' });
    await expect(add).toHaveCount(1);
    await expect(table.getByRole('row', { name: /SP5ABC/ }).getByRole('button')).toHaveCount(0);
    expect(await axe.scan({ include: '[data-decoder-id="ft8"]' })).toEqual([]);

    await add.click();
    await expect(page.getByRole('status').filter({ hasText: 'SP9FTX added to the log.' })).toHaveCount(1);
    const inLog = table.getByRole('button', { name: 'SP9FTX: in the log' });
    await expect(inLog).toHaveAttribute('aria-disabled', 'true');
    await expect(inLog).toBeFocused();
    // A second press (from the keyboard: the toasts at the bottom end may
    // cover the button, and a forced click there would land on a toast)
    // adds nothing.
    await page.keyboard.press('Enter');
    await expect(page.getByText('SP9FTX added to the log.')).toHaveCount(1);
    await expectFocusNotOnBody(page, '"Add to log"');

    // The Logbook (IndexedDB) holds the entry, FT8 at the spot's frequency, not shared.
    await page.getByTestId('sdr-status-bar').getByRole('button', { name: 'Logbook' }).click();
    const logbook = page.getByRole('dialog', { name: /Logbook/ });
    await expect(logbook.getByText(/SP9FTX/).first()).toBeVisible();
    await expect(logbook.getByRole('listitem').filter({ hasText: /14076 kHz.*FT8.*SP9FTX/ })).toHaveCount(1);
    await expect(logbook.getByText('not shared').first()).toBeVisible();
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
  });
});
