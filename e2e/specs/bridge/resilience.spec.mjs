import { expect, test } from '../../support/bridge.mjs';
import {
  connectionMark, connectRadio, connectWith, expectAudioFlowing, expectSameConnection, joinAs, openLink, openShareDialog,
  phaseOf, startSharing,
} from '../../support/bridgeFlows.mjs';
import { HOST_GRACE_MS } from '../../../src/bridge/protocol.js';

// What a share survives (spec sections 2 and 7): deploys, a lost sharing
// server, a language switch, the radio going away. The peer connections
// never depend on the signaling server, so the guest keeps listening, until
// the room itself has ended (the grace period ran out): then the share ends.
// "Keeps listening" means the same connection: expectSameConnection() fails a
// guest that dropped and joined again, which would end up listening too.

const DEPLOY = 'Server updated. Connection restored — your guests kept listening.';
const RECONNECTING = 'Reconnecting to the sharing server… current guests keep listening.';

async function shareWithOneGuest(page, guest) {
  await connectRadio(page);
  await openShareDialog(page);
  const shared = await startSharing(page);
  await joinAs(guest.page, shared.link, shared.password);
  return shared;
}

test.describe('a share through server trouble', () => {
  test('a deploy that drops the connection: the host reconnects and is told, the guest keeps listening', async ({ page, relay, guest }) => {
    await shareWithOneGuest(page, guest);
    const mark = await connectionMark(relay, guest.page);
    relay.redeploy({ version: 'e2e-2', drop: true });
    await expect(page.getByText(DEPLOY, { exact: true })).toBeVisible({ timeout: 10_000 });
    expect(relay.frames('in', 'reclaim')).toHaveLength(1);
    await expectAudioFlowing(guest.page);
    await expect(phaseOf(guest.page)).toHaveAttribute('data-phase', 'listening');
    await expectSameConnection(relay, guest.page, mark);
  });

  test('a dropped connection without a deploy, and a deploy that keeps the connection: no notice', async ({ page, relay, guest, guests }) => {
    const { link, password, roomId } = await shareWithOneGuest(page, guest);
    const mark = await connectionMark(relay, guest.page);
    // A network blip: the reclaim's hello carries the same version.
    relay.dropHost(roomId);
    await expect.poll(() => relay.room(roomId).sockets.filter(s => s.role === 'host' && s.claimed)).toHaveLength(1);
    expect(relay.frames('in', 'reclaim')).toHaveLength(1);
    // The host has the hello once its (closed) panel stops saying it is
    // reconnecting: a deploy notice would be on screen now, and a toast lasts
    // only 6 s, so this is the moment to look, not the end of the test.
    await expect(page.getByText(RECONNECTING, { exact: true })).toHaveCount(0);
    await expect(page.getByText(DEPLOY, { exact: true })).toHaveCount(0);
    // A deploy while the room hibernated: the socket stays, nothing is sent.
    relay.redeploy({ version: 'e2e-2', drop: false });
    const second = await guests.open();
    await joinAs(second.page, link, password);
    await expect(page.getByRole('button', { name: 'Sharing · 2 guests' })).toBeVisible();
    await expect(page.getByText(DEPLOY, { exact: true })).toHaveCount(0);
    await expect(page.getByText(/sharing server/)).toHaveCount(0);
    await expectSameConnection(relay, guest.page, mark, { newGuests: 1 });
  });

  test('the sharing server out of reach: guests keep listening, and after the grace period the share ends', async ({ page, relay, guest, guests }) => {
    test.setTimeout(90_000);
    const { link, password, roomId } = await shareWithOneGuest(page, guest);
    const mark = await connectionMark(relay, guest.page);
    relay.refuse('host');
    relay.dropHost(roomId);
    // The text shows twice (the toast and the closed sharing panel): the visible one.
    await expect(page.getByText('Can’t reach the sharing server. New guests can’t join; current guests keep listening.', { exact: true }).filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 });
    await expectAudioFlowing(guest.page);
    await expectSameConnection(relay, guest.page, mark);

    // Two minutes on the room's clock: the room ends; the host learns it at its
    // next attempt and ends the share (spec section 7): the guest is told, and
    // a new share needs a new link.
    relay.advance(HOST_GRACE_MS);
    relay.accept('host');
    await expect(page.getByText('Session expired — share again for a new link.', { exact: true })).toBeVisible({ timeout: 40_000 });
    await expect(page.getByRole('button', { name: /^Sharing · / })).toHaveCount(0);
    await expect(phaseOf(guest.page)).toHaveAttribute('data-phase', 'stopped');

    const late = await guests.open();
    await openLink(late.page, link);
    await connectWith(late.page, password);
    await expect(phaseOf(late.page)).toHaveAttribute('data-phase', 'ended');
  });

  test('switching the language while sharing keeps the share and the guest', async ({ page, relay, guest }) => {
    await shareWithOneGuest(page, guest);
    const mark = await connectionMark(relay, guest.page);
    const banner = page.getByRole('banner');
    await banner.getByRole('button', { name: 'Language: English' }).click();
    await banner.getByRole('link', { name: 'Polski' }).click();
    await expect(page).toHaveURL(/\/pl$/);
    await expect(page.getByRole('button', { name: 'Udostępniasz · 1 gość' })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expectAudioFlowing(guest.page);
    await expect(phaseOf(guest.page)).toHaveAttribute('data-phase', 'listening');
    await expectSameConnection(relay, guest.page, mark);
  });

  test('the radio lost and back: the guest is told, and the volume is back at 47 before the readings resume', async ({ page, radio, relay, guest }) => {
    await shareWithOneGuest(page, guest);
    const mark = await connectionMark(relay, guest.page);
    const lost = guest.page.getByText('The radio is disconnected from the host’s computer. Sound and readings may stop until it is back.', { exact: true });
    await radio.unplug();
    await expect(lost).toBeVisible();
    await expectAudioFlowing(guest.page);
    // Someone turns the knob while the radio is off the computer.
    await radio.set({ volume: 30 });
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect.poll(async () => (await radio.snapshot()).volume, { timeout: 10_000 }).toBe(47);
    await expect(lost).toHaveCount(0);
    await expect(guest.page.getByText('The radio is back.', { exact: true })).toBeVisible();
    await expectSameConnection(relay, guest.page, mark);
  });
});
