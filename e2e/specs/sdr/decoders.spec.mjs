// App code (not a port).
import { readFileSync } from 'node:fs';
import { expect, test } from '../../support/test.mjs';
import { expectFocusNotOnBody, pair, startProbeDecoder, typeFrequency } from '../../support/sdr.mjs';

// The decoder framework end to end on a desktop: the e2e build carries the
// probe decoders (NEXT_PUBLIC_SDR_DECODER_PROBE=1). Against the fake
// stick's `decoders` antenna (e2e/support/fakeRtlsdr.mjs): the keyed
// NFM tone on 145.625 MHz (1 kHz, 2 s on in 6) is what `probe` hears on
// VFO A's audio; the keyed carrier on 145.350 MHz (1 s on in 6, from 3 s)
// is what `probeWorker` sees at DC on its iq tap; AFSK, GMSK and PPM
// carriers sit on the same antenna, so the capture pairing leaves holds an
// AFSK one (144.525 MHz) and listDecoders' feedability runs at 2.4 MS/s.

test.use({ rtlsdrScenario: 'decoders' });

const DECODERS = '[data-testid="sdr-output-bar"]';

async function tuneVfoA(page, mhz, mode = 'nfm') {
  await typeFrequency(page, `${mhz}M`);
  await page.getByTestId('sdr-tune-section').getByRole('combobox', { name: 'Mode' }).selectOption(mode);
}

async function download(page, trigger) {
  const [file] = await Promise.all([page.waitForEvent('download'), trigger()]);
  return { name: file.suggestedFilename(), text: readFileSync(await file.path(), 'utf8') };
}

test.describe('RTL-SDR decoders (probe build)', () => {
  test('Radio tools → Decoders, probe on VFO A over a keyed NFM tone: rows, every view, CSV and JSON, Stop', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoA(page, '145.625');

    // Radio tools → Decoders opens the Output bar on the tab and focuses it.
    const strip = page.getByTestId('sdr-status-bar');
    await strip.getByRole('button', { name: 'Radio tools' }).click();
    await strip.getByRole('list').getByRole('button', { name: /^Decoders/ }).click();
    const tab = page.getByTestId('sdr-output-bar').getByRole('tab', { name: /^Decoders/ });
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(tab).toBeFocused();

    const card = await startProbeDecoder(page, 'probe');
    await expectFocusNotOnBody(page, 'starting the probe');
    await expect(card).toHaveAttribute('data-runs-in', 'main');
    await expect(card.getByText('VFO A · 145.625 MHz')).toBeVisible();
    // The keyed tone: a key-down within one keying period plus margin.
    await expect(card.getByText(/key down 1000 Hz/).first()).toBeVisible({ timeout: 15_000 });
    expect(await axe.scan({ include: '[data-decoder-id="probe"]' })).toEqual([]);

    const views = card.getByRole('group', { name: 'View' });
    await views.getByRole('button', { name: 'Table' }).click();
    await expect(views.getByRole('button', { name: 'Table' })).toHaveAttribute('aria-pressed', 'true');
    // The table is named by the card's title; the probe's columns: tone, key-downs, last.
    const table = card.getByRole('table', { name: 'Test decoder' });
    await expect(table).toBeVisible();
    await expect(table.getByRole('columnheader', { name: 'Key-downs' })).toBeVisible();
    await expect(table.getByRole('row')).toHaveCount(2);
    expect(await axe.scan({ include: '[data-decoder-id="probe"]' })).toEqual([]);

    await views.getByRole('button', { name: 'Image' }).click();
    const image = card.getByRole('img');
    await expect(image).toBeVisible();
    await expect(image).toHaveAccessibleName(/\d+ × \d+ pixels/);
    expect(await axe.scan({ include: '[data-decoder-id="probe"]' })).toEqual([]);

    const mapData = page.waitForResponse(r => r.url().endsWith('/data/map/v1/ne50m.json'));
    await views.getByRole('button', { name: 'Map' }).click();
    expect((await mapData).ok()).toBe(true);
    // The table twin is always there (1.1.1); the canvas once the data is in.
    await expect(card.getByRole('table', { name: 'Positions on the map' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Zoom in' })).toBeVisible({ timeout: 10_000 });
    expect(await axe.scan({ include: '[data-decoder-id="probe"]' })).toEqual([]);

    await views.getByRole('button', { name: 'Messages' }).click();
    await expect(card.getByText(/key down 1000 Hz/).first()).toBeVisible();
    expect(await axe.scan({ include: '[data-decoder-id="probe"]' })).toEqual([]);

    // CSV: the probe's table (tone, key-downs, last), one row for 1000 Hz.
    const exportButton = card.getByRole('button', { name: /^Export/ });
    let file = await download(page, async () => {
      await exportButton.click();
      await page.getByRole('button', { name: /^CSV/ }).click();
    });
    expect(file.name).toMatch(/^ats-sdr-probe-\d{8}T\d{6}Z\.csv$/);
    const lines = file.text.split('\r\n');
    expect(lines[0].split(',').length).toBeGreaterThanOrEqual(3);
    expect(lines.some(line => /^1000,\d+,/.test(line) || line.includes('1000'))).toBe(true);
    await expectFocusNotOnBody(page, 'the CSV export');

    // JSON: everything the decoder shows, L0, with the key-down rows.
    file = await download(page, async () => {
      await exportButton.click();
      await page.getByRole('button', { name: /^JSON/ }).click();
    });
    expect(file.name).toMatch(/^ats-sdr-probe-\d{8}T\d{6}Z\.json$/);
    const json = JSON.parse(file.text);
    expect(json).toMatchObject({ id: 'probe', legalClass: 'L0' });
    expect(json.view.list.rows.some(r => r.text === 'key down 1000 Hz')).toBe(true);
    await expectFocusNotOnBody(page, 'the JSON export');

    // Stop: the card goes and focus lands on "Add decoder".
    await card.getByRole('button', { name: 'Stop Test decoder' }).click();
    await expect(card).toHaveCount(0);
    await expect(page.locator(DECODERS).getByRole('button', { name: /^Add decoder/ })).toBeFocused();
  });

  test('"Decode here" with probeWorker: the notice once (on the first start), rows in a Worker, no exports; Disconnect stops both decoders', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoA(page, '145.35');

    // The audio probe on VFO A first: the page's first decoder start asks
    // for the responsibility notice (whatever the decoder).
    await page.getByTestId('sdr-output-bar').getByRole('tab', { name: /^Signals in view/ }).click();
    const first = await startProbeDecoder(page, 'probe', 'active', { notice: 'leave' });
    await expect(first).toContainText('ATS Mini Controller is a tool for receiving radio signals.');
    await expect(first).not.toContainText(/art\.|Prawo komunikacji/);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await first.getByRole('button', { name: 'I understand' }).click();
    await expect(first).toBeHidden();
    const probe = page.locator('[data-decoder-id="probe"]');
    await expect(probe).toBeVisible();

    // "Decode here" from the keyboard: Shift+F10 on the spectrum opens the actions at VFO A.
    await page.getByRole('group', { name: 'Spectrum display' }).focus();
    await page.keyboard.press('Shift+F10');
    const actions = page.getByTestId('sdr-spectrum-actions');
    await expect(actions).toHaveAccessibleName('145.350 MHz');
    await actions.getByRole('button', { name: 'Decode here' }).click();
    const tab = page.getByTestId('sdr-output-bar').getByRole('tab', { name: /^Decoders/ });
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expectFocusNotOnBody(page, '"Decode here"');

    // Acknowledged once: the second decoder starts without asking.
    await startProbeDecoder(page, 'probeWorker', 'here', { notice: 'none' });
    const worker = page.locator('[data-decoder-id="probeWorker"]');
    await expect(worker).toHaveAttribute('data-runs-in', 'worker');
    await expect(worker.getByText('145.350 MHz')).toBeVisible();
    await expect(worker.getByText(/key down/).first()).toBeVisible({ timeout: 15_000 });
    // The worker probe declares no export format, so no export menu.
    await expect(worker.getByRole('button', { name: /^Export/ })).toHaveCount(0);
    expect(await axe.scan({ include: '[data-decoder-id="probeWorker"]' })).toEqual([]);

    // Once acknowledged, the notice is not asked again.
    await worker.getByRole('button', { name: 'Stop Test decoder in a worker' }).click();
    await expect(worker).toHaveCount(0);
    await expectFocusNotOnBody(page, 'stopping the worker');
    await startProbeDecoder(page, 'probeWorker', 'here', { notice: 'none' });
    await expect(probe).toBeVisible();

    // Disconnect stops both: back on the card, then a fresh connect shows no run.
    await page.getByRole('button', { name: /^Receiver connection/ }).click();
    await page.getByRole('button', { name: 'Disconnect' }).click();
    await expect(page.getByTestId('sdr-connect')).toBeVisible({ timeout: 15_000 });
    await expectFocusNotOnBody(page, 'Disconnect');
    await page.getByTestId('sdr-connect').getByRole('button', { name: /^Connect / }).first().click();
    await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('sdr-output-bar').getByRole('tab', { name: /^Decoders/ }).click();
    await expect(page.locator('[data-decoder-id]')).toHaveCount(0);
    await expect(page.getByTestId('sdr-output-bar').getByText('No decoder is running.', { exact: false })).toBeVisible();
  });
});
