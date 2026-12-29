// App code (not a port).
import { expect, test } from '../../support/test.mjs';
import { decoderNames, expectFocusNotOnBody, pair, startDecoder, tuneVfoTo } from '../../support/sdr.mjs';

// DMR Tier I, dPMR and D-STAR end to end against the fake stick's `decodersDpmrDstar`
// antenna (e2e/support/fakeRtlsdr.mjs, createDpmrDstarModulator: copies of the unit tests'
// generators, data in fakeDpmrDstarLoops.mjs): a DMR Tier I continuous channel on
// 439.000 MHz (colour code 3, a direct-mode group voice call in a 480 ms
// loop; the responsibility notice comes first, then an export like any decoder's), a dPMR
// group call on 446.100 MHz and a D-STAR DV packet on 439.525 MHz (each
// its own page, so each asks for the notice). Every ID and callsign is made up. Nothing else on the antenna.

test.use({ rtlsdrScenario: 'decodersDpmrDstar' });

const NAMES = decoderNames();

async function showView(card, name) {
  const views = card.getByRole('group', { name: 'View' });
  await views.getByRole('button', { name }).click();
  await expect(views.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
}

function expectExportNoPng(card) {
  return (async () => {
    // An export menu like any decoder's; no PNG, no Logbook action.
    await expect(card.getByRole('button', { name: /^Export/ })).toBeVisible();
    await expect(card.getByRole('button', { name: /PNG|Add to log/ })).toHaveCount(0);
  })();
}

async function expectNoMap(card) {
  // None of the three has a map view (list + table only): no Map button.
  await expect(card.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Map' })).toHaveCount(0);
}

test.describe('RTL-SDR decoders (desktop): DMR Tier I, dPMR, D-STAR', () => {
  test('dmr Tier I on 439.000 MHz: the notice first, the live direct-mode call and table, an export menu', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '439', 'nfm');
    const notice = await startDecoder(page, 'dmr', 'active', { notice: 'leave' });
    await expect(notice).toContainText('ATS Mini Controller is a tool for receiving radio signals.');
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await notice.getByRole('button', { name: 'I understand' }).click();
    await expect(notice).toBeHidden();
    const card = page.getByTestId('sdr-output-bar').locator('[data-decoder-id="dmr"]');
    await expect(card).toHaveAttribute('data-runs-in', 'worker');
    // The loop's voice call, live: the group call of the stored LC, flagged Tier I direct mode.
    await expect(card.getByText('Group call 610 from 3120007').first()).toBeVisible({ timeout: 60_000 });
    await expect(card.getByText('Tier I direct mode').first()).toBeVisible({ timeout: 30_000 });
    await expect(card).toHaveAttribute('data-status', 'decoding');
    expect(await axe.scan({ include: '[data-decoder-id="dmr"]' })).toEqual([]);
    // The table carries the call's slot and radio IDs (the Tier I mode rides
    // the snapshot cells, covered by tests/unit/sdrDecoderDmrTier1.test.js).
    await showView(card, 'Table');
    const table = card.getByRole('table', { name: NAMES.dmr });
    const calls = table.getByRole('row').filter({ hasText: '3120007' });
    await expect(calls.first()).toContainText('610', { timeout: 30_000 });
    expect(await axe.scan({ include: '[data-decoder-id="dmr"]' })).toEqual([]);
    await expectNoMap(card);
    await expectExportNoPng(card);
    await expectFocusNotOnBody(page, 'the dmr card');
  });

  test('dpmr on 446.100 MHz: the notice first, the live group call and end row, an export menu', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '446.1', 'nfm');
    const notice = await startDecoder(page, 'dpmr', 'active', { notice: 'leave' });
    await expect(notice).toContainText('ATS Mini Controller is a tool for receiving radio signals.');
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await notice.getByRole('button', { name: 'I understand' }).click();
    await expect(notice).toBeHidden();
    const card = page.getByTestId('sdr-output-bar').locator('[data-decoder-id="dpmr"]');
    await expect(card).toHaveAttribute('data-runs-in', 'main');
    // The loop's group call, live, and the end row closing it.
    await expect(card.getByText('Group call 3120101 from 3120202').first()).toBeVisible({ timeout: 60_000 });
    await expect(card.getByText('End of transmission').first()).toBeVisible({ timeout: 30_000 });
    await expect(card).toHaveAttribute('data-status', 'decoding');
    expect(await axe.scan({ include: '[data-decoder-id="dpmr"]' })).toEqual([]);
    // The table holds one row per kind with the radio IDs.
    await showView(card, 'Table');
    const table = card.getByRole('table', { name: NAMES.dpmr });
    const calls = table.getByRole('row').filter({ hasText: '3120202' });
    await expect(calls.first()).toContainText('3120101', { timeout: 30_000 });
    expect(await axe.scan({ include: '[data-decoder-id="dpmr"]' })).toEqual([]);
    await expectNoMap(card);
    await expectExportNoPng(card);
    await expectFocusNotOnBody(page, 'the dpmr card');
  });

  test('dstar on 439.525 MHz: the notice first, the live direct call with slow data, an export menu', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '439.525', 'nfm');
    const notice = await startDecoder(page, 'dstar', 'active', { notice: 'leave' });
    await expect(notice).toContainText('ATS Mini Controller is a tool for receiving radio signals.');
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await notice.getByRole('button', { name: 'I understand' }).click();
    await expect(notice).toBeHidden();
    const card = page.getByTestId('sdr-output-bar').locator('[data-decoder-id="dstar"]');
    await expect(card).toHaveAttribute('data-runs-in', 'main');
    // The loop's packet, live: the direct call with its slow-data bytes.
    await expect(card.getByText('Call SP0ABC → CQCQCQ via direct').first()).toBeVisible({ timeout: 60_000 });
    await expect(card.getByText('0A 0B 0C').first()).toBeVisible({ timeout: 30_000 });
    await expect(card).toHaveAttribute('data-status', 'decoding');
    expect(await axe.scan({ include: '[data-decoder-id="dstar"]' })).toEqual([]);
    // The table holds the call with the callsigns.
    await showView(card, 'Table');
    const table = card.getByRole('table', { name: NAMES.dstar });
    const calls = table.getByRole('row').filter({ hasText: 'SP0ABC' });
    await expect(calls.first()).toContainText('CQCQCQ', { timeout: 30_000 });
    expect(await axe.scan({ include: '[data-decoder-id="dstar"]' })).toEqual([]);
    await expectNoMap(card);
    await expectExportNoPng(card);
    await expectFocusNotOnBody(page, 'the dstar card');
  });
});
