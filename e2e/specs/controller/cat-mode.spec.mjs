import { expect, test } from '../../support/test.mjs';

// Official firmware 2.47+ can set its port to CAT TS-2000, where it speaks
// Kenwood CAT and never sends the Ad hoc status stream. The app's CAT probe
// (`?;`, harmless in Ad hoc) draws the Kenwood error reply, and the banner
// names the mode instead of the generic "no reply".

test.describe('radio in CAT TS-2000 mode', () => {
  test.use({ radioScenario: 'officialCat' });

  test('the banner says the port is in CAT mode and how to fix it', async ({ page, radio }) => {
    await page.goto('/en');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    const banner = page.getByRole('status').filter({ hasText: 'The radio is in CAT mode' });
    await expect(banner).toBeVisible({ timeout: 15_000 });
    await expect(banner).toContainText('Settings → USB Port → Ad hoc');
    await expect(page.getByText('No reply from the radio')).toHaveCount(0);
    expect(await radio.written()).toContain('?;');
  });
});
