import { expect, test } from '../../support/bridge.mjs';
import { inboundAudio } from '../../support/rtcProbe.mjs';
import { connectRadio, expectAudioFlowing, generatedPassword, joinAs, openPanel, openShareDialog, startSharing } from '../../support/bridgeFlows.mjs';

// The host side of the remote bridge (spec section 4) against the fake radio
// and the relay: the Share dialog, the ramp to 47/63, the locks while
// sharing, Stop, and when "Share radio" is not offered.

const volumeWrites = async radio => (await radio.writes()).map(w => w.text).filter(text => text === 'V' || text === 'v');
const LOCKED_TOAST = 'The volume is locked at 75% while sharing.';

/** Shares, checks the Controls card shows the lock, clears the radio's write log; → the locked "Increase Volume" button. */
async function lockedVolumeUp(page, radio) {
  await connectRadio(page);
  await openShareDialog(page);
  await startSharing(page);
  const controls = page.getByRole('region', { name: 'Controls' });
  await expect(controls.getByRole('heading', { name: 'Volume · locked while sharing' })).toBeVisible();
  const up = controls.getByRole('button', { name: 'Increase Volume' });
  await expect(up).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByText(LOCKED_TOAST, { exact: true })).toHaveCount(0);
  await radio.clearWrites();
  return up;
}

test.describe('sharing the radio (host)', () => {
  // The modal "Sharing is on" dialog: a toast would sit under its backdrop, so the copy answers inside it. The
  // button keeps its name and swaps its icon; the dialog's live region says what was copied; the hidden password
  // is a real password input, so its text never sits in the page.
  test('Copy password in the "Sharing is on" dialog answers inside the dialog, and the hidden password is an input of type password', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await connectRadio(page);
    const setup = await openShareDialog(page);
    const password = await generatedPassword(page);
    await setup.getByRole('button', { name: 'Start sharing' }).click();
    const dialog = page.getByRole('dialog', { name: 'Sharing is on' });
    await expect(dialog).toBeVisible({ timeout: 15_000 });

    const field = dialog.getByTestId('bridge-password');
    await expect(field).toHaveAttribute('type', 'password');
    await expect(field).toHaveAttribute('readonly', '');
    await expect(dialog.getByText(password, { exact: false })).toHaveCount(0);
    expect(await dialog.evaluate(el => el.textContent)).not.toContain(password);

    const copy = dialog.getByRole('button', { name: 'Copy password' });
    await expect(copy.locator('svg')).toHaveClass(/lucide-copy/);
    await copy.click();
    await expect(dialog.getByTestId('bridge-copy-live')).toHaveText('Password copied');
    await expect(copy.locator('svg')).toHaveClass(/lucide-check/);
    await expect(dialog.getByRole('button', { name: 'Copied' })).toHaveCount(0);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(password);
    // said once, in the dialog's region: no copy toast under the backdrop
    await expect(page.getByText('Password copied')).toHaveCount(1);
  });

  test('the dialog checks readiness, ramps the volume to 47 of 63 and gives a link', async ({ page, radio, relay }) => {
    await connectRadio(page);
    expect((await radio.snapshot()).volume).toBe(35);
    const dialog = await openShareDialog(page);
    await expect(dialog.getByRole('combobox', { name: 'Audio input' })).toBeFocused();
    await expect(dialog.getByRole('switch', { name: 'Guests can control the radio' })).toHaveAttribute('aria-checked', 'false');
    await expect(dialog).toContainText('The radio volume will be set to 75% and locked while sharing. Up to 10 guests can listen at once.');
    await radio.clearWrites();

    const { link, password, roomId } = await startSharing(page);
    // Twelve single volume-up presses, nothing the other way: 35 → 47.
    expect(await volumeWrites(radio)).toEqual(Array(12).fill('V'));
    expect((await radio.snapshot()).volume).toBe(47);
    expect(roomId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(link).toBe(`${new URL(page.url()).origin}/en/remote#${roomId}`);
    // The room holds a hash of the host token; the password never reaches it.
    expect(relay.room(roomId).state.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(relay.log)).not.toContain(password);
    await expect(page.getByRole('button', { name: 'Sharing · 0 guests' })).toBeVisible();
  });

  // The control and the key each get a test of their own: one test with both
  // could not tell which of them was refused (the refusal toast shows at most
  // once per 6 s, VOLUME_REFUSED_TOAST_MS). The Controls card's own buttons do
  // nothing while locked: the note under the slider explains, and the button
  // points at it (aria-describedby). Only presses that reach ConnectionService's
  // gate (the key, the dock rail, the phone bar) get the toast.
  test('while sharing the volume is locked: a press on the control does nothing, and the control says why', async ({ page, radio }) => {
    const up = await lockedVolumeUp(page, radio);
    await expect(up).toHaveAccessibleDescription(/Locked at 75% \(47 of 63\) so guests hear a steady level\./);
    // aria-disabled, not disabled: still focusable, so force the click past Playwright's actionability check.
    await up.click({ force: true });
    // A press behind it in the command queue: once the radio has it, a volume
    // press made before it would have been written already.
    await page.getByRole('region', { name: 'Controls' }).getByRole('group', { name: 'Band', exact: true })
      .getByRole('button', { name: 'Next band', exact: true }).click();
    await radio.expectWritten('B');
    expect(await volumeWrites(radio)).toEqual([]);
    expect((await radio.snapshot()).volume).toBe(47);
    // No refusal toast for the card (the note and description explain); give a
    // late one time to show (toasts last at least 6 s, so it would still be up).
    await page.waitForTimeout(500);
    await expect(page.getByText(LOCKED_TOAST, { exact: true })).toHaveCount(0);
  });

  test('while sharing the volume is locked: the volume-up key is refused, the radio stays at 47', async ({ page, radio }) => {
    await lockedVolumeUp(page, radio);
    // ↑ is the volume-up shortcut; it acts from the page, not from a button.
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('ArrowUp');
    await expect(page.getByText(LOCKED_TOAST, { exact: true })).toBeVisible();
    expect(await volumeWrites(radio)).toEqual([]);
    expect((await radio.snapshot()).volume).toBe(47);
  });

  test('a turn of the radio\'s own knob is undone once the knob rests', async ({ page, radio }) => {
    await connectRadio(page);
    await openShareDialog(page);
    await startSharing(page);
    await radio.set({ volume: 30 });
    await expect(page.getByText('Volume set back to 75% — it was changed on the radio.', { exact: true })).toBeVisible({ timeout: 10_000 });
    expect((await radio.snapshot()).volume).toBe(47);
  });

  test('Stop asks first, ends the room and gives the volume controls back', async ({ page, relay }) => {
    await connectRadio(page);
    await openShareDialog(page);
    const { roomId } = await startSharing(page);
    const panel = await openPanel(page);
    await expect(panel).toContainText('Nobody is listening yet.');
    await panel.getByRole('button', { name: 'Stop sharing' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Stop sharing?' });
    await expect(confirm).toContainText('The link stops working. To share again you get a new link and password.');
    await confirm.getByRole('button', { name: 'Keep sharing' }).click();
    await expect(page.getByRole('button', { name: 'Sharing · 0 guests' })).toBeVisible();

    await panel.getByRole('button', { name: 'Stop sharing' }).click();
    await confirm.getByRole('button', { name: 'Stop sharing' }).click();
    await expect(page.getByText('Sharing stopped.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Sharing · / })).toHaveCount(0);
    await expect.poll(() => relay.room(roomId)).toMatchObject({ revoked: 1, state: { closed: true, tokenHash: null } });
    const controls = page.getByRole('region', { name: 'Controls' });
    await expect(controls.getByRole('heading', { name: 'Volume', exact: true })).toBeVisible();
    await expect(controls.getByRole('button', { name: 'Increase Volume' })).not.toHaveAttribute('aria-disabled', 'true');
  });

  test('"Mute this tab" silences the host\'s own playback while the guest keeps hearing the radio', async ({ page, guest }) => {
    await connectRadio(page);
    await openShareDialog(page);
    const { link, password } = await startSharing(page);
    await joinAs(guest.page, link, password);
    const hostAudio = page.locator('audio').first();
    await expect.poll(() => hostAudio.evaluate(el => el.muted)).toBe(false);
    const panel = await openPanel(page);
    const mute = panel.getByRole('switch', { name: 'Mute this tab' });
    await expect(mute).toHaveAttribute('aria-checked', 'false');
    await mute.click();
    await expect(mute).toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => hostAudio.evaluate(el => el.muted)).toBe(true);
    await expectAudioFlowing(guest.page);
    await expect.poll(async () => (await inboundAudio(guest.page))?.audioLevel ?? 0).toBeGreaterThan(0.05);
    // The share and the mute survive the language switch (the [locale] layout remounts).
    await page.keyboard.press('Escape');
    const banner = page.getByRole('banner');
    await banner.getByRole('button', { name: 'Language: English' }).click();
    await banner.getByRole('link', { name: 'Polski' }).click();
    await expect(page).toHaveURL(/\/pl$/);
    await expect(page.getByRole('button', { name: 'Udostępniasz · 1 gość' })).toBeVisible();
    await expect.poll(() => page.locator('audio').first().evaluate(el => el.muted)).toBe(true);
    await expectAudioFlowing(guest.page);
    await expect.poll(async () => (await inboundAudio(guest.page))?.audioLevel ?? 0).toBeGreaterThan(0.05);
    await page.getByRole('button', { name: 'Udostępniasz · 1 gość' }).click();
    const mutePl = page.getByRole('complementary', { name: 'Udostępnianie' }).getByRole('switch', { name: 'Wycisz tę kartę' });
    await expect(mutePl).toHaveAttribute('aria-checked', 'true');
    await mutePl.click();
    await expect(mutePl).toHaveAttribute('aria-checked', 'false');
    await expect.poll(() => page.locator('audio').first().evaluate(el => el.muted)).toBe(false);
  });

  test('leaving for the firmware installer asks first, and so does closing the tab', async ({ page, guest }) => {
    await connectRadio(page);
    await openShareDialog(page);
    const { link, password } = await startSharing(page);
    await joinAs(guest.page, link, password);
    const installer = page.getByRole('contentinfo').getByRole('link', { name: 'Firmware installer', exact: true });
    const ask = page.getByRole('alertdialog', { name: 'Stop sharing first?' });

    await installer.click();
    await expect(ask).toContainText('The firmware installer needs the radio’s port, so sharing has to stop. 1 guest will be disconnected.');
    await ask.getByRole('button', { name: 'Stay here' }).click();
    await expect(page).toHaveURL(/\/en$/);
    await expect(page.getByRole('button', { name: 'Sharing · 1 guest' })).toBeVisible();

    const dialogs = [];
    page.on('dialog', dialog => { dialogs.push(dialog.type()); void dialog.dismiss(); });
    await page.close({ runBeforeUnload: true });
    await expect.poll(() => dialogs).toEqual(['beforeunload']);
    expect(page.isClosed()).toBe(false);
    await expectAudioFlowing(guest.page);

    await installer.click();
    await ask.getByRole('button', { name: 'Stop and open installer' }).click();
    await expect(page).toHaveURL(/\/en\/firmware$/);
    await expect(guest.page.getByTestId('remote-guest')).toHaveAttribute('data-phase', 'stopped');
  });
});

test.describe('without TURN credentials', () => {
  test.use({ relayOptions: { turnError: 'missing-secrets' } });

  test('the host is warned that mobile guests may not connect; a nearby guest still does', async ({ page, guest }) => {
    await connectRadio(page);
    await openShareDialog(page);
    const { link, password } = await startSharing(page);
    const warning = 'Relay server unavailable: guests on mobile networks may not be able to connect.';
    // The toast. The closed sharing panel already holds the same words, hidden.
    await expect(page.getByText(warning, { exact: true }).filter({ visible: true })).toBeVisible();
    const panel = await openPanel(page);
    await expect(panel).toContainText(warning);
    await joinAs(guest.page, link, password);
  });
});

test.describe('when "Share radio" is not offered', () => {
  test('without a radio it is listed, unavailable, and says why', async ({ page }) => {
    await page.goto('/en');
    await page.getByRole('button', { name: 'Radio tools' }).click();
    const entry = page.getByRole('button', { name: /^Share radio/ });
    await expect(entry).toHaveAttribute('aria-disabled', 'true');
    // The description stays; the reason follows it (MenuButton).
    await expect(entry).toHaveAccessibleDescription(/^Listen from your phone or another device Connect a radio first$/);
    await entry.click({ force: true });
    await expect(page.getByRole('dialog', { name: 'Share radio' })).toHaveCount(0);
  });

  for (const [name, userAgentData] of [['a mobile browser (UA-CH mobile: true)', { mobile: true }], ['a browser without UA client hints', undefined]]) {
    test(`${name}: no "Share radio" at all`, async ({ page }) => {
      await page.addInitScript(value => {
        Object.defineProperty(navigator, 'userAgentData', { value, configurable: true });
      }, userAgentData);
      await connectRadio(page);
      await page.getByRole('button', { name: 'Radio tools' }).click();
      await expect(page.getByRole('button', { name: /^Decoder/ })).toBeVisible();
      await expect(page.getByRole('button', { name: /^Share radio/ })).toHaveCount(0);
    });
  }
});

test.describe('on a paced firmware', () => {
  test.use({ radioScenario: 'berndt' });

  test('Berndt: "Share radio" is listed but unavailable, with the reason', async ({ page }) => {
    await page.goto('/en');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    // Berndt is only ever a suggestion until the user confirms it.
    await page.getByRole('button', { name: 'Switch to Berndt firmware' }).click();
    await page.getByRole('button', { name: 'Radio tools' }).click();
    const entry = page.getByRole('button', { name: /^Share radio/ });
    await expect(entry).toHaveAttribute('aria-disabled', 'true');
    // The description stays; the reason follows it (MenuButton).
    await expect(entry).toHaveAccessibleDescription(/^Listen from your phone or another device Not available for this firmware$/);
    await entry.click({ force: true });
    await expect(page.getByRole('dialog', { name: 'Share radio' })).toHaveCount(0);
  });
});
