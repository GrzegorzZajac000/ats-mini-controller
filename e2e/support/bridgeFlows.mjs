import { expect } from './bridge.mjs';
import { inboundAudio } from './rtcProbe.mjs';

// Steps the remote bridge specs share. The names are the accessible names
// the host and the guest page define (English: src/i18n/messages/en/Bridge.json and
// RemoteGuest.json); the fake radio starts on VHF 103.90 MHz FM at volume 35.

/** Passes the password policy, and is never the generated one (1 in 2^80). */
export const WRONG_PASSWORD = 'm3k9p2x7c4v8b6n5';

/** A room id nobody claimed (22 characters, the route's shape). */
export const roomFor = name => name.padEnd(22, '0');

export const phaseOf = page => page.getByTestId('remote-guest');

/** The controller with the fake radio connected, its first status frame shown and the "Radio connected." toast dismissed. */
export async function connectRadio(page) {
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
  await page.getByRole('button', { name: 'Dismiss notification' }).click();
}

/** Radio tools → "Share radio"; resolves with the dialog once the audio input is live (the meter reads a level, not silence). */
export async function openShareDialog(page) {
  await page.getByRole('button', { name: 'Radio tools' }).click();
  await page.getByRole('button', { name: /^Share radio/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Share radio' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('meter', { name: 'Level' })).toHaveAttribute('aria-valuetext', /dBFS$/);
  return dialog;
}

/** The generated password the open Share dialog shows (16 Crockford base32 characters, no spaces). */
export async function generatedPassword(page) {
  const text = (await page.getByRole('dialog', { name: 'Share radio' }).getByTestId('bridge-password').textContent()).trim();
  expect(text).toMatch(/^[0-9a-hjkmnp-tv-z]{16}$/);
  return text;
}

/**
 * From an open Share dialog: (optionally) allow control, "Start sharing" with
 * the generated password, wait for "Sharing is on", read the link, "Done".
 * → { link, password, roomId }
 */
export async function startSharing(page, { control = false } = {}) {
  const dialog = page.getByRole('dialog', { name: 'Share radio' });
  const password = await generatedPassword(page);
  if (control) await dialog.getByRole('switch', { name: 'Guests can control the radio' }).click();
  await dialog.getByRole('button', { name: 'Start sharing' }).click();
  const active = page.getByRole('dialog', { name: 'Sharing is on' });
  await expect(active).toBeVisible({ timeout: 15_000 });
  const link = await active.getByRole('textbox', { name: 'Link' }).inputValue();
  await active.getByRole('button', { name: 'Done' }).click();
  await expect(active).toBeHidden();
  return { link, password, roomId: new URL(link).hash.slice(1) };
}

/** A fresh load of `url` (a change of the #fragment alone would not reload the guest page). */
export async function openLink(page, url) {
  await page.goto('about:blank');
  await page.goto(url);
}

/**
 * Types a password on the guest page and presses Connect. The pending page
 * (before GuestApp's chunk runs) also has data-phase "password", with the
 * form disabled: fill() and click() wait until it is enabled.
 */
export async function connectWith(page, password) {
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
}

const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The password form's error, read as the Password field's accessible
 * description (the field error is wired with aria-describedby). The guest page also puts
 * the same words in a polite status, so a page-wide getByText can match two
 * elements; never rely on role=alert for it either. `text` may be a RegExp.
 */
export async function expectPasswordError(page, text) {
  const pattern = text instanceof RegExp ? text : new RegExp(escapeRe(text));
  await expect(page.getByLabel('Password', { exact: true })).toHaveAccessibleDescription(pattern);
}

/** A guest opens the link and joins; resolves once it is listening. */
export async function joinAs(page, link, password) {
  await openLink(page, link);
  await connectWith(page, password);
  await expect(phaseOf(page)).toHaveAttribute('data-phase', 'listening', { timeout: 15_000 });
}

const peerCount = page => page.evaluate(() => window.__bridgeProbe.pcs.length);

/**
 * Where a guest's connection stands: the joins the relay has seen and the
 * peer connections the guest's page has made. Take it once the guest is
 * listening, before a disruption; expectSameConnection() compares after it.
 */
export async function connectionMark(relay, guestPage) {
  return { joins: relay.frames('in', 'join').length, pcs: await peerCount(guestPage) };
}

/**
 * The guest kept the connection it had at `mark`: the relay saw no join but
 * those of `newGuests` other guests, and the guest's page made no new peer
 * connection. "Listening" with audio flowing cannot tell this apart from a
 * guest that dropped and silently joined again; this can (the join count
 * also catches a reload, which starts the page's count from zero).
 */
export async function expectSameConnection(relay, guestPage, mark, { newGuests = 0 } = {}) {
  expect(relay.frames('in', 'join'), 'a guest joined again').toHaveLength(mark.joins + newGuests);
  expect(await peerCount(guestPage), 'the guest made a new peer connection').toBe(mark.pcs);
}

/** The sharing panel, opened from the status bar chip. */
export async function openPanel(page) {
  await page.getByRole('button', { name: /^Sharing · / }).click();
  const panel = page.getByRole('complementary', { name: 'Sharing' });
  await expect(panel).toBeVisible();
  return panel;
}

/** Audio keeps arriving on a guest page: bytesReceived grows. */
export async function expectAudioFlowing(page) {
  const before = (await inboundAudio(page))?.bytesReceived ?? 0;
  await expect.poll(async () => (await inboundAudio(page))?.bytesReceived ?? 0, { message: 'the guest stopped receiving audio' }).toBeGreaterThan(before);
}

/**
 * Waits for running animations to finish (axe on a moving element reports
 * nonsense). Infinite ones are skipped: they never finish, by definition, and
 * the guest's connecting steps spin an icon forever (aria-hidden, nothing axe
 * judges differently mid-turn). Not reducedMotion for these scans instead:
 * that would scan another rendering than the one most users get (base.css's
 * reduced-motion kill switch, [data-motion] overlays that fade instead of
 * travel), and the `reduced-motion` project already covers that case.
 */
export const settle = page => page.waitForFunction(() => document.getAnimations().every(
  a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity,
));

/** Closes every toast: they float over the content, and axe would count the overlap against it. */
export async function dismissToasts(page) {
  const buttons = page.getByRole('button', { name: 'Dismiss notification' });
  for (let n = await buttons.count(); n > 0; n -= 1) await buttons.first().click();
  await expect(buttons).toHaveCount(0);
}
