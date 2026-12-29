// App code (not a port).
import { expect, test } from '../../support/test.mjs';
import { decoderNames, expectFocusNotOnBody, pair, startDecoder, tuneVfoTo } from '../../support/sdr.mjs';

// The TETRA decoder end to end against the fake stick's `decodersTetra`
// antenna (e2e/support/fakeRtlsdr.mjs, createTetraModulator: a copy of the unit tests'
// generator, data in fakeTetraLoops.mjs): a made-up TETRA V+D cell
// (MCC 144, MNC 1, LA 6699) in a 2.040 s loop on 391.500 MHz (π/4-DQPSK at
// 18 000 sym/s; the responsibility notice comes first, then an export like any decoder's). The
// loop carries synchronisation bursts, cell info on FN18, a group call and
// two neighbour cells on the MCCH. TETRA has no map view (registry views
// ['list', 'table']), so there is no map twin to check.

test.use({ rtlsdrScenario: 'decodersTetra' });

const NAMES = decoderNames();

async function showView(card, name) {
  const views = card.getByRole('group', { name: 'View' });
  await views.getByRole('button', { name }).click();
  await expect(views.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
}

test.describe('RTL-SDR decoders (desktop): TETRA', () => {
  test('tetra on 391.500 MHz: the notice first, the live call and neighbours, the cell table, an export menu', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '391.5', 'nfm');
    const notice = await startDecoder(page, 'tetra', 'active', { notice: 'leave' });
    await expect(notice).toContainText('ATS Mini Controller is a tool for receiving radio signals.');
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await notice.getByRole('button', { name: 'I understand' }).click();
    await expect(notice).toBeHidden();
    const card = page.getByTestId('sdr-output-bar').locator('[data-decoder-id="tetra"]');
    await expect(card).toHaveAttribute('data-runs-in', 'worker');
    // The loop's call, live: set-up and connected on the MCCH.
    await expect(card.getByText('Call 7 from 2000001').first()).toBeVisible({ timeout: 60_000 });
    await expect(card).toHaveAttribute('data-status', 'decoding');
    // The neighbour cells and the location-update accept ride the list too.
    await expect(card.getByText('Neighbour carrier 3661').first()).toBeVisible({ timeout: 30_000 });
    await expect(card.getByText('Neighbour carrier 3662').first()).toBeVisible({ timeout: 30_000 });
    await expect(card.getByText('Location update accepted').first()).toBeVisible({ timeout: 30_000 });
    expect(await axe.scan({ include: '[data-decoder-id="tetra"]' })).toEqual([]);
    // The cells table holds the loop's cell: MCC 144, MNC 1, LA 6699, its
    // main carrier computed from the SYSINFO (TS 100 392-15):
    // downlink 391.500 MHz, uplink 381.500 MHz; no encryption service.
    await showView(card, 'Table');
    const table = card.getByRole('table', { name: NAMES.tetra });
    const cells = table.getByRole('row').filter({ hasText: '6699' });
    await expect(cells.first()).toContainText('144', { timeout: 30_000 });
    await expect(cells.first()).toContainText('391.500 MHz');
    await expect(cells.first()).toContainText('381.500 MHz');
    expect(await axe.scan({ include: '[data-decoder-id="tetra"]' })).toEqual([]);
    // No map view for TETRA (list + table only): no Map button, no map.
    await expect(card.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Map' })).toHaveCount(0);
    // An export menu like any decoder's; no PNG, no Logbook action.
    await expect(card.getByRole('button', { name: /^Export/ })).toBeVisible();
    await expect(card.getByRole('button', { name: /PNG|Add to log/ })).toHaveCount(0);
    await expectFocusNotOnBody(page, 'the tetra card');
  });
});
