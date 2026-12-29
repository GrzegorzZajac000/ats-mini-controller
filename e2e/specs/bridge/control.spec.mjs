import { expect, test } from '../../support/bridge.mjs';
import { connectRadio, joinAs, openLink, openPanel, openShareDialog, phaseOf, startSharing } from '../../support/bridgeFlows.mjs';
import { sendCtl } from '../../support/rtcProbe.mjs';

// Guests controlling the radio (spec section 3): off by default, one guest at
// a time, enforced by the host. sendCtl() plays a modified guest page that
// sends intents its UI would not offer.

const controlCard = page => page.getByRole('region', { name: 'Control', exact: true });

// A tune that follows a band step is re-planned from the radio's own frame:
// recovery takes about 2.4 s (9580 kHz) and up to about 7.5 s (6070 kHz) under load.
const TUNE_RECOVERY_9580_MS = 15_000;
const TUNE_RECOVERY_6070_MS = 15_000;

async function tuneFromGuest(page, kHz) {
  const control = controlCard(page);
  await control.getByRole('radiogroup', { name: 'Unit' }).getByRole('radio', { name: 'kHz' }).click();
  await control.getByRole('textbox', { name: 'Frequency' }).fill(String(kHz));
  await control.getByRole('button', { name: 'Tune', exact: true }).click();
}

// Layout of the control card at desktop widths (a manual test). The control column is
// 560 px wide at every desktop width, so its card's container is 518 px; one row for the field, the mode
// and Tune cannot hold German ("Einstellen") with a long frequency visible. The field and the Mode group
// share a row; Tune is full width below them. Bounding boxes, not styles.
test.describe('the control card on a desktop', () => {
  for (const [locale, width] of [['en', 1280], ['en', 1440], ['de', 1280], ['pl', 1280], ['it', 1280]]) {
    test(`${locale} at ${width} px: frequency field and Mode share a row, Tune below, a long value fits`, async ({ page, guests }) => {
      test.setTimeout(60_000);
      await connectRadio(page);
      await openShareDialog(page);
      const { link, password } = await startSharing(page, { control: true });
      const guest = await guests.open({ device: 'desktop' });
      await guest.page.setViewportSize({ width, height: 800 });
      await openLink(guest.page, link.replace('/en/', `/${locale}/`));
      await guest.page.locator('input[type=password]').fill(password);
      await guest.page.locator('form button[type=submit]').click();
      await expect(phaseOf(guest.page)).toHaveAttribute('data-phase', 'listening', { timeout: 15_000 });

      const field = guest.page.locator('input[inputmode=decimal]');
      await field.fill('27180.20');
      const block = field.locator('xpath=ancestor::div[contains(@class,"tuneBlock")]');
      const boxes = await block.evaluate(el => {
        const rect = node => { const b = node.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
        const input = el.querySelector('input[inputmode=decimal]');
        const groups = [...el.querySelectorAll('[role=radiogroup]')];
        const mode = groups[groups.length - 1];
        const tune = el.querySelector('button:not([role=radio])');
        return {
          block: rect(el), input: rect(input), mode: rect(mode), tune: rect(tune),
          fits: input.scrollWidth <= input.clientWidth, overflowX: document.documentElement.scrollWidth > window.innerWidth,
        };
      });
      const field_ = boxes.input;
      const bottom = b => b.y + b.h;
      // same row: the field's and the mode control's bottoms line up, side by side
      expect(Math.abs(bottom(field_) - bottom(boxes.mode)), 'field and Mode bottoms').toBeLessThanOrEqual(4);
      expect(field_.x + field_.w, 'field ends before Mode').toBeLessThanOrEqual(boxes.mode.x);
      // Tune is below both and as wide as the block
      expect(boxes.tune.y, 'Tune below the row').toBeGreaterThanOrEqual(Math.max(bottom(field_), bottom(boxes.mode)));
      expect(Math.abs(boxes.tune.w - boxes.block.w), 'Tune full width').toBeLessThanOrEqual(2);
      // nothing is cut: the typed value fits its field, the page does not scroll sideways
      expect(boxes.fits, 'the value fits the input').toBe(true);
      expect(boxes.input.w, 'the input keeps room for "27180.20"').toBeGreaterThanOrEqual(90);
      expect(boxes.overflowX).toBe(false);
    });
  }
});

// The frequency error sits under its field (inside the tune block), above Tune, in the row layout (>= 520 px)
// and in the single column of a phone.
test('the frequency error sits right under the field, above Tune', async ({ page, guests }) => {
  test.setTimeout(60_000);
  await connectRadio(page);
  await openShareDialog(page);
  const { link, password } = await startSharing(page, { control: true });
  const guest = await guests.open({ device: 'desktop' });
  await openLink(guest.page, link);
  await guest.page.locator('input[type=password]').fill(password);
  await guest.page.locator('form button[type=submit]').click();
  await expect(phaseOf(guest.page)).toHaveAttribute('data-phase', 'listening', { timeout: 15_000 });
  for (const width of [1280, 360]) {
    await guest.page.setViewportSize({ width, height: 800 });
    const field = guest.page.locator('input[inputmode=decimal]');
    await field.fill('');
    await controlCard(guest.page).getByRole('button', { name: 'Tune', exact: true }).click();
    const error = guest.page.getByRole('alert').filter({ hasText: 'Enter a frequency' });
    await expect(error).toBeVisible();
    const [input, message, tune, mode] = await Promise.all([
      field.boundingBox(), error.boundingBox(),
      controlCard(guest.page).getByRole('button', { name: 'Tune', exact: true }).boundingBox(),
      controlCard(guest.page).getByRole('radiogroup', { name: 'Mode' }).boundingBox(),
    ]);
    expect(message.y, `error below the field at ${width} px`).toBeGreaterThanOrEqual(input.y + input.height - 1);
    expect(message.y + message.height, `error above Tune at ${width} px`).toBeLessThanOrEqual(tune.y + 1);
    if (width < 520) expect(message.y + message.height, 'error above Mode in one column').toBeLessThanOrEqual(mode.y + 1);
    if (width >= 520) {
      // the row layout holds while the error shows: Mode stays beside the field, the error is below both
      expect(Math.abs(mode.y + mode.height - (input.y + input.height)), 'Mode in the field row').toBeLessThanOrEqual(2);
      expect(message.y, 'error below Mode').toBeGreaterThanOrEqual(mode.y + mode.height - 1);
    }
    await expect(field).toHaveAttribute('aria-describedby', /-error/);
  }
});

// a manual test: after a guest's USB tune the frequency read "27180.200" and ran off both LCDs.
// The digits' size follows the LCD's own width (container-type + cqi), their length (--chars and the 0.612
// em per character) and they never wrap (white-space: nowrap). Bounding boxes of the digits and the unit
// against the LCD box, at a phone and a desktop width, on the guest's display and on the host's drawn LCD.
test.describe('a long frequency stays inside the LCDs', () => {
  const lcdFit = (page, scope) => page.evaluate(scopeName => {
    const hasClass = (el, name) => [...el.classList].some(c => c.endsWith(`_${name}`));
    const digits = [...document.querySelectorAll('span')].find(el => hasClass(el, scopeName === 'guest' ? 'digits' : 'lcdDigits'));
    if (!digits) return { error: 'no digits element' };
    let lcd = digits.parentElement;
    while (lcd && !hasClass(lcd, 'lcd')) lcd = lcd.parentElement;
    if (!lcd) return { error: 'no lcd element' };
    const unit = digits.nextElementSibling;
    const box = lcd.getBoundingClientRect();
    const inside = el => { const b = el.getBoundingClientRect(); return b.left >= box.left - 0.5 && b.right <= box.right + 0.5; };
    return { text: digits.textContent, digitsInside: inside(digits), unitInside: inside(unit), digits: digits.getBoundingClientRect().width, lcd: box.width };
  }, scope);

  test('27180.20 kHz USB: digits and unit lie inside the guest display and the host LCD at 320 and 1280 px', async ({ page, guests }) => {
    test.setTimeout(90_000);
    await connectRadio(page);
    await openShareDialog(page);
    const { link, password } = await startSharing(page, { control: true });
    const guest = await guests.open({ device: 'desktop' });
    await openLink(guest.page, link);
    await guest.page.locator('input[type=password]').fill(password);
    await guest.page.locator('form button[type=submit]').click();
    await expect(phaseOf(guest.page)).toHaveAttribute('data-phase', 'listening', { timeout: 15_000 });
    const control = controlCard(guest.page);
    await control.getByRole('radiogroup', { name: 'Mode' }).getByRole('radio', { name: 'USB' }).click();
    await tuneFromGuest(guest.page, '27180.20');
    await expect(guest.page.getByRole('region', { name: 'Radio display' })).toContainText('27180.2', { timeout: TUNE_RECOVERY_9580_MS });
    await expect(page.getByText('27180.2', { exact: false }).first()).toBeVisible({ timeout: 15_000 });

    for (const width of [320, 1280]) {
      await guest.page.setViewportSize({ width, height: 800 });
      await page.setViewportSize({ width, height: 800 });
      const g = await lcdFit(guest.page, 'guest');
      expect(g, `guest display at ${width} px`).toMatchObject({ digitsInside: true, unitInside: true });
      expect(g.text).toMatch(/^27180\.2/);
      const h = await lcdFit(page, 'host');
      expect(h, `host LCD at ${width} px`).toMatchObject({ digitsInside: true, unitInside: true });
    }
  });
});

test.describe('guests and control of the radio', () => {
  test('control off: the guest only listens, and the host refuses whatever it sends', async ({ page, radio, guest }) => {
    await connectRadio(page);
    await openShareDialog(page);
    const { link, password } = await startSharing(page);
    await joinAs(guest.page, link, password);
    const g = guest.page;
    await expect(g.getByText('The host allows listening only.', { exact: true })).toBeVisible();
    await expect(controlCard(g)).toHaveCount(0);

    expect(await sendCtl(g, { t: 'tune', id: 9001, hz: 9_580_000 })).toEqual({ t: 'result', id: 9001, ok: false, reason: 'control' });
    expect(await sendCtl(g, { t: 'cmd', id: 9002, name: 'nextBand' })).toEqual({ t: 'result', id: 9002, ok: false, reason: 'control' });
    // Volume is no guest command at all: dropped as invalid, never answered.
    expect(await sendCtl(g, { t: 'cmd', id: 9003, name: 'volumeUp' }, { timeoutMs: 1500 })).toBeNull();
    expect(await radio.snapshot()).toMatchObject({ frequencyHz: 103_900_000, band: 'VHF', volume: 47 });
  });

  test('control on: a guest tunes, steps and recalls memory slots on the radio', async ({ page, radio, guest }) => {
    await connectRadio(page);
    await openShareDialog(page);
    const { link, password } = await startSharing(page, { control: true });
    await joinAs(guest.page, link, password);
    const g = guest.page;
    const control = controlCard(g);

    await tuneFromGuest(g, 9580);
    await expect.poll(async () => (await radio.snapshot()).frequencyHz, { timeout: TUNE_RECOVERY_9580_MS }).toBe(9_580_000);
    await expect(g.getByText('Tuned to 9580 kHz.', { exact: true })).toBeVisible();
    await expect(control.getByText('You are controlling', { exact: true })).toBeVisible();

    await radio.clearWrites();
    await control.getByRole('button', { name: 'Next band', exact: true }).click();
    await radio.expectWritten('B');

    const memory = g.getByRole('region', { name: 'Memory', exact: true });
    await memory.getByRole('button', { name: 'Tune to slot 07, 9500 kHz AM' }).click();
    await expect.poll(async () => (await radio.snapshot()).frequencyHz).toBe(9_500_000);
    await expect(g.getByRole('region', { name: 'Radio display' })).toContainText('9500');
    // On the slot's band again (Next band had moved it off), and the guest is told the recall worked.
    expect((await radio.snapshot()).band).toBe('31M');
    await expect(g.getByText('Tuned to slot 07, 9500 kHz.', { exact: true })).toBeVisible();
  });

  test('one guest at a time: the other is refused until the host takes control back', async ({ page, radio, guest, guests }) => {
    await connectRadio(page);
    await openShareDialog(page);
    const { link, password } = await startSharing(page, { control: true });
    await joinAs(guest.page, link, password);
    const second = await guests.open();
    await joinAs(second.page, link, password);
    await expect(page.getByRole('button', { name: 'Sharing · 2 guests' })).toBeVisible();

    // Guest 1's first intent takes the lease.
    await controlCard(guest.page).getByRole('button', { name: 'Next band', exact: true }).click();
    await expect(controlCard(guest.page).getByText('You are controlling', { exact: true })).toBeVisible();
    // Guest 2 sees who has it; its controls say why they are unavailable, and the host refuses it anyway.
    const other = controlCard(second.page);
    await expect(other.getByText('Guest 1 is controlling', { exact: true })).toBeVisible();
    await expect(other.getByRole('button', { name: 'Tune', exact: true })).toHaveAttribute('aria-disabled', 'true');
    expect(await sendCtl(second.page, { t: 'tune', id: 9101, hz: 6_070_000 })).toEqual({ t: 'result', id: 9101, ok: false, reason: 'lease' });

    // The host takes control back; now guest 2 can tune.
    const panel = await openPanel(page);
    await expect(panel.getByText('Controlling', { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'Take control back from Guest 1' }).click();
    await expect(controlCard(guest.page).getByText('You are controlling', { exact: true })).toHaveCount(0);
    await tuneFromGuest(second.page, 6070);
    await expect.poll(async () => (await radio.snapshot()).frequencyHz, { timeout: TUNE_RECOVERY_6070_MS }).toBe(6_070_000);
    await expect(controlCard(guest.page).getByText('Guest 2 is controlling', { exact: true })).toBeVisible();
  });

  test('the host disconnects a guest, who can come back with the password', async ({ page, guest }) => {
    await connectRadio(page);
    await openShareDialog(page);
    const { link, password } = await startSharing(page);
    await joinAs(guest.page, link, password);
    const panel = await openPanel(page);
    await expect(panel).toContainText('A disconnected guest can come back with the password.');
    await panel.getByRole('button', { name: 'Disconnect Guest 1' }).click();
    await expect(phaseOf(guest.page)).toHaveAttribute('data-phase', 'kicked');
    await expect(guest.page.getByRole('heading', { name: 'The host disconnected you' })).toBeVisible();
    await expect(page.getByText('Guest 1 was disconnected.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sharing · 0 guests' })).toBeVisible();

    await guest.page.getByRole('button', { name: 'Join again' }).click();
    await expect(phaseOf(guest.page)).toHaveAttribute('data-phase', 'listening', { timeout: 15_000 });
    await expect(page.getByText('Guest 2 joined.', { exact: true })).toBeVisible();
  });
});

// A guest's Memory list is the host app's copy of the radio's slots. It must
// survive a remount of the radio session (a language switch on a content
// page, where nothing reads the memory again), and the host reads the radio
// again when guests get control, so a slot stored with the radio's own menu
// after connecting reaches them too (production report 2026-10-06).
test.describe('the radio’s memory slots for guests (firmware 2.42)', () => {
  const SLOT = { slot: 5, band: '31M', hz: 9_500_000, mode: 'AM', name: 'BBC' };
  const memoryCard = page => page.getByRole('region', { name: 'Memory', exact: true });

  test.describe('slots the app read at connect', () => {
    test.use({ radioScenario: 'official242', radioConfig: { memory: [SLOT] } });

    test('a language switch on a content page keeps them for guests', async ({ page, guest }) => {
      await connectRadio(page);
      await openShareDialog(page);
      const { link, password } = await startSharing(page, { control: true });
      await joinAs(guest.page, link, password);
      const slot = memoryCard(guest.page).getByRole('button', { name: 'Tune to slot 05, BBC, 9500 kHz AM' });
      await expect(slot).toBeVisible();
      // Any moment without the list on the guest counts, not only the end state: watch the card's
      // structure (its slot list), not a text that may change.
      // The observer is on the page, not the card: a card that is removed is a mutation of its parent.
      await memoryCard(guest.page).evaluate(card => {
        window.__lostList = false;
        const check = () => { if (!card.isConnected || !card.querySelector('ul li button')) window.__lostList = true; };
        new MutationObserver(check).observe(document.body, { childList: true, subtree: true, characterData: true });
      });

      await page.getByRole('contentinfo').getByRole('link', { name: 'Guides', exact: true }).click();
      await expect(page).toHaveURL(/\/en\/guides$/);
      const banner = page.getByRole('banner');
      await banner.getByRole('button', { name: 'Language: English' }).click();
      await banner.getByRole('link', { name: 'Polski' }).click();
      await expect(page).toHaveURL(/\/pl\/guides$/);
      // The remounted session is bound again: its sharing chip is back in the header. A list the
      // remount sent would reach the guest SLOTS_COALESCE_MS (50 ms) after that; one second is
      // plenty, and the observer above catches the list going away at any moment in it.
      await expect(banner.getByRole('button', { name: 'Udostępniasz · 1 gość' })).toBeVisible();
      await guest.page.waitForTimeout(1000);

      await expect(slot).toBeVisible();
      expect(await guest.page.evaluate(() => window.__lostList), 'the guest lost the slot list for a moment').toBe(false);
    });
  });

  test.describe('a slot stored on the radio after the app read its memory', () => {
    test.use({ radioScenario: 'official242', radioConfig: { memory: [] } });

    test('sharing with control reads the memory again, and the guest gets it', async ({ page, radio, guest }) => {
      await connectRadio(page);
      // The radio has answered the connect read (a `$` written during the first screenshot waits for
      // the image): only then is the slot stored, so the app cannot have seen it yet.
      await expect.poll(() => radio.dumps(), { message: 'the radio never answered the connect read' }).toBeGreaterThanOrEqual(1);
      await radio.storeOnRadio(SLOT); // the radio's own Memory menu: nothing on the wire
      await openShareDialog(page);
      const { link, password } = await startSharing(page, { control: true });
      await joinAs(guest.page, link, password);
      await expect(memoryCard(guest.page).getByRole('button', { name: 'Tune to slot 05, BBC, 9500 kHz AM' })).toBeVisible();
    });
  });
});
