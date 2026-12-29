// App code (not a port). The open flow of an IQ file: the connect card's
// "Open an IQ file", the dialog for a file whose metadata leaves something
// out, the refusals, the stick session a file ends, the lost state of a file
// that can no longer be read, and that nothing leaves the browser.
import { expect, test } from '../../support/test.mjs';
import { GQRX_FILE, WORKBENCH, gqrxBin, rdsSigmf, workbenchWav } from '../../support/iqFiles.mjs';
import { expectSignal, openIqFile, openOutputTab, pair } from '../../support/sdr.mjs';

const card = page => page.getByTestId('sdr-connect');
const workspace = page => page.getByTestId('sdr-workspace');

async function toCard(page) {
  await page.goto('/en');
  await expect(card(page)).toBeVisible({ timeout: 15_000 });
}

/** Every request from now on, as URLs. */
function watchRequests(page) {
  const urls = [];
  page.on('request', request => urls.push(request.url()));
  return urls;
}

test.describe('RTL-SDR mode: opening an IQ file', () => {
  // Build the files before the clock of the first test starts (seconds each
  // on a loaded machine; once per worker).
  test.beforeAll(() => {
    workbenchWav();
    gqrxBin();
    rdsSigmf();
  });

  test('our own WAV (ICMT) opens at once, shows its carriers, and focus is on the frequency field', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    expect(rtlsdr).toBeTruthy(); // the fixture seeds the RTL-SDR family; no stick is paired
    await toCard(page);
    await openIqFile(page, workbenchWav());
    await expect(workspace(page)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('[data-sdr-freq]').first()).toBeFocused({ timeout: 5_000 });
    await openOutputTab(page, /^Signals in view/);
    await expectSignal(page, WORKBENCH.cwHz);
  });

  test('a GQRX raw file opens through the dialog, its centre prefilled from the name', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(60_000);
    expect(rtlsdr).toBeTruthy();
    await toCard(page);
    const opener = card(page).getByRole('button', { name: 'Open an IQ file' });
    await openIqFile(page, gqrxBin());
    const dialog = page.getByRole('dialog', { name: 'Open an IQ recording' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(GQRX_FILE.name);
    await expect(dialog).toContainText('1.024 MS/s');
    const centre = dialog.getByRole('textbox', { name: 'Centre frequency (MHz)' });
    await expect(centre).toHaveValue('145.000');
    await expect(centre).toBeFocused();
    await expect(dialog).toContainText('From the file name.');
    await expect(dialog.getByRole('combobox', { name: 'Sample type' })).toHaveValue('cu8');
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);

    // Cancel gives focus back to the button that opened it.
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();

    await openIqFile(page, gqrxBin());
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Play' }).click();
    await expect(workspace(page)).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[data-sdr-freq]').first()).toBeFocused({ timeout: 5_000 });
  });

  test('a refused file is one alert on the card, with Choose again', async ({ page, rtlsdr, axe }) => {
    expect(rtlsdr).toBeTruthy();
    await toCard(page);
    await openIqFile(page, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not an IQ recording at all, just words') });
    const alert = card(page).getByRole('alert');
    await expect(alert).toHaveCount(1);
    await expect(alert).toContainText('notes.txt is not an IQ recording');
    await expect(card(page).getByRole('button', { name: 'Choose again' })).toBeVisible();
    expect(await axe.scan({ include: '[data-testid="sdr-connect"]' })).toEqual([]);

    // A SigMF metadata file alone asks for its data file too.
    await openIqFile(page, rdsSigmf()[0], { button: card(page).getByRole('button', { name: 'Choose again' }) });
    await expect(card(page).getByRole('alert')).toContainText('.sigmf-data together');
    // And the pair, chosen together, opens.
    await openIqFile(page, rdsSigmf(), { button: card(page).getByRole('button', { name: 'Choose again' }) });
    await expect(workspace(page)).toBeVisible({ timeout: 20_000 });
  });

  test('opening a file ends a stick session; closing the file returns to the card with the stick', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await toCard(page);
    await pair(page);
    await page.getByRole('button', { name: 'Recording settings' }).click();
    const open = page.getByRole('dialog', { name: 'Recording settings' }).getByRole('button', { name: 'Open an IQ file…' });
    await openIqFile(page, workbenchWav(), { button: open });
    // The stick is let go: no more transfers once the file runs.
    await expect.poll(async () => (await rtlsdr.snapshot()).opened, { message: 'the stick was not let go', timeout: 10_000 }).toBe(false);
    await expect(page.locator('[data-sdr-freq]').first()).toBeVisible({ timeout: 20_000 });

    const strip = page.getByTestId('sdr-status-bar');
    await strip.getByRole('button', { name: /^Receiver connection/ }).click();
    await strip.getByRole('button', { name: /^(Close the file|Disconnect)$/ }).click();
    await expect(card(page)).toBeVisible({ timeout: 10_000 });
    await expect(card(page).getByRole('button', { name: 'Connect Blog V4' })).toBeVisible();
  });

  test('a file that can no longer be read is a loss with no Reconnect, its own words and a way on', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(60_000);
    expect(rtlsdr).toBeTruthy();
    await toCard(page);
    await openIqFile(page, workbenchWav());
    await expect(workspace(page)).toBeVisible({ timeout: 20_000 });
    // The file goes away under the reader (a drive pulled, a file changed
    // on disk): every read from now on is refused.
    await page.evaluate(() => {
      const slice = Blob.prototype.slice;
      Blob.prototype.slice = function sliced(...args) {
        const part = slice.apply(this, args);
        Object.defineProperty(part, 'arrayBuffer', {
          value: () => Promise.reject(new DOMException('The file could not be read.', 'NotReadableError')),
        });
        return part;
      };
    });
    const banner = page.getByTestId('sdr-lost-banner');
    await expect(banner).toBeVisible({ timeout: 10_000 });
    const alert = banner.getByRole('alert');
    await expect(alert).toContainText('The recording can no longer be read');
    await expect(alert).toContainText(/\d{2}:\d{2}:\d{2} UTC/);
    await expect(workspace(page).getByRole('alert')).toHaveCount(1);
    await expect(banner.getByRole('button', { name: 'Reconnect' })).toHaveCount(0);
    await expect(banner.getByRole('button', { name: 'Open another file' })).toBeVisible();
    await expect(banner.getByRole('button', { name: 'Close' })).toBeVisible();
    await expect(page.locator('body')).not.toBeFocused();
    expect(await axe.scan({ include: '[data-testid="sdr-workspace"]' })).toEqual([]);

    await banner.getByRole('button', { name: 'Close' }).click();
    await expect(card(page)).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(false);
  });

  test('nothing about the file leaves the browser', async ({ page, rtlsdr, baseURL }) => {
    test.setTimeout(60_000);
    expect(rtlsdr).toBeTruthy();
    await toCard(page);
    const urls = watchRequests(page);
    await openIqFile(page, workbenchWav());
    await expect(workspace(page)).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(4_500); // the whole file plays
    const origin = new URL(baseURL).origin;
    const off = urls.filter(url => !url.startsWith('blob:') && !url.startsWith('data:') && new URL(url).origin !== origin);
    expect(off, 'requests to another origin').toEqual([]);
    const notStatic = urls.filter(url => url.startsWith(origin) && !new URL(url).pathname.startsWith('/_next/static/'));
    expect(notStatic, 'same-origin requests beyond the static chunks').toEqual([]);
  });
});
