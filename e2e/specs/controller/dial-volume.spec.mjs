import { expect, test } from '../../support/test.mjs';

// Official firmware 2.49+ can set the radio's dial to volume ("Dial: Volume",
// hold Volume in the menu). Then the remote R / r the app tunes with move the
// volume instead. The app notices after the first turn, refuses the next ones,
// puts the volume back and says how to switch the radio back.

const BANNER = 'The radio’s dial controls the volume';

async function connect(page) {
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
}

async function turn(page, key = 'ArrowRight') {
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  await page.keyboard.press(key);
}

test.describe('radio dial set to volume (2.50)', () => {
  test.use({ radioScenario: 'officialDialVolume' });

  test('one turn reveals it: the banner explains, the volume comes back, later turns stay home', async ({ page, radio, axe }) => {
    await connect(page);
    await radio.clearWrites();
    await turn(page);
    const banner = page.getByRole('status').filter({ hasText: BANNER });
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Dial: Frequency');
    await expect.poll(async () => (await radio.snapshot()).volume).toBe(35);
    expect((await radio.snapshot()).frequencyHz).toBe(103_900_000);

    await radio.clearWrites();
    await turn(page);
    await turn(page, 'ArrowLeft');
    await page.waitForTimeout(600);
    expect(await radio.written()).not.toMatch(/[Rr]/);
    expect((await radio.snapshot()).volume).toBe(35);

    expect(await axe.scan({ include: '[data-dial-volume-banner]' })).toEqual([]);
  });

  test('switched back on the radio, “The dial tunes again” lets the keys tune', async ({ page, radio }) => {
    await connect(page);
    await turn(page);
    const banner = page.getByRole('status').filter({ hasText: BANNER });
    await expect(banner).toBeVisible();
    await expect.poll(async () => (await radio.snapshot()).volume).toBe(35);

    await radio.set({ dialVolume: false });
    await banner.getByRole('button', { name: 'The dial tunes again' }).click();
    await expect(banner).toBeHidden();
    await expect(page.locator('#main-content')).toBeFocused();

    await radio.clearWrites();
    await page.keyboard.press('ArrowRight');
    await radio.expectWritten('R');
    await expect.poll(async () => (await radio.snapshot()).frequencyHz).not.toBe(103_900_000);
    await expect(banner).toBeHidden();
  });
});

test.describe('radio dial on tuning (2.50)', () => {
  test.use({ radioScenario: 'official250' });

  test('turns tune and nothing is said', async ({ page, radio }) => {
    await connect(page);
    await turn(page);
    await expect.poll(async () => (await radio.snapshot()).frequencyHz).not.toBe(103_900_000);
    await page.waitForTimeout(600);
    await expect(page.getByText(BANNER)).toHaveCount(0);
    expect((await radio.snapshot()).volume).toBe(35);
  });
});
