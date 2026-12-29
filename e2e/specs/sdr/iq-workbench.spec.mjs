// App code (not a port). The offline workbench: an IQ capture made on the
// fake stick reopens from Recordings as the source with its exact centre
// (the ICMT comment or the SigMF metadata, no dialog), a tune outside the
// recording says the band, the one-window scanner finds the file's carriers
// (its hits timed in the file), burst marks carry the file's time in Events
// and on the waterfall's hover, an audio recording of the file is saved and
// plays, and an FM file decodes its RDS.
//
// IQ captures need a folder (the engine writes them through the File System
// Access API): the page gets an in-memory `showDirectoryPicker` (below),
// whose files the engine reads back through the handles it kept.
import { expect, test } from '../../support/test.mjs';
import { RDS_FILE, WORKBENCH, rdsSigmf, workbenchWav } from '../../support/iqFiles.mjs';
import { openIqFile, openOutputTab, openRailSection, pair, typeFrequency, vfoFrequencyHz } from '../../support/sdr.mjs';
import { installIqFolder } from '../../support/uxSweep.mjs';

// Where pairing leaves the capture at 2.4 MS/s: VFO A (145.5 MHz) a quarter
// of the rate off DC.
const PAIRED_CENTRE_HZ = 144_900_000;
const workspace = page => page.getByTestId('sdr-workspace');
const card = page => page.getByTestId('sdr-connect');
const toasts = page => page.locator('[data-toast-stack]');
// A burst needs the detector's 5 s warm-up behind it (BURST_WARMUP_S), which
// every loop wrap restarts: the 4 s workbench file never gets there, so the
// burst case plays a 10 s one (the same carriers) straight through.
const BURST_SECONDS = 10;

/** An in-memory folder for showDirectoryPicker (uxSweep.mjs, shared with the sweeps' file pass). */
const installFolder = installIqFolder;

/** R from outside every field (the shortcuts stay out of text fields). */
async function pressKey(page, key) {
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press(key);
}

/** The Recording settings dialog (beside the VFO bar's Record button). */
async function recordingSettings(page) {
  await page.getByRole('button', { name: 'Recording settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Recording settings' });
  await expect(dialog).toBeVisible();
  return dialog;
}

const announcer = page => page.getByTestId('sdr-status-bar').getByRole('status');

/** Record `ms` of IQ in `format` on the paired fake stick; the saved row's file name. */
async function recordIq(page, format, ms = 3000) {
  const dialog = await recordingSettings(page);
  await dialog.getByRole('radio', { name: 'IQ', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'IQ format' }).selectOption({ label: format });
  await dialog.getByRole('button', { name: 'Choose folder' }).click();
  await expect(dialog.getByText('Saving to workbench.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await pressKey(page, 'r');
  await expect(announcer(page)).toHaveText(/^Recording started: /);
  await page.waitForTimeout(ms);
  await pressKey(page, 'r');
  await expect(announcer(page)).toHaveText(/^Recording saved: /, { timeout: 10_000 });
  const said = await announcer(page).textContent();
  // A SigMF capture names its data file first.
  return said.replace(/^Recording saved: /, '').split(', ')[0];
}

test.describe('RTL-SDR: the offline workbench', () => {
  test.beforeAll(() => {
    workbenchWav();
    workbenchWav({ seconds: BURST_SECONDS });
    rdsSigmf();
  });

  for (const format of ['SigMF', 'WAV · u8']) {
    test(`an IQ capture (${format}) made on the stick reopens from Recordings with its exact centre, no dialog`, async ({ page, rtlsdr }) => {
      test.setTimeout(90_000);
      await installFolder(page);
      await page.goto('/en');
      await pair(page);
      await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
      const vfoHz = await vfoFrequencyHz(page);
      const fileName = await recordIq(page, format);

      await openOutputTab(page, /^Recordings/);
      await page.getByRole('button', { name: `Open ${fileName} as source` }).click();
      // The file's own metadata names rate and centre: no dialog asks.
      await expect(page.getByTestId('sdr-status-bar').getByRole('button', { name: /^Receiver connection: / }))
        .toHaveAccessibleName(`Receiver connection: ${fileName}`, { timeout: 20_000 });
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await openRailSection(page, 'Source');
      const centre = workspace(page).getByRole('textbox', { name: 'Centre frequency' });
      await expect(centre).toHaveValue('144.900');
      await expect(workspace(page).getByText('Guessed from the file name: check it.')).toHaveCount(0);
      // The VFO the capture was made on is where it was, on its signal.
      expect(await vfoFrequencyHz(page)).toBe(vfoHz);

      // Outside the recording: the band, in a polite toast; the VFO stays.
      await typeFrequency(page, '150M');
      await expect(toasts(page)).toContainText('This recording covers 143.700–146.100 MHz.');
      expect(await vfoFrequencyHz(page)).toBe(vfoHz);
    });
  }

  test('the workbench file: the one-window scan finds its carriers, its hits are timed in the file, audio records and plays', async ({ page, rtlsdr }) => {
    test.setTimeout(120_000);
    expect(rtlsdr).toBeTruthy();
    await page.goto('/en');
    await expect(card(page)).toBeVisible({ timeout: 15_000 });
    await openIqFile(page, workbenchWav());
    await expect(workspace(page)).toBeVisible({ timeout: 20_000 });
    // Four seconds of file: round and round while the scan watches.
    await page.getByRole('button', { name: 'Loop' }).click();

    // The scanner: one window, at the file's centre. The window's
    // usable share is 0.75 of 1.024 MS/s, 144.616–145.384 MHz: a scan of
    // 144.7–145.4 would reach past it (outsideRecording), so 145.35.
    await pressKey(page, 's');
    const panel = page.getByTestId('sdr-side-panel');
    await panel.getByRole('radio', { name: 'Range' }).click();
    for (const [name, value] of [['From', '144.7'], ['To', '145.35']]) {
      const field = panel.getByRole('textbox', { name });
      await field.fill(value);
      await field.press('Enter');
    }
    await panel.getByRole('combobox', { name: 'Step' }).selectOption('12500');
    await panel.getByRole('combobox', { name: 'On signal' }).selectOption('log');
    await panel.getByRole('button', { name: 'Start scan' }).click();
    const hits = panel.getByRole('list', { name: 'Hits' });
    await expect(hits).toContainText('144.800.000', { timeout: 15_000 });
    await expect(hits).toContainText('145.250.000', { timeout: 15_000 });
    await panel.getByRole('button', { name: /^Stop/ }).first().click();

    // Events: the scanner's hits timed in the file (its place, then the
    // UTC time its start gives).
    await openOutputTab(page, /^Events/);
    const grid = page.getByRole('grid', { name: 'Events' });
    await expect(grid.getByRole('columnheader').first()).toHaveText('Time in file');
    const hitRow = grid.locator('tr[data-mark-id]').filter({ hasText: 'Scanner hit' }).first();
    await expect(hitRow).toContainText(/\d:\d\d · 08:00:0\d UTC/, { timeout: 10_000 });

    // Audio from the file at 1×: Record works, the row is saved and plays.
    await pressKey(page, 'r');
    await expect(announcer(page)).toHaveText(/^Recording started: /);
    await page.waitForTimeout(1500);
    await pressKey(page, 'r');
    await expect(announcer(page)).toHaveText(/^Recording saved: /, { timeout: 10_000 });
    const saved = (await announcer(page).textContent()).replace(/^Recording saved: /, '').split(', ')[0];
    expect(saved).toMatch(/^145\d+_NFM_.*\.wav$/);
    await openOutputTab(page, /^Recordings/);
    const play = page.getByRole('button', { name: `Play ${saved}`, exact: true });
    await expect(play).toBeVisible();
    // It plays: the row's button turns into Stop, and no "could not play" toast.
    await play.click();
    await expect(page.getByRole('button', { name: `Stop ${saved}`, exact: true })).toBeVisible({ timeout: 5_000 });
    await expect(toasts(page)).not.toContainText(`Could not play ${saved}`);
    await page.getByRole('button', { name: `Stop ${saved}`, exact: true }).click();
    await expect(play).toBeVisible();
  });

  test('a burst in the file: Events lists it at its place in the file and the file\'s UTC time, the waterfall hover reads file time', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    expect(rtlsdr).toBeTruthy();
    await page.goto('/en');
    await expect(card(page)).toBeVisible({ timeout: 15_000 });
    await openIqFile(page, workbenchWav({ seconds: BURST_SECONDS }));
    await expect(workspace(page)).toBeVisible({ timeout: 20_000 });
    await openOutputTab(page, /^Events/);
    const grid = page.getByRole('grid', { name: 'Events' });
    await expect(grid.getByRole('columnheader').first()).toHaveText('Time in file');
    // The keyed NFM transmission (1 s on, 1 s off from 0:00) opens a burst
    // once the warm-up is over: at 0:06 of the file, 08:00:06 UTC by its
    // start (ICMT start=08:00:00Z). Its place and its UTC time agree.
    const bursts = grid.locator('tr[data-mark-id]').filter({ hasText: 'Burst' });
    await expect(bursts.first()).toBeVisible({ timeout: 20_000 });
    const row = await bursts.first().evaluate(r => ({ time: r.cells[0].textContent, hz: Number(r.getAttribute('data-freq-hz')) }));
    expect(Math.abs(row.hz - WORKBENCH.nfmHz), 'the burst is the keyed carrier').toBeLessThanOrEqual(5_000);
    const [, m, ss, utc] = row.time.match(/^(\d+):(\d\d) · 08:00:(\d\d) UTC$/) ?? [];
    expect(m, `"${row.time}" is a place in the file and a UTC time`).toBeDefined();
    const place = Number(m) * 60 + Number(ss);
    expect(place, 'after the 5 s warm-up, inside the 10 s file').toBeGreaterThanOrEqual(5);
    expect(place).toBeLessThan(BURST_SECONDS);
    expect(Number(utc), 'the UTC time is the file start plus the place').toBe(place);

    // The waterfall's hover in file time ("… UTC · 0:07 in the file").
    const canvas = page.getByTestId('sdr-waterfall-row').locator('canvas');
    const box = await canvas.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 12);
    await expect(page.getByTestId('sdr-waterfall-hover')).toContainText(/08:00:\d\d UTC · \d:\d\d in the file/);
    await expect(page.getByTestId('sdr-waterfall-hover')).not.toContainText(/s ago/);
  });

  test('an FM SigMF file decodes its RDS: PS "RADIO 98"', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    expect(rtlsdr).toBeTruthy();
    await page.goto('/en');
    await expect(card(page)).toBeVisible({ timeout: 15_000 });
    await openIqFile(page, rdsSigmf());
    await expect(workspace(page)).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Loop' }).click();
    const spin = await typeFrequency(page, `${RDS_FILE.stationHz / 1e6}M`);
    await expect(spin).toHaveAttribute('aria-valuenow', String(RDS_FILE.stationHz));
    await pressKey(page, 'w');
    const bar = page.getByTestId('sdr-output-bar');
    await bar.getByRole('tab', { name: 'RDS', exact: true }).click();
    await expect(bar.getByText(RDS_FILE.ps, { exact: true })).toBeVisible({ timeout: 15_000 });
  });

  test('the workbench file\'s own centre is exact too (ICMT), its VFO inside', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    expect(rtlsdr).toBeTruthy();
    await page.goto('/en');
    await expect(card(page)).toBeVisible({ timeout: 15_000 });
    await openIqFile(page, workbenchWav());
    await expect(workspace(page)).toBeVisible({ timeout: 20_000 });
    await openRailSection(page, 'Source');
    await expect(workspace(page).getByRole('textbox', { name: 'Centre frequency' })).toHaveValue('145.000');
    const hz = await vfoFrequencyHz(page);
    expect(Math.abs(hz - WORKBENCH.centreHz)).toBeLessThanOrEqual(WORKBENCH.rate / 2);
  });
});
