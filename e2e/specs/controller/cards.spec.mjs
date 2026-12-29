import { expect, test } from '../../support/test.mjs';

// The redesign's controller cards against the fake ATS Mini: connect and
// disconnect, the display and its capture, tuning, and the controls.

const desktop = page => page.viewportSize().width >= 1280;

async function connect(page) {
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  // The status bar shows the link as soon as the port opens; tuning needs
  // the first status frame, which the display shows.
  await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
}

test.describe('controller cards', () => {
  test('connect from the Connect card, disconnect from the connection menu', async ({ page, radio }) => {
    test.skip(!desktop(page), 'the connection menu lives in the desktop status bar');
    await page.goto('/en');
    const card = page.getByRole('region', { name: 'Connect your ATS Mini' });
    await expect(card.getByRole('radio', { name: /USB serial/ })).toBeChecked();
    await card.getByRole('button', { name: 'Connect' }).click();
    await expect(card).toBeHidden();
    const display = page.getByRole('region', { name: 'Radio display' });
    await expect(display.getByRole('definition').first()).toContainText('103.90 MHz');
    expect((await radio.snapshot()).connectedVia).toBe('usb');

    await page.getByRole('button', { name: /^Connection: USB · 115200/ }).click();
    await expect(page.getByText('Firmware: Official (esp32-si4732/ats-mini)')).toBeVisible();
    await page.getByRole('button', { name: 'Disconnect' }).click();
    await expect(page.getByRole('region', { name: 'Connect your ATS Mini' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Radio status' })).toContainText('Not connected');
  });

  test('mobile: Bluetooth LE through the same card', async ({ page, radio }) => {
    test.skip(desktop(page), 'mobile');
    await page.goto('/en');
    // The native radio is visually hidden inside its card; people press the card.
    await page.getByRole('region', { name: 'Connect your ATS Mini' }).getByText('Bluetooth LE', { exact: true }).click();
    await expect(page.getByRole('radio', { name: /Bluetooth LE/ })).toBeChecked();
    await expect(page.getByRole('combobox', { name: 'Baud rate' })).toBeHidden();
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    // The top bar's connection chip (the device switcher's subtitle also says "Bluetooth").
    await expect(page.getByRole('banner').locator('[data-state="connected"]', { hasText: /^Bluetooth$/ })).toBeVisible();
    expect((await radio.snapshot()).connectedVia).toBe('ble');
  });

  test('capture: one announcement, and the image is described by the radio state', async ({ page, radio }) => {
    await connect(page);
    await page.getByRole('button', { name: 'Capture' }).click();
    await radio.expectWritten('C');
    const display = page.getByRole('region', { name: 'Radio display' });
    await expect(display.getByRole('status').filter({ hasText: /Screen capture/ })).toHaveText('Screen capture complete.');
    await expect(display.getByRole('img', { name: /Radio screen: 103\.90 MHz, FM, VHF, signal 42 dBµV/ })).toBeVisible();
    await expect(display).toContainText(/captured \d\d:\d\d:\d\d UTC/);
  });

  test.describe('firmware 2.41', () => {
    test.use({ radioScenario: 'official241' });

    test('capture: the binary `c`, and nothing of the slow-capture UI', async ({ page, radio }) => {
      // connect() waits for the first status frame, which carries the version.
      await connect(page);
      await page.getByRole('button', { name: 'Capture' }).click();
      const display = page.getByRole('region', { name: 'Radio display' });
      await expect(display.getByRole('status').filter({ hasText: /Screen capture/ })).toHaveText('Screen capture complete.');
      expect(await radio.written()).toContain('c');
      expect(await radio.written()).not.toContain('C');
      await expect(display.getByRole('img', { name: /Radio screen: 103\.90 MHz, FM, VHF/ })).toBeVisible();
      // Fast like hex: auto-capture stays, no warning, no Cancel.
      await expect(display.getByRole('switch', { name: 'Auto-capture' })).toBeVisible();
      await expect(display).not.toContainText('Screen captures on this firmware are slow');
      await expect(display.getByRole('button', { name: 'Cancel screenshot capture' })).toHaveCount(0);
    });

    test('auto-capture starts on over USB, and the first frame fills the panel', async ({ page, radio }) => {
      await connect(page);
      const display = page.getByRole('region', { name: 'Radio display' });
      await expect(display.getByRole('switch', { name: 'Auto-capture' })).toBeChecked();
      await expect(display.getByRole('img', { name: /Radio screen: 103\.90 MHz, FM, VHF/ })).toBeVisible();
      expect(await radio.written()).toContain('c');
    });

    test.describe('a radio just switched on', () => {
      // The firmware boots with its status stream off; the app switches it on
      // about two seconds in, after the connection's own capture request.
      test.use({ radioConfig: { streaming: false } });

      test('the first frame still brings the first capture, with no action taken', async ({ page, radio }) => {
        await page.goto('/en');
        await page.getByRole('button', { name: 'Connect', exact: true }).click();
        const display = page.getByRole('region', { name: 'Radio display' });
        await expect(display.getByRole('img', { name: /Radio screen: 103\.90 MHz, FM, VHF/ })).toBeVisible({ timeout: 15_000 });
        const written = await radio.written();
        expect(written).toContain('t');
        expect(written.match(/c/g)).toHaveLength(1);
      });
    });

    test('a typed frequency brings a fresh capture once the radio is there', async ({ page, radio }) => {
      await connect(page);
      const display = page.getByRole('region', { name: 'Radio display' });
      await expect(display.getByRole('status').filter({ hasText: /Screen capture/ })).toHaveText('Screen capture complete.');
      if (!desktop(page) && page.viewportSize().width < 640) await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Tune' }).click();
      const input = page.getByRole('region', { name: 'Tune', exact: true }).getByRole('textbox', { name: 'Frequency' });
      await input.fill('101.1');
      await input.press('Enter');
      await expect.poll(async () => (await radio.snapshot()).frequencyHz).toBe(101100000);
      // The image's alt text follows the status frames, not the image, so the
      // capture is asserted on the wire: a `c` after the tune command.
      await radio.expectWritten(/F101100000\r.*c/s);
    });

    test('auto-capture stays off over Bluetooth', async ({ page, radio }) => {
      await page.goto('/en');
      // The native radio is visually hidden inside its card; people press the card.
      await page.getByRole('region', { name: 'Connect your ATS Mini' }).getByText('Bluetooth LE', { exact: true }).click();
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      const display = page.getByRole('region', { name: 'Radio display' });
      // The first frame carries 2.41; the default is decided by then.
      await expect(display).toContainText('103.90 MHz');
      expect((await radio.snapshot()).connectedVia).toBe('ble');
      await expect(display.getByRole('switch', { name: 'Auto-capture' })).not.toBeChecked();
    });
  });

  test('auto-capture off: the drawn screen; a capture shows until the radio changes, then the drawn screen again', async ({ page, radio }) => {
    await connect(page);
    const display = page.getByRole('region', { name: 'Radio display' });
    const image = display.getByRole('img', { name: /Radio screen: / });
    await expect(display.getByRole('switch', { name: 'Auto-capture' })).not.toBeChecked();
    await expect(image).toHaveCount(0);
    await expect(display.locator('figure')).toContainText('103.90');
    await expect(display).not.toContainText(/captured \d\d:/);
    await display.getByRole('button', { name: 'Capture' }).click();
    await expect(image).toBeVisible();
    await expect(display).toContainText(/captured \d\d:\d\d:\d\d UTC/);
    // A tune is a change of state: the capture is stale at once.
    if (!desktop(page) && page.viewportSize().width < 640) await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Tune' }).click();
    const tune = page.getByRole('region', { name: 'Tune', exact: true });
    await tune.getByRole('radio', { name: 'MHz' }).click();
    await tune.getByRole('textbox', { name: 'Frequency' }).fill('101.1');
    await tune.getByRole('textbox', { name: 'Frequency' }).press('Enter');
    await expect.poll(async () => (await radio.snapshot()).frequencyHz).toBe(101100000);
    await expect(image).toHaveCount(0);
    await expect(display).not.toContainText(/captured \d\d:/);
  });

  test('tune: a typed frequency goes out as one fast-tune command', async ({ page, radio }) => {
    await connect(page);
    if (!desktop(page) && page.viewportSize().width < 640) await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Tune' }).click();
    const tune = page.getByRole('region', { name: 'Tune', exact: true });
    await tune.getByRole('radio', { name: 'MHz' }).click();
    await tune.getByRole('textbox', { name: 'Frequency' }).fill('101.1');
    await tune.getByRole('textbox', { name: 'Frequency' }).press('Enter');
    await radio.expectWritten('F101100000\r');
    await expect.poll(async () => (await radio.snapshot()).frequencyHz).toBe(101100000);
    // Remembered: the history button beside Tune lists it (on a phone the
    // Tune sheet closed when the tune started: open it again).
    if (page.viewportSize().width < 640) await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Tune' }).click();
    await tune.getByRole('button', { name: 'Recent' }).click();
    await expect(tune.getByRole('button', { name: /101\.10 MHz/ })).toBeVisible();
  });

  test('controls: a stepper press reaches the radio and comes back in the readings', async ({ page, radio }) => {
    await connect(page);
    const controls = page.getByRole('region', { name: 'Controls' });
    await controls.getByRole('group', { name: 'Band', exact: true }).getByRole('button', { name: 'Next band', exact: true }).click();
    await radio.expectWritten('B');
    await expect(controls.getByRole('group', { name: 'Band', exact: true })).toContainText('ALL');
    await controls.getByRole('button', { name: 'Increase Volume' }).click();
    await expect.poll(async () => (await radio.snapshot()).volume).toBe(36);
    await expect(controls.getByRole('slider', { name: 'Volume' })).toHaveAttribute('aria-valuetext', '36 of 63');
  });

  test('quick band: one chip switches the radio to that band', async ({ page, radio }) => {
    await connect(page);
    if (page.viewportSize().width < 640) await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Tune' }).click();
    const tune = page.getByRole('region', { name: 'Tune', exact: true });
    await expect(tune.getByRole('button', { name: 'Switch to the FM band' })).toHaveAttribute('aria-pressed', 'true');
    await tune.getByRole('button', { name: 'Switch to the 31 m band' }).click();
    await expect.poll(async () => (await radio.snapshot()).band, { timeout: 15_000 }).toBe('31M');
    // A band change is a tune: on a phone the sheet closed; open it to read the chips.
    if (page.viewportSize().width < 640) await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Tune' }).click();
    await expect(tune.getByRole('button', { name: 'Switch to the 31 m band' })).toHaveAttribute('aria-pressed', 'true');
  });
});

test.describe('controller cards on a paced firmware', () => {
  test.use({ radioScenario: 'berndt' });

  test('the Controls card shows the command gap as a timer, not a live region', async ({ page }) => {
    await page.goto('/en');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    // Berndt is only ever a suggestion until the user confirms it.
    await page.getByRole('button', { name: 'Switch to Berndt firmware' }).click();
    const controls = page.getByRole('region', { name: 'Controls' });
    await expect(controls).toContainText('This firmware accepts about one command every 5 s.');
    const timer = controls.getByRole('timer');
    await expect(timer).toHaveText('');

    const list = controls.getByRole('button', { name: 'Show station list' });
    await list.click();
    await list.click();
    // The second press waits in the pacer; the countdown says for how long,
    // and every command button is described by it.
    await expect(timer).toHaveText(/^Next command in [1-6] s…$/);
    await expect(list).toHaveAccessibleDescription(/Next command in [1-6] s…/);
    await expect(controls.getByRole('status').filter({ hasText: /Command queued/ })).toHaveCount(1);
  });
});

