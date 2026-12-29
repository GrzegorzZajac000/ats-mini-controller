// App code (not a port).
import { readFileSync } from 'node:fs';
import { expect, test } from '../../support/test.mjs';
import { decoderNames, expectFocusNotOnBody, pair, startDecoder, tuneVfoTo } from '../../support/sdr.mjs';

// DMR and Mode A/C end to end against the fake stick's `decodersDmrModeAc`
// antenna (e2e/support/fakeRtlsdr.mjs, createDmrModeAcModulator: copies of the unit tests'
// generators, data in fakeDmrModeAcLoops.mjs): a DMR Tier II repeater on
// 438.500 MHz (colour code 1, a group voice call in an 840 ms loop; the
// responsibility notice comes first, then an export like any decoder's) and SSR Mode A/C
// replies on 1090 MHz (the adsb capture, behind the `modeAC` setting,
// list rows only, exported with ADS-B).

test.use({ rtlsdrScenario: 'decodersDmrModeAc' });

const NAMES = decoderNames();

async function download(page, trigger) {
  const [file] = await Promise.all([page.waitForEvent('download'), trigger()]);
  return { name: file.suggestedFilename(), bytes: readFileSync(await file.path()) };
}

async function showView(card, name) {
  const views = card.getByRole('group', { name: 'View' });
  await views.getByRole('button', { name }).click();
  await expect(views.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
}

test.describe('RTL-SDR decoders (desktop): DMR and Mode A/C', () => {
  test('dmr on 438.500 MHz: the notice first, the live group call and table, an export menu', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '438.5', 'nfm');
    const notice = await startDecoder(page, 'dmr', 'active', { notice: 'leave' });
    await expect(notice).toContainText('ATS Mini Controller is a tool for receiving radio signals.');
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await notice.getByRole('button', { name: 'I understand' }).click();
    await expect(notice).toBeHidden();
    const card = page.getByTestId('sdr-output-bar').locator('[data-decoder-id="dmr"]');
    await expect(card).toHaveAttribute('data-runs-in', 'worker');
    // The loop's voice call, live: the group call of the stored LC.
    await expect(card.getByText('Group call 9 from 1234567').first()).toBeVisible({ timeout: 60_000 });
    await expect(card).toHaveAttribute('data-status', 'decoding');
    // The table holds one row per slot with the current or last call; the
    // voice call row (not the header, not the slot-2 system row) carries
    // the radio IDs, which appear in no other row.
    await showView(card, 'Table');
    const table = card.getByRole('table', { name: NAMES.dmr });
    const calls = table.getByRole('row').filter({ hasText: '1234567' });
    await expect(calls.first()).toContainText('1', { timeout: 30_000 });
    await expect(calls.first()).toContainText('9');
    expect(await axe.scan({ include: '[data-decoder-id="dmr"]' })).toEqual([]);
    // An export menu like any decoder's; no PNG, no Logbook action.
    await expect(card.getByRole('button', { name: /^Export/ })).toBeVisible();
    await expect(card.getByRole('button', { name: /PNG|Add to log/ })).toHaveCount(0);
    await expectFocusNotOnBody(page, 'the dmr card');
  });

  test('adsb with Mode A/C on: the squawk rows in the list only, exported with ADS-B', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    // ADS-B lives on the 1090 MHz capture: VFO A 600 kHz
    // above it centres the capture on exactly 1090.000 MHz.
    await tuneVfoTo(page, 'A', '1090.6');
    await rtlsdr.expectCentre(1_090_000_000);
    const card = await startDecoder(page, 'adsb');
    await expect(card).toHaveAttribute('data-runs-in', 'worker');
    // Off by default: the loop's replies are heard by no row.
    await expect(card.getByText(/Squawk 1234/).first()).toHaveCount(0);
    // The setting lives in the card's collapsed Settings: expand first.
    await card.locator('summary').click();
    await card.getByRole('checkbox', { name: /Mode A\/C/ }).check();
    await expect(card.getByRole('checkbox', { name: /Mode A\/C/ })).toBeChecked();
    // The dense train aggregates to one row with three replies.
    await showView(card, 'Messages');
    await expect(card.getByText(/Squawk 1234/).first()).toBeVisible({ timeout: 60_000 });
    await expect(card.getByText(/3 replies/).first()).toBeVisible({ timeout: 30_000 });
    await expect(card).toHaveAttribute('data-status', 'decoding');
    expect(await axe.scan({ include: '[data-decoder-id="adsb"]' })).toEqual([]);
    // List only: the aircraft table and the map never carry the code.
    await showView(card, 'Table');
    await expect(card.getByRole('table', { name: NAMES.adsb }).getByText(/Squawk 1234/)).toHaveCount(0);
    // The rows export with ADS-B's JSON (the adsb csv/json).
    const saved = await download(page, async () => {
      await card.getByRole('button', { name: /^Export/ }).click();
      await page.getByRole('button', { name: /^JSON/ }).click();
    });
    expect(saved.name).toMatch(/^ats-sdr-adsb-\d{8}T\d{6}Z\.json$/);
    expect(saved.bytes.toString('utf8')).toContain('1234');
    await expectFocusNotOnBody(page, 'the adsb card');
  });
});
