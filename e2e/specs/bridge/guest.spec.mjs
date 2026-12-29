import { expect, test } from '../../support/bridge.mjs';
import {
  connectRadio, connectWith, expectPasswordError, joinAs, openLink, openPanel, openShareDialog, phaseOf, roomFor, startSharing,
  WRONG_PASSWORD,
} from '../../support/bridgeFlows.mjs';
import { inboundAudio, positionStates } from '../../support/rtcProbe.mjs';

// The guest page /[locale]/remote (spec section 5) against a real host page:
// the password, the audio over WebRTC, the radio's state, the Android
// keep-alive, and the one-session link.

const rejections = (relay, reason) => relay.frames('out', 'rejected').filter(f => f.msg.reason === reason);

test.describe('listening to a shared radio (guest, Android phone)', () => {
  test('a wrong password is refused, the right one connects; sound, readings and the live notification follow', async ({ page, radio, relay, guest }) => {
    await connectRadio(page);
    await openShareDialog(page);
    const { link, password } = await startSharing(page);
    const g = guest.page;

    await openLink(g, link);
    await connectWith(g, WRONG_PASSWORD);
    await expectPasswordError(g, 'Wrong password. Check it and try again.');
    await expect(phaseOf(g)).toHaveAttribute('data-phase', 'password');
    expect(rejections(relay, 'password').map(f => f.msg)).toEqual([{ t: 'rejected', reason: 'password' }]);

    await connectWith(g, password);
    await expect(phaseOf(g)).toHaveAttribute('data-phase', 'listening', { timeout: 15_000 });
    await expect(page.getByText('Guest 1 joined.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sharing · 1 guest' })).toBeVisible();
    // Connected, the guest hung up its signaling socket (1000); the refused attempt was closed by the room (4006).
    await expect.poll(() => relay.log.filter(e => e.role === 'guest' && e.dir === 'close').map(e => `${e.by}:${e.code}`)).toEqual(['relay:4006', 'page:1000']);

    // Sound: the fake microphone's tone, played by the page's own <audio>.
    await expect.poll(async () => (await inboundAudio(g))?.bytesReceived ?? 0).toBeGreaterThan(0);
    await expect.poll(async () => (await inboundAudio(g))?.audioLevel ?? 0).toBeGreaterThan(0.05);
    await expect(g.getByTestId('remote-audio')).toHaveJSProperty('paused', false);
    await expect(g.getByRole('banner')).toContainText('Direct');

    // Readings: what the radio reports, two frames a second.
    const display = g.getByRole('region', { name: 'Radio display' });
    await expect(display).toContainText('103.90');
    await expect(display).toContainText('VHF');
    await expect(g.getByRole('meter', { name: 'Signal strength' })).toHaveAttribute('aria-valuetext', '42 dBµV');
    await expect(g.getByRole('meter', { name: 'Signal-to-noise ratio' })).toHaveAttribute('aria-valuetext', '24 dB');

    // Android: the silent keep-alive started inside the Connect click; the
    // notification is a live stream named after the frequency.
    const keepAlive = g.getByTestId('remote-keepalive');
    await expect(keepAlive).toHaveAttribute('src', '/bridge/keepalive-silence.wav');
    await expect(keepAlive).toHaveJSProperty('paused', false);
    await expect(keepAlive).toHaveJSProperty('loop', true);
    expect(await positionStates(g)).toContainEqual({ duration: Infinity, playbackRate: 1, position: 0 });
    await expect.poll(() => g.evaluate(() => navigator.mediaSession.metadata?.title)).toBe('ATS Mini · 103.90 MHz');

    // The host tunes: frequency, band, mode and the notification follow.
    // VHF to 9.58 MHz crosses nine bands (about 4.7 s), so the display gets a longer timeout.
    const tune = page.getByRole('region', { name: 'Tune', exact: true });
    await tune.getByRole('radio', { name: 'MHz' }).click();
    await tune.getByRole('textbox', { name: 'Frequency' }).fill('9.58');
    await tune.getByRole('textbox', { name: 'Frequency' }).press('Enter');
    await expect(display).toContainText('9580', { timeout: 15_000 });
    await expect(display).toContainText('31M');
    await expect(display).toContainText('AM');
    await expect(g.getByRole('meter', { name: 'Signal strength' })).toHaveAttribute('aria-valuetext', '45 dBµV');
    await expect.poll(() => g.evaluate(() => navigator.mediaSession.metadata?.title)).toBe('ATS Mini · 9580 kHz');
    // The radio's own readings change: the guest follows.
    await radio.set({ stations: [{ hz: 9_580_000, rssi: 55, snr: 31 }] });
    await expect(g.getByRole('meter', { name: 'Signal strength' })).toHaveAttribute('aria-valuetext', '55 dBµV');
    await expect(g.getByRole('meter', { name: 'Signal-to-noise ratio' })).toHaveAttribute('aria-valuetext', '31 dB');
  });

  test('from the fifth wrong password in a row the host makes the guest wait', async ({ page, relay, guest }) => {
    await connectRadio(page);
    await openShareDialog(page);
    const { link } = await startSharing(page);
    const g = guest.page;
    const connect = g.getByRole('button', { name: 'Connect', exact: true });
    await openLink(g, link);
    for (let n = 1; n <= 5; n += 1) {
      await expect(connect).toBeEnabled({ timeout: 10_000 });
      await connectWith(g, WRONG_PASSWORD);
      await expect.poll(() => rejections(relay, 'password').length).toBe(n);
    }
    expect(rejections(relay, 'password').map(f => f.msg.retryAfter)).toEqual([undefined, undefined, undefined, undefined, 1]);
    // The relay's retryAfter proves the wait; the field may already be past
    // it when a loaded machine gets here, so "now" counts too.
    await expectPasswordError(g, /Wrong password\. You can try again in 1 s\.|You can try again now\./);
    await expect(connect).toBeEnabled({ timeout: 10_000 });
    await connectWith(g, WRONG_PASSWORD);
    await expect.poll(() => rejections(relay, 'password').length).toBe(6);
    expect(rejections(relay, 'password').at(-1).msg.retryAfter).toBe(2);
    // The button first: it counts down only for those 2 s.
    await expect(g.getByRole('button', { name: /^Try again in [12] s$/ })).toBeDisabled();
    await expectPasswordError(g, /Wrong password\. You can try again in 2 s\.|You can try again now\./);
    await expect(connect).toBeEnabled({ timeout: 10_000 });
  });

  test('a link is good for one session: after Stop the guest is told, and the link is dead', async ({ page, guest }) => {
    await connectRadio(page);
    await openShareDialog(page);
    const { link, password } = await startSharing(page);
    await joinAs(guest.page, link, password);
    const panel = await openPanel(page);
    await panel.getByRole('button', { name: 'Stop sharing' }).click();
    await page.getByRole('alertdialog', { name: 'Stop sharing?' }).getByRole('button', { name: 'Stop sharing' }).click();
    await expect(phaseOf(guest.page)).toHaveAttribute('data-phase', 'stopped');
    await expect(guest.page.getByRole('heading', { name: 'The host stopped sharing' })).toBeVisible();

    await openLink(guest.page, link);
    await connectWith(guest.page, password);
    await expect(phaseOf(guest.page)).toHaveAttribute('data-phase', 'ended');
    await expect(guest.page.getByRole('heading', { name: 'This session has ended' })).toBeVisible();
  });

  test('no room in the link, or a room nobody shares', async ({ guest }) => {
    const g = guest.page;
    await openLink(g, '/en/remote');
    await expect(phaseOf(g)).toHaveAttribute('data-phase', 'invalid');
    await expect(g.getByRole('heading', { name: 'Invalid link' })).toBeVisible();
    await openLink(g, `/en/remote#${roomFor('nobodyHere')}`);
    await connectWith(g, WRONG_PASSWORD);
    await expect(phaseOf(g)).toHaveAttribute('data-phase', 'ended');
  });
});

test.describe('listening on a computer', () => {
  test.use({ guestDevice: 'desktop' });

  test('a desktop guest listens without the Android keep-alive', async ({ page, guest }) => {
    await connectRadio(page);
    await openShareDialog(page);
    const { link, password } = await startSharing(page);
    await joinAs(guest.page, link, password);
    await expect.poll(async () => (await inboundAudio(guest.page))?.bytesReceived ?? 0).toBeGreaterThan(0);
    await expect(guest.page.getByTestId('remote-keepalive')).not.toHaveAttribute('src', /./);
  });
});
