// App code (not a port).
import { readFileSync } from 'node:fs';
import { expect, test } from '../../support/test.mjs';
import { decoderNames, expectFocusNotOnBody, pair, startDecoder, tuneVfoTo } from '../../support/sdr.mjs';

// DAB+ end to end on a desktop, against the fake stick's `decodersDab`
// antenna: the dabLoop ensemble "ATS TEST" on block 5A (174.928 MHz),
// played only at 2.048 MS/s: ATS ONE (DAB+, a 987.5 Hz AAC-LC tone and the
// dynamic label "Tone 987.5 Hz"), ATS TWO (DAB+, silent) and ATS LOCK
// (conditional access: listed, never decoded). The decoder reads the
// capture, so the capture has to sit on the block: at 2.048 MS/s a
// VFO 512 kHz above it makes the follow-recentre put the centre there.
// The audio is checked through the page: the dab worker's `audio` posts
// counted by an init script, and the Now playing view.

test.use({ rtlsdrScenario: 'decodersDab' });

const BLOCK_5A = 174_928_000;

/** Count the dab worker's audio posts and their level, seen next to the app's own listener. */
async function watchDecoderAudio(page) {
  await page.addInitScript(() => {
    const Orig = window.Worker;
    if (typeof Orig !== 'function') return;
    const audio = { posts: 0, frames: 0, peak: 0, rates: [] };
    window.__decoderAudio = audio;
    window.Worker = class extends Orig {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', event => {
          const msg = event.data;
          if (!msg || msg.type !== 'audio' || !msg.L) return;
          audio.posts += 1;
          audio.frames += msg.L.length;
          if (!audio.rates.includes(msg.rateHz)) audio.rates.push(msg.rateHz);
          for (let i = 0; i < msg.L.length; i++) audio.peak = Math.max(audio.peak, Math.abs(msg.L[i]));
        });
      }
    };
  });
}
const audioSeen = page => page.evaluate(() => ({ ...window.__decoderAudio }));

async function download(page, trigger) {
  const [file] = await Promise.all([page.waitForEvent('download'), trigger()]);
  return { name: file.suggestedFilename(), text: readFileSync(await file.path(), 'utf8') };
}

async function exportAs(page, card, format) {
  return download(page, async () => {
    await card.getByRole('button', { name: /^Export/ }).click();
    await page.getByRole('button', { name: new RegExp(`^${format}`) }).click();
  });
}

const showView = async (card, name) => {
  const views = card.getByRole('group', { name: 'View' });
  await views.getByRole('button', { name, exact: true }).click();
  await expect(views.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true');
};

/** Pair at 2.048 MS/s and put the capture centre on block 5A (the VFO back on the block). */
async function onBlock5A(page, rtlsdr) {
  await pair(page, { rtlsdr, rate: 2_048_000 });
  await tuneVfoTo(page, 'A', '174.928');
  await tuneVfoTo(page, 'A', '175.44');
  await rtlsdr.expectCentre(BLOCK_5A);
  await tuneVfoTo(page, 'A', '174.928');
  await rtlsdr.expectCentre(BLOCK_5A);
}

test.describe('RTL-SDR decoders (desktop): DAB+', () => {
  test('the station table, the encrypted service without Listen, Listen plays ATS ONE with its text, the switch, CSV and JSON without nowPlaying', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(180_000);
    await watchDecoderAudio(page);
    await page.goto('/en');
    await onBlock5A(page, rtlsdr);

    const card = await startDecoder(page, 'dab');
    await expect(card).toHaveAttribute('data-runs-in', 'worker');
    const name = decoderNames().dab;
    const table = card.getByRole('table', { name });
    const rowOf = label => table.getByRole('row').filter({ hasText: label });
    for (const label of ['ATS ONE', 'ATS TWO', 'ATS LOCK']) await expect(rowOf(label)).toHaveCount(1, { timeout: 30_000 });
    await expect(card).toHaveAttribute('data-status', 'decoding');
    await expect(rowOf('ATS ONE')).toContainText('DAB+ (AAC)');
    await expect(rowOf('ATS ONE')).toContainText('5A');
    await expect(rowOf('ATS ONE')).toContainText('96');
    await expect(rowOf('ATS ONE')).toContainText('Can play');
    // Conditional access: listed as encrypted, never offered to play.
    await expect(rowOf('ATS LOCK')).toContainText('Encrypted');
    await expect(rowOf('ATS LOCK').getByRole('button', { name: /^Listen/ })).toHaveCount(0);
    await expect(rowOf('ATS TWO').getByRole('button', { name: 'Listen: ATS TWO' })).toBeVisible();
    expect(await axe.scan({ include: '[data-decoder-id="dab"]' })).toEqual([]);
    // Nothing plays before a press.
    expect((await audioSeen(page)).posts).toBe(0);

    // Listen on ATS ONE: the row action sets the service and turns Listen on.
    const listenOne = rowOf('ATS ONE').getByRole('button', { name: 'Listen: ATS ONE' });
    await listenOne.click();
    await expect(listenOne).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 });
    await expect(card.getByText('Playing through the speakers.', { exact: false })).toBeVisible();
    // The table holds still while focus is inside it (WCAG 2.2.2, the
    // decoder views' pause rule): move focus out, and it shows the latest.
    await page.getByRole('group', { name: 'Spectrum display' }).focus();
    // The row's text cell carries the dynamic label.
    await expect(rowOf('ATS ONE')).toContainText('Tone 987.5 Hz', { timeout: 30_000 });
    await expect.poll(async () => (await audioSeen(page)).posts, { timeout: 30_000 }).toBeGreaterThan(3);
    const heard = await audioSeen(page);
    expect(heard.rates).toEqual([48_000]);
    // The 987.5 Hz tone, decoded by Chromium's AAC decoder, is not silence.
    expect(heard.peak).toBeGreaterThan(0.01);

    // Now playing: the service, its text, the status, the Listen switch.
    await showView(card, 'Now playing');
    await expect(card.getByText('ATS ONE').first()).toBeVisible();
    await expect(card.getByText('Tone 987.5 Hz').first()).toBeVisible({ timeout: 20_000 });
    await expect(card.getByText('Playing', { exact: true }).first()).toBeVisible({ timeout: 20_000 });
    await expect(card.getByText('ATS TEST').first()).toBeVisible();
    const toggle = card.getByRole('switch', { name: /Listen/ });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(await axe.scan({ include: '[data-decoder-id="dab"]' })).toEqual([]);
    // Off from the switch: the card's note goes (the VFOs are mixed again);
    // the worker keeps decoding the chosen service meanwhile.
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(card.getByText('Playing through the speakers.', { exact: false })).toHaveCount(0);
    await expectFocusNotOnBody(page, 'the Listen switch, off');
    // And on again from the switch.
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect(card.getByText('Playing through the speakers.', { exact: false })).toBeVisible();
    await expectFocusNotOnBody(page, 'the Listen switch, on');

    // Exports: the table rows only: no nowPlaying, no PCM, no slideshow.
    await showView(card, 'Table');
    const csv = await exportAs(page, card, 'CSV');
    expect(csv.name).toMatch(/^ats-sdr-dab-\d{8}T\d{6}Z\.csv$/);
    for (const label of ['ATS ONE', 'ATS TWO', 'ATS LOCK']) expect(csv.text).toContain(label);
    expect(csv.text).not.toMatch(/nowPlaying|slideshow/);
    const json = await exportAs(page, card, 'JSON');
    expect(json.name).toMatch(/^ats-sdr-dab-\d{8}T\d{6}Z\.json$/);
    const parsed = JSON.parse(json.text);
    expect(parsed).toMatchObject({ id: 'dab', legalClass: 'L0' });
    expect(json.text).not.toMatch(/nowPlaying|slideshow|"pcm"|Float32/i);
    expect(json.text).toContain('ATS LOCK');
  });

  test('away from 2.048 MS/s the add menu says it needs that rate', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page, { rtlsdr, rate: 2_400_000 });
    await tuneVfoTo(page, 'A', '174.928');
    const output = page.getByTestId('sdr-output-bar');
    await output.getByRole('tab', { name: /^Decoders/ }).click();
    await output.getByRole('button', { name: /^Add decoder/ }).click();
    const item = page.getByRole('button', { name: new RegExp(`^${decoderNames().dab.replace(/[()+]/g, '\\$&')}`) });
    await expect(item).toHaveAttribute('aria-disabled', 'true');
    // The exact rate keeps every digit.
    await expect(item).toContainText('Needs exactly 2.048 MS/s', { timeout: 3_000 });
    await page.keyboard.press('Escape');
    // (The fake plays the block only at 2.048 MS/s: tests/unit/sdrDecoderSignalsDab.test.js.)
    expect((await rtlsdr.snapshot()).sampleRate).toBe(2_400_000);
  });
});
