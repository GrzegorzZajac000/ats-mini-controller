import { expect, test } from '../../support/test.mjs';
import { pair } from '../../support/sdr.mjs';

// The recording settings and the live card moved from the rail to a dialog
// beside the VFO bar's Record button.
async function openRecordingSettings(page) {
  await page.getByRole('button', { name: 'Recording settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Recording settings' });
  await expect(dialog).toBeVisible();
  return dialog;
}

// Where pairing leaves the capture: VFO A (145.5 MHz) a quarter of 2.4 MS/s
// off DC (connect follows the VFO too).
const PAIRED_CENTRE_HZ = 144_900_000;

// Recording end to end against the fake stick (e2e/support/fakeRtlsdr.mjs):
// the R key, the strip's "● REC 02:13", the rail's live card and Stop, the
// file, the Recordings tab, and what a lost stick or a schedule entry due at
// connect does to a capture. Without a folder the files go to Downloads, so
// every stop is a `download` event.

const FILE = /^145500000_NFM_\d{8}T\d{6}Z\.wav$/;

/** R from outside every field (the shortcuts stay out of text fields). */
async function pressR(page) {
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('r');
}

/** The strip's one polite status (start and save, announced once each). */
const announcer = page => page.getByTestId('sdr-status-bar').getByRole('status');

/** The fake's stick (vid:pid:serial), the key of its stored profile. */
const STICK = '3034:10296:00000001';

/**
 * VFO A at squelch 100 (threshold 0 dBFS: shut on anything the fake sends),
 * so a squelch-gated capture holds, paused. The default squelch, 0, is off.
 */
const SHUT_SQUELCH = { 'ats-mini-sdr-settings': JSON.stringify({ sticks: { [STICK]: { vfos: [{ freqHz: 145_500_000, mode: 'nfm', squelch: 100 }] } } }) };

/** The Recordings tab with its count N (the Output section is open for good on a desktop). */
const recordingsButton = (page, n) => page.getByTestId('sdr-output-bar').getByRole('tab', { name: `Recordings ${n}`, exact: true });

test.describe('RTL-SDR recording', () => {
  test('R records, the strip times it, the rail stops it, the file downloads and the strip says it was saved', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);

    // The default squelch is off: the squelch-gated capture records.
    await pressR(page);
    const rec = page.getByTestId('sdr-rec');
    await expect(rec).toContainText(/REC\s*00:0\d/);
    await expect(rec).not.toContainText('paused');
    await expect(announcer(page)).toHaveText(/^Recording started: 145500000_NFM_\d{8}T\d{6}Z\.wav$/);
    // The timer is no live region, nor inside one.
    expect(await rec.locator('time').evaluate(node => node.closest('[aria-live], [role="status"], [role="alert"]'))).toBeNull();
    await expect.poll(async () => rec.locator('time').innerText(), { message: 'the REC timer never moved', timeout: 10_000 })
      .toMatch(/^00:0[2-9]$/);
    // A tick announces nothing.
    await expect(announcer(page)).toHaveText(/^Recording started: /);

    const rail = await openRecordingSettings(page);
    const card = rail.getByRole('group', { name: /^Recording · \d\d:\d\d$/ });
    await expect(card).toBeVisible();
    await expect(card).toContainText(/145500000_NFM_\d{8}T\d{6}Z\.wav/);
    await expect(rail.getByRole('button', { name: 'Start recording' })).toHaveCount(0);
    const stop = rail.getByRole('button', { name: 'Stop recording' });
    // Measured once the dialog has settled (it fades in from a slight scale).
    await expect.poll(async () => (await stop.boundingBox()).height, { message: 'the Stop button is at least 40 px tall' }).toBeGreaterThanOrEqual(40);

    const download = page.waitForEvent('download');
    await stop.click();
    expect((await download).suggestedFilename()).toMatch(FILE);
    // One button that changes its face: focus stays on it.
    await expect(rail.getByRole('button', { name: 'Start recording' })).toBeFocused();
    await expect(card).toHaveCount(0);
    await expect(rec).toHaveCount(0);
    await expect(announcer(page)).toHaveText(/^Recording saved: 145500000_NFM_\d{8}T\d{6}Z\.wav$/);
    await page.keyboard.press('Escape');
    await expect(rail).toBeHidden();

    await recordingsButton(page, 1).click();
    const row = page.getByTestId('sdr-output-bar').getByRole('listitem');
    await expect(row).toHaveCount(1);
    await expect(row.getByRole('button', { name: /^Download 145500000_NFM_/ })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Stop' })).toHaveCount(0);
  });

  test('while a capture runs the strip and the recording settings pass axe', async ({ page, rtlsdr, axe, storage }) => {
    test.setTimeout(45_000);
    await storage.seed(SHUT_SQUELCH);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    await pressR(page);
    await expect(page.getByTestId('sdr-rec')).toBeVisible();
    // Squelch-gated behind a shut squelch: the paused state shows in both.
    await expect(page.getByTestId('sdr-rec')).toContainText('paused');
    const rail = await openRecordingSettings(page);
    await expect(rail.getByRole('group', { name: /^Recording · / })).toContainText('Paused while the squelch is closed.');
    expect(await axe.scan({ include: ['[data-testid="sdr-status-bar"]', 'dialog[open]'] })).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(rail).toBeHidden();
    // R again stops the same session.
    const download = page.waitForEvent('download');
    await pressR(page);
    expect((await download).suggestedFilename()).toMatch(FILE);
    await expect(page.getByTestId('sdr-rec')).toHaveCount(0);
  });
});

test.describe('RTL-SDR recording: the stick drops out mid-capture', () => {
  // The fake unplugs the stick this long after its first bulk transfer:
  // longer than the scenario's 3 s, so R lands well before the loss.
  test.use({ rtlsdrScenario: 'lost', rtlsdrConfig: { lostAfterMs: 5_000 } });

  test('the capture is saved up to the loss: the banner says so, the file downloads, the row is finished', async ({ page, rtlsdr }) => {
    test.setTimeout(45_000);
    await page.goto('/en');
    const download = page.waitForEvent('download', { timeout: 20_000 });
    await pair(page);
    await pressR(page);
    await expect(page.getByTestId('sdr-rec')).toBeVisible();
    await expect.poll(async () => (await rtlsdr.snapshot()).plugged, { timeout: 15_000 }).toBe(false);

    const banner = page.getByTestId('sdr-lost-banner');
    await expect(banner).toBeVisible({ timeout: 10_000 });
    await expect(banner).toContainText('the recording was saved up to that moment');
    expect((await download).suggestedFilename()).toMatch(FILE);
    await expect(page.getByTestId('sdr-rec')).toHaveCount(0);
    await expect(announcer(page)).toHaveText(/^Recording saved: /);

    await banner.getByRole('button', { name: 'Open recordings' }).click();
    const row = page.getByTestId('sdr-output-bar').getByRole('listitem');
    await expect(row).toHaveCount(1);
    await expect(row.getByRole('button', { name: /^Download 145500000_NFM_/ })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Stop' })).toHaveCount(0);
  });
});

test.describe('RTL-SDR recording: a schedule entry already due when the stick connects', () => {
  // The connect re-arms the schedule and the fire that
  // lands during the connect is held until it ends: one capture, not two.
  test('records exactly once, shows REC, and stops from the rail', async ({ page, rtlsdr, storage }) => {
    test.setTimeout(45_000);
    await storage.seed({
      'ats-mini-sdr-settings': JSON.stringify({
        sticks: {
          [STICK]: {
            schedule: [{ id: 'e2e-sched', startUtc: new Date(Date.now() - 30_000).toISOString(), minutes: 5, freqHz: 145_500_000, mode: 'nfm' }],
          },
        },
      }),
    });
    await page.goto('/en');
    await pair(page);
    await expect(recordingsButton(page, 1)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('sdr-rec')).toBeVisible();
    // It stays one for 3 s (a second fire would add a row, or toast "busy").
    for (let elapsed = 0; elapsed < 3_000; elapsed += 500) {
      await expect(recordingsButton(page, 1)).toBeVisible();
      await page.waitForTimeout(500);
    }
    // The miss toasts would say so whichever rail section is open (the next
    // test shows one with Recording closed): none came.
    await expect(page.getByText(/Scheduled capture missed/)).toHaveCount(0);
    expect((await rtlsdr.snapshot()).streaming).toBe(true);

    const rail = await openRecordingSettings(page);
    const download = page.waitForEvent('download');
    await rail.getByRole('button', { name: 'Stop recording' }).click();
    expect((await download).suggestedFilename()).toMatch(FILE);
    await expect(page.getByTestId('sdr-rec')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(recordingsButton(page, 1)).toBeVisible();
  });

  test('an entry that cannot start says so, with the recording settings closed', async ({ page, rtlsdr, storage }) => {
    test.setTimeout(45_000);
    // IQ without a folder: the engine refuses, and the miss is a polite toast.
    await storage.seed({
      'ats-mini-sdr-settings': JSON.stringify({
        sticks: {
          [STICK]: {
            recordMode: 'iq',
            schedule: [{ id: 'e2e-sched-iq', startUtc: new Date(Date.now() - 30_000).toISOString(), minutes: 5, freqHz: 145_500_000, mode: 'nfm' }],
          },
        },
      }),
    });
    await page.goto('/en');
    await pair(page);
    await expect(page.getByRole('button', { name: 'Recording settings' })).toHaveAttribute('aria-expanded', 'false');
    const missed = page.getByText('Scheduled IQ capture missed — no folder picked.');
    await expect(missed).toBeVisible({ timeout: 10_000 });
    // Polite: in the toast stack's status region, not its alert one.
    expect(await missed.evaluate(node => node.closest('[role="status"], [role="alert"]')?.getAttribute('role'))).toBe('status');
    await expect(page.getByTestId('sdr-rec')).toHaveCount(0);
    expect((await rtlsdr.snapshot()).streaming).toBe(true);
  });
});
