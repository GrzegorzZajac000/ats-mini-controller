import { expect, scanAxe, test } from '../../support/bridge.mjs';
import {
  connectRadio, connectWith, dismissToasts, expectPasswordError, generatedPassword, joinAs, openLink, openPanel, openShareDialog, phaseOf,
  roomFor, settle, startSharing, WRONG_PASSWORD,
} from '../../support/bridgeFlows.mjs';
import { blockIce, closeCtl, refusePlay } from '../../support/rtcProbe.mjs';

// WCAG 2.2 AA (axe) over every remote bridge surface: the host's Share dialog
// in each stage, both confirmations, the sharing panel and the locked volume;
// every guest screen at 390 px (Android phone) and 1440 px, and the password
// form and the listener once more at 320 px (reflow). The `bridge` project
// runs this in the dark theme, `bridge-light` in the light one.
//
// Guest screens that need no radio come from browserless peers in the relay
// (virtualHost / virtualGuest, the real RoomCore in between).

const clean = async (page, include) => {
  // Behind a modal dialog the toasts are inert (and the scan is scoped to the dialog).
  if (include !== 'dialog[open]') await dismissToasts(page);
  await settle(page);
  expect(await scanAxe(page, include ? { include } : {})).toEqual([]);
};

test.describe('remote bridge accessibility: host', () => {
  test('the Share dialog in every stage, the panel, the locked volume and both confirmations', async ({ page, relay, guest }) => {
    test.setTimeout(90_000);
    await connectRadio(page);
    const dialog = await openShareDialog(page);
    const password = await generatedPassword(page);
    await clean(page, 'dialog[open]');

    // Error: the sharing server cannot be reached (the claim never gets a hello).
    relay.refuse('host');
    await dialog.getByRole('button', { name: 'Start sharing' }).click();
    await expect(dialog).toContainText('Can’t reach the sharing server. Try again in a moment.', { timeout: 25_000 });
    await clean(page, 'dialog[open]');

    // Starting: the room's answer is parked, so the steps stay on screen.
    relay.accept('host');
    const claim = relay.hold(({ role, msg }) => role === 'host' && msg?.t === 'claim');
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await expect(dialog.getByRole('progressbar', { name: 'Volume' })).toBeVisible();
    await expect.poll(() => claim.count).toBe(1);
    await clean(page, 'dialog[open]');
    claim.release();

    const active = page.getByRole('dialog', { name: 'Sharing is on' });
    await expect(active).toBeVisible();
    await expect(active.getByRole('img', { name: 'QR code for the share link' })).toBeVisible();
    await clean(page, 'dialog[open]');
    const link = await active.getByRole('textbox', { name: 'Link' }).inputValue();
    await active.getByRole('button', { name: 'Done' }).click();

    // The controller while sharing: the chip and the locked volume controls.
    // The lock is in force first, so the scan below is of the locked state.
    const controls = page.getByRole('region', { name: 'Controls' });
    await expect(controls.getByRole('slider', { name: 'Volume' })).toHaveAttribute('aria-disabled', 'true');
    await expect(controls.getByText('Locked at 75% (47 of 63) so guests hear a steady level.', { exact: true })).toBeVisible();
    await clean(page, 'main');
    await clean(page, '[aria-controls="bridge-sharing-panel"]');

    // The panel with a guest who controls the radio.
    await joinAs(guest.page, link, password);
    const panel = await openPanel(page);
    await panel.getByRole('switch', { name: 'Guests can control the radio' }).click();
    await guest.page.getByRole('region', { name: 'Control', exact: true }).getByRole('button', { name: 'Next band', exact: true }).click();
    await expect(panel.getByRole('button', { name: 'Take control back from Guest 1' })).toBeVisible();
    await clean(page, '#bridge-sharing-panel');

    await panel.getByRole('button', { name: 'Stop sharing' }).click();
    const stop = page.getByRole('alertdialog', { name: 'Stop sharing?' });
    await expect(stop).toBeVisible();
    await clean(page, 'dialog[open]');
    await stop.getByRole('button', { name: 'Keep sharing' }).click();

    await page.getByRole('contentinfo').getByRole('link', { name: 'Firmware installer', exact: true }).click();
    const firmware = page.getByRole('alertdialog', { name: 'Stop sharing first?' });
    await expect(firmware).toBeVisible();
    await clean(page, 'dialog[open]');
    await firmware.getByRole('button', { name: 'Stay here' }).click();
  });
});

for (const device of ['phone', 'desktop']) {
  test.describe(`remote bridge accessibility: guest on a ${device}`, () => {
    test.use({ guestDevice: device });

    test('screens without a radio: invalid link, password, ended, connecting, busy wait, host away, full, version, server', async ({ relay, guest }) => {
      test.setTimeout(60_000);
      const g = guest.page;
      const phase = phaseOf(g);

      await openLink(g, '/en/remote');
      await expect(phase).toHaveAttribute('data-phase', 'invalid');
      await clean(g);

      await openLink(g, `/en/remote#${roomFor('a11yEnded')}`);
      await expect(phase).toHaveAttribute('data-phase', 'password');
      // "password" is also the pending page's phase (form disabled until GuestApp runs): scan the live form.
      await expect(g.getByLabel('Password', { exact: true })).toBeEnabled();
      await clean(g);
      await connectWith(g, WRONG_PASSWORD);
      await expect(phase).toHaveAttribute('data-phase', 'ended');
      await clean(g);

      // A host that never answers: the guest waits on "Checking the password".
      relay.virtualHost(roomFor('a11ySilent'));
      await openLink(g, `/en/remote#${roomFor('a11ySilent')}`);
      await connectWith(g, WRONG_PASSWORD);
      await expect(phase).toHaveAttribute('data-phase', 'connecting');
      await clean(g);
      await g.getByRole('button', { name: 'Cancel' }).click();
      await expect(phase).toHaveAttribute('data-phase', 'password');

      // A host busy letting someone else in refuses every join as `busy`: the guest
      // stays on the connecting screen and retries by itself (the 135 s timeout
      // and its error screen are covered by unit tests).
      relay.virtualHost(roomFor('a11yBusy'), { onJoin: (guestId, host) => host.say({ t: 'reject', guestId, reason: 'busy', retryAfter: 1 }) });
      await openLink(g, `/en/remote#${roomFor('a11yBusy')}`);
      await connectWith(g, WRONG_PASSWORD);
      await expect(g.getByText('The radio is busy letting someone else in — trying again…', { exact: true })).toBeVisible();
      await expect(phase).toHaveAttribute('data-phase', 'connecting');
      await clean(g);
      await g.getByRole('button', { name: 'Cancel' }).click();
      await expect(phase).toHaveAttribute('data-phase', 'password');

      relay.virtualHost(roomFor('a11yAway')).hangUp();
      await openLink(g, `/en/remote#${roomFor('a11yAway')}`);
      await connectWith(g, WRONG_PASSWORD);
      await expect(phase).toHaveAttribute('data-phase', 'waitingHost');
      await clean(g);

      relay.virtualHost(roomFor('a11yFull'), { onJoin: (guestId, host) => host.say({ t: 'admit', guestId }) });
      for (let i = 0; i < 10; i += 1) relay.virtualGuest(roomFor('a11yFull'));
      await openLink(g, `/en/remote#${roomFor('a11yFull')}`);
      await connectWith(g, WRONG_PASSWORD);
      await expect(g.getByRole('heading', { name: 'No free place' })).toBeVisible();
      await clean(g);

      relay.virtualHost(roomFor('a11yVersion'), { onJoin: (guestId, host) => host.say({ t: 'reject', guestId, reason: 'protocol' }) });
      await openLink(g, `/en/remote#${roomFor('a11yVersion')}`);
      await connectWith(g, WRONG_PASSWORD);
      await expect(g.getByRole('heading', { name: 'Different app versions' })).toBeVisible();
      await clean(g);

      relay.refuse('guest');
      await openLink(g, `/en/remote#${roomFor('a11yDown')}`);
      await connectWith(g, WRONG_PASSWORD);
      await expect(g.getByRole('heading', { name: 'Can’t reach the sharing server' })).toBeVisible({ timeout: 15_000 });
      await clean(g);
    });

    test('screens with a radio: a wrong-password wait, tap to play, listening, controlling, held by another guest, reconnecting, kicked, stopped', async ({ page, relay, guest, guests }) => {
      test.setTimeout(120_000);
      await connectRadio(page);
      await openShareDialog(page);
      const { link, password } = await startSharing(page);
      const g = guest.page;
      const phase = phaseOf(g);
      const connect = g.getByRole('button', { name: 'Connect', exact: true });

      // Seven wrong passwords: from the fifth the host makes the guest wait (1, 2, then 4 s).
      await openLink(g, link);
      for (let n = 1; n <= 7; n += 1) {
        await expect(connect).toBeEnabled({ timeout: 10_000 });
        await connectWith(g, WRONG_PASSWORD);
        await expect.poll(() => relay.frames('out', 'rejected').filter(f => f.msg.reason === 'password').length).toBe(n);
      }
      await expectPasswordError(g, 'Wrong password. You can try again in 4 s.');
      await clean(g);

      // The browser refuses to play without a tap.
      await expect(connect).toBeEnabled({ timeout: 10_000 });
      await refusePlay(g);
      await connectWith(g, password);
      await expect(phase).toHaveAttribute('data-phase', 'listening', { timeout: 15_000 });
      const tap = g.getByRole('region', { name: 'Tap to start the sound' });
      await expect(tap).toBeVisible();
      await clean(g);
      await refusePlay(g, false);
      await tap.getByRole('button', { name: 'Play' }).click();
      await expect(tap).toHaveCount(0);

      await expect(g.getByText('The host allows listening only.', { exact: true })).toBeVisible();
      await clean(g);

      const panel = await openPanel(page);
      await panel.getByRole('switch', { name: 'Guests can control the radio' }).click();
      const control = g.getByRole('region', { name: 'Control', exact: true });
      await control.getByRole('button', { name: 'Next band', exact: true }).click();
      await expect(control.getByText('You are controlling', { exact: true })).toBeVisible();
      // The guest's "Band: ALL." change is announced in the visually hidden status region (no visible toast any more); it arrives after the control state.
      await expect(g.getByTestId('guest-changes')).toHaveText(/Band: ALL\.\u200B?/);
      await clean(g);

      const second = await guests.open({ device });
      await joinAs(second.page, link, password);
      await expect(second.page.getByRole('region', { name: 'Control', exact: true }).getByText('Guest 1 is controlling', { exact: true })).toBeVisible();
      await clean(second.page);

      // The link drops under the guest; its rejoin is parked in the relay.
      const rejoin = relay.hold(({ role, msg }) => role === 'guest' && msg?.t === 'join');
      await closeCtl(g);
      await expect(phase).toHaveAttribute('data-phase', 'reconnecting');
      await clean(g);
      rejoin.release();
      await expect(phase).toHaveAttribute('data-phase', 'listening', { timeout: 15_000 });

      await panel.getByRole('button', { name: 'Disconnect Guest 2' }).click();
      await expect(phaseOf(second.page)).toHaveAttribute('data-phase', 'kicked');
      await clean(second.page);

      await panel.getByRole('button', { name: 'Stop sharing' }).click();
      await page.getByRole('alertdialog', { name: 'Stop sharing?' }).getByRole('button', { name: 'Stop sharing' }).click();
      await expect(phase).toHaveAttribute('data-phase', 'stopped');
      await clean(g);
    });

    test('the screen for a connection no network path can carry', async ({ page, relay, guest }) => {
      test.setTimeout(60_000);
      await connectRadio(page);
      await openShareDialog(page);
      const { link, password } = await startSharing(page);
      // No candidate reaches the host, none from the host is used: ICE never connects,
      // and the guest's own TURN (the relay has none) cannot help.
      relay.hold(({ role, msg }) => role === 'guest' && msg?.t === 'to-host' && msg.payload?.t === 'cand');
      const g = guest.page;
      await openLink(g, link);
      await blockIce(g);
      await connectWith(g, password);
      await expect(g.getByRole('heading', { name: 'Couldn’t connect' })).toBeVisible({ timeout: 40_000 });
      await expect(phaseOf(g)).toHaveAttribute('data-phase', 'error');
      await clean(g);
    });
  });
}

// WCAG 1.4.10 (reflow): a 1280 px desktop window at 400 % zoom is 320 CSS px
// wide. The guest's two fullest screens, the password form and the listener
// with Control and Memory, must fit it without scrolling sideways.
test.describe('remote bridge accessibility: guest at 320 px (reflow)', () => {
  test.use({ guestDevice: 'desktop' });

  test('the password form and the listener with control fit 320 px', async ({ page, guest }) => {
    test.setTimeout(60_000);
    await connectRadio(page);
    await openShareDialog(page);
    const { link, password } = await startSharing(page, { control: true });
    const g = guest.page;
    await g.setViewportSize({ width: 320, height: 640 });
    const sideways = () => g.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

    await openLink(g, link);
    await expect(g.getByLabel('Password', { exact: true })).toBeEnabled();
    expect(await sideways(), 'the password form scrolls sideways at 320 px').toBe(0);
    await clean(g);

    await connectWith(g, password);
    await expect(phaseOf(g)).toHaveAttribute('data-phase', 'listening', { timeout: 15_000 });
    await expect(g.getByRole('region', { name: 'Control', exact: true })).toBeVisible();
    await expect(g.getByRole('region', { name: 'Memory', exact: true })).toBeVisible();
    expect(await sideways(), 'the listener scrolls sideways at 320 px').toBe(0);
    await clean(g);
  });
});
