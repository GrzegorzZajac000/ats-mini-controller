// App code (not a port).
import { expect, test } from '../../support/test.mjs';
import { readFileSync } from 'node:fs';
import { decoderNames, expectFocusNotOnBody, pair, startDecoder, tuneVfoTo } from '../../support/sdr.mjs';

// The signalling decoders (production entries like every other) against the fake
// stick's antennas: DAPNET POCSAG on 439.9875 MHz (a numeric and an alpha
// message at 1200 bit/s, an alpha one at 512 bit/s), VHF ACARS on 131.725
// MHz (a single block and a two-block message), VDL2, DTMF, selcall, DMR and
// TETRA. The first decoder start of a page asks for the one responsibility
// notice (no law named); the decoded rows export to JSON like any decoder's;
// encrypted traffic stays flagged only; a run is not kept across a reload.

test.use({ rtlsdrScenario: 'decoders' });

// Decoded texts (the export must hold one).
const POCSAG_TEXTS = ['0123456789', 'DAPNET TEST 1200', 'SLOW 512'];
const ACARS_TEXTS = ['FUEL 12.4 ETA 1432', 'FIRST PART OF A TWO BLOCK MESSAGE', 'AND ITS SECOND PART', 'SP-LRA', 'SP-LRB'];

/** The responsibility notice: its title, its three plain paragraphs, no law named. */
async function expectResponsibility(notice) {
  await expect(notice).toContainText('ATS Mini Controller is a tool for receiving radio signals.');
  await expect(notice).toContainText('depends on the law where you are');
  await expect(notice).not.toContainText(/art\.|Prawo komunikacji|386|387/);
}

/** The card's Export menu offers CSV and JSON, and the JSON file holds one of `texts`. */
async function expectExport(page, card, texts) {
  await card.getByRole('button', { name: /^Export/ }).click();
  await expect(page.getByRole('button', { name: /^CSV/ })).toBeVisible();
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^JSON/ }).click()]);
  const text = readFileSync(await file.path(), 'utf8');
  expect(texts.some(t => text.includes(t)), `the JSON holds one of ${texts.join(', ')}`).toBe(true);
}

/** A reload (the page's counters start again), a reconnect, and no run or row of `id`. */
async function afterReload(page, rtlsdr, id, texts) {
  await page.reload();
  // The reloaded page installs a fresh fake stick (nothing granted yet).
  await pair(page, { rtlsdr });
  const output = page.getByTestId('sdr-output-bar');
  await output.getByRole('tab', { name: /^Decoders/ }).click();
  await expect(output.locator(`[data-decoder-id="${id}"]`)).toHaveCount(0);
  await expect(output.getByText('No decoder is running.', { exact: false })).toBeVisible();
  for (const text of texts) await expect(page.getByText(text, { exact: false })).toHaveCount(0);
}

test.describe('RTL-SDR signalling decoders', () => {
  test('POCSAG on 439.9875 MHz: the notice first, numeric, alpha and 512 bit/s rows, exports, gone after Stop and reload', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '439.9875', 'nfm');

    // "Decode here" at the VFO offers POCSAG first, as usual at this frequency (hintHz).
    const output = page.getByTestId('sdr-output-bar');
    await page.getByRole('group', { name: 'Spectrum display' }).focus();
    await page.keyboard.press('Shift+F10');
    await page.getByTestId('sdr-spectrum-actions').getByRole('button', { name: 'Decode here' }).click();
    await output.getByRole('button', { name: /^Add decoder/ }).click();
    const titles = Object.values(decoderNames()).map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const first = page.getByRole('button', { name: new RegExp(`^(${titles.join('|')})`) }).first();
    await expect(first).toHaveAccessibleName(/^POCSAG \(pagers\)/);
    await expect(first).toContainText('usual at this frequency');
    await page.keyboard.press('Escape');

    const notice = await startDecoder(page, 'pocsag', 'here', { notice: 'leave' });
    await expectResponsibility(notice);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await notice.getByRole('button', { name: 'I understand' }).click();
    await expect(notice).toBeHidden();
    const card = output.locator('[data-decoder-id="pocsag"]');
    await expect(card).toHaveAttribute('data-runs-in', 'main');

    // Every 5 s: the 1200 bit/s pair from 0 s, the 512 bit/s page from 2 s.
    await expect(card.getByText('0123456789', { exact: true }).first()).toBeVisible({ timeout: 25_000 });
    await expect(card.getByText('DAPNET TEST 1200', { exact: true }).first()).toBeVisible({ timeout: 25_000 });
    await expect(card.getByText('SLOW 512', { exact: true }).first()).toBeVisible({ timeout: 25_000 });
    await expect(card).toHaveAttribute('data-status', 'decoding');
    // A list view: no PNG, no Logbook action.
    await expectExport(page, card, POCSAG_TEXTS);
    await expect(card.getByRole('button', { name: /PNG|Add to log/ })).toHaveCount(0);
    expect(await axe.scan({ include: '[data-decoder-id="pocsag"]' })).toEqual([]);


    await card.getByRole('button', { name: 'Stop POCSAG (pagers)' }).click();
    await expect(card).toHaveCount(0);
    await expect(output.getByText('DAPNET TEST 1200')).toHaveCount(0);
    await expectFocusNotOnBody(page, 'Stop');
    // The acknowledgement holds: a second start asks nothing, and starts empty.
    const again = await startDecoder(page, 'pocsag', 'active', { notice: 'none' });
    await expect(again.getByText('DAPNET TEST 1200')).toHaveCount(0);
    await afterReload(page, rtlsdr, 'pocsag', POCSAG_TEXTS);
  });

  test('ACARS on 131.725 MHz: the notice first, the single block and the two-block message, exports, gone after reload', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '131.725', 'am');

    // Blocks go out one a second, 0.1 s into each: the single block, then the
    // two-block message's ETB and ETX blocks (a 3 s cycle on the fake's
    // stream clock). The run starts just before the ETB block, so the
    // message's two halves arrive in order (a run that starts between them
    // hears the ETX block first and, its key already seen, the next cycle's
    // copy of it as a duplicate).
    const notice = await startDecoder(page, 'acars', 'active', { notice: 'leave' });
    await expectResponsibility(notice);
    await expect.poll(async () => {
      const phase = (await rtlsdr.snapshot()).streamMs % 3_000;
      return phase > 400 && phase < 800;
    }, { timeout: 30_000, intervals: [50] }).toBe(true);
    await notice.getByRole('button', { name: 'I understand' }).click();
    const card = page.getByTestId('sdr-output-bar').locator('[data-decoder-id="acars"]');
    await expect(card).toHaveAttribute('data-runs-in', 'main');
    await expect(card.getByText(/FUEL 12\.4 ETA 1432/).first()).toBeVisible({ timeout: 20_000 });
    // The two blocks (ETB, then ETX) make one message.
    await expect(card.getByText(/FIRST PART OF A TWO BLOCK MESSAGE.*AND ITS SECOND PART/s).first()).toBeVisible({ timeout: 20_000 });
    await expect(card).toHaveAttribute('data-status', 'decoding');
    await expectExport(page, card, ACARS_TEXTS);
    expect(await axe.scan({ include: '[data-decoder-id="acars"]' })).toEqual([]);

    await afterReload(page, rtlsdr, 'acars', ACARS_TEXTS);
  });
});

// One ACARS run over three channels, 131.550, 131.725
// and 131.850 MHz (the `decodersNavtexDsc` antenna), the two extra ones added
// through Decode here (the channel list).
test.describe('ACARS over three channels', () => {
  test.use({ rtlsdrScenario: 'decodersNavtexDsc' });

  test('Decode here adds 131.550 and 131.850 MHz to the running ACARS run', async ({ page, rtlsdr }) => {
    test.setTimeout(120_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '131.725', 'am');
    const notice = await startDecoder(page, 'acars', 'active', { notice: 'leave' });
    await notice.getByRole('button', { name: 'I understand' }).click();
    const output = page.getByTestId('sdr-output-bar');
    const card = output.locator('[data-decoder-id="acars"]');
    await expect(card.getByText(/FUEL 12\.4 ETA 1432/).first()).toBeVisible({ timeout: 20_000 });
    for (const mhz of ['131.55', '131.85']) {
      await tuneVfoTo(page, 'A', mhz);
      await page.getByRole('group', { name: 'Spectrum display' }).focus();
      await page.keyboard.press('Shift+F10');
      await page.getByTestId('sdr-spectrum-actions').getByRole('button', { name: 'Decode here' }).click();
      await output.getByRole('button', { name: /^Add decoder/ }).click();
      const item = page.getByRole('button', { name: /^ACARS \(aircraft messages\)/ });
      await expect(item).toContainText(`Adds a channel at ${Number(mhz).toFixed(3)} MHz`);
      await item.click();
    }
    await expect(output.locator('[data-decoder-id="acars"]')).toHaveCount(1);
    for (const mhz of ['131.550', '131.725', '131.850']) await expect(card.getByRole('button', { name: `Remove channel ${mhz} MHz` })).toBeVisible();
    await expect(card).toHaveAttribute('data-status', 'decoding', { timeout: 20_000 });
  });
});


// VDL Mode 2, like ACARS, one run in its Worker
// over 136.975 MHz (an uplink UI frame from ground station 10A5C3 to
// aircraft 48AE21 and the aircraft's RR, taking turns every 0.5 s) and,
// added through Decode here, 136.725 MHz (a second station, 10A5C7, heard
// from aircraft 3C6DD4): the notice first, live rows, an export, nothing
// left after a reload.
test.describe('VDL2', () => {
  test.use({ rtlsdrScenario: 'decodersVdl2Ism' });
  const VDL2_TEXTS = ['10A5C3', '48AE21', '10A5C7', '3C6DD4'];

  test('VDL2 on 136.975 MHz: the notice first, live frames in its worker, Decode here adds 136.725 MHz, exports', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '136.975', 'am');
    const name = decoderNames().vdl2;

    const notice = await startDecoder(page, 'vdl2', 'active', { notice: 'leave' });
    await expectResponsibility(notice);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await notice.getByRole('button', { name: 'I understand' }).click();
    await expect(notice).toBeHidden();
    const output = page.getByTestId('sdr-output-bar');
    const card = output.locator('[data-decoder-id="vdl2"]');
    await expect(card).toHaveAttribute('data-runs-in', 'worker');
    await expect(card.getByText(/10A5C3 → 48AE21 UI/).first()).toBeVisible({ timeout: 25_000 });
    await expect(card.getByText(/48AE21 → 10A5C3 RR/).first()).toBeVisible({ timeout: 25_000 });
    await expect(card).toHaveAttribute('data-status', 'decoding');

    // Decode here at 136.725 MHz joins the run as a second channel (in the worker).
    await tuneVfoTo(page, 'A', '136.725');
    await page.getByRole('group', { name: 'Spectrum display' }).focus();
    await page.keyboard.press('Shift+F10');
    await page.getByTestId('sdr-spectrum-actions').getByRole('button', { name: 'Decode here' }).click();
    await output.getByRole('button', { name: /^Add decoder/ }).click();
    const item = page.getByRole('button', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) });
    await expect(item).toContainText('Adds a channel at 136.725 MHz');
    await item.click();
    await expect(output.locator('[data-decoder-id="vdl2"]')).toHaveCount(1);
    for (const mhz of ['136.725', '136.975']) await expect(card.getByRole('button', { name: `Remove channel ${mhz} MHz` })).toBeVisible();
    await expect(card.getByText(/3C6DD4 → 10A5C7 UI/).first()).toBeVisible({ timeout: 25_000 });

    // A list view: no PNG, no Logbook action.
    await expectExport(page, card, VDL2_TEXTS);
    await expect(card.getByRole('button', { name: /PNG|Add to log/ })).toHaveCount(0);
    expect(await axe.scan({ include: '[data-decoder-id="vdl2"]' })).toEqual([]);
    await afterReload(page, rtlsdr, 'vdl2', VDL2_TEXTS.map(id => `${id} →`));
  });
});

// DTMF, like POCSAG, on the fake's
// `decodersDab` antenna: an NFM transmitter on 145.500 MHz keyed 2 s on /
// 6 s off, each on-time opening with all 16 digits. A burst's row appears
// 1.5 s after its last digit. The notice first, live rows, an export,
// nothing left after a reload.
test.describe('DTMF', () => {
  test.use({ rtlsdrScenario: 'decodersDab' });
  const DTMF_TEXTS = ['123A456B789C*0#D'];

  test('DTMF on 145.500 MHz NFM: the notice first, the 16-digit burst as a live row, exports, gone after reload', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '145.5', 'nfm');
    const name = decoderNames().dtmf;

    const notice = await startDecoder(page, 'dtmf', 'active', { notice: 'leave' });
    await expectResponsibility(notice);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await notice.getByRole('button', { name: 'I understand' }).click();
    await expect(notice).toBeHidden();
    const card = page.getByTestId('sdr-output-bar').locator('[data-decoder-id="dtmf"]');
    await expect(card).toHaveAttribute('data-runs-in', 'main');
    // One 8 s cycle plus the 1.5 s that closes a burst.
    await expect(card.getByText(DTMF_TEXTS[0], { exact: true }).first()).toBeVisible({ timeout: 25_000 });
    await expect(card).toHaveAttribute('data-status', 'decoding');
    // The next burst is a second row, the same digits (a burst never merges across the 6 s gap).
    await expect(card.getByText(DTMF_TEXTS[0], { exact: true })).toHaveCount(2, { timeout: 25_000 });
    // A list view: no PNG, no Logbook action.
    await expectExport(page, card, DTMF_TEXTS);
    await expect(card.getByRole('button', { name: /PNG|Add to log/ })).toHaveCount(0);
    expect(await axe.scan({ include: '[data-decoder-id="dtmf"]' })).toEqual([]);

    await card.getByRole('button', { name: `Stop ${name}` }).click();
    await expect(card).toHaveCount(0);
    await expectFocusNotOnBody(page, 'Stop');
    await afterReload(page, rtlsdr, 'dtmf', DTMF_TEXTS);
  });
});

// selcall, like DTMF, on the fake's
// `decodersBeacons` antenna: an NFM transmitter on 145.500 MHz sending the ZVEI 1
// sequence 12345 every 4 s. The notice first, a live row, an export,
// nothing left after a reload.
test.describe('Selcall', () => {
  test.use({ rtlsdrScenario: 'decodersBeacons' });
  const SELCALL_TEXTS = ['12345'];

  test('selcall on 145.500 MHz NFM: the notice first, the sequence as a live row, exports, gone after reload', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '145.5', 'nfm');
    const name = decoderNames().selcall;

    const notice = await startDecoder(page, 'selcall', 'active', { notice: 'leave' });
    await expectResponsibility(notice);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await notice.getByRole('button', { name: 'I understand' }).click();
    await expect(notice).toBeHidden();
    const card = page.getByTestId('sdr-output-bar').locator('[data-decoder-id="selcall"]');
    await expect(card).toHaveAttribute('data-runs-in', 'main');
    await expect(card.getByText(/12345/).first()).toBeVisible({ timeout: 30_000 });
    await expect(card).toHaveAttribute('data-status', 'decoding');
    // A list view: no PNG, no Logbook action.
    await expectExport(page, card, SELCALL_TEXTS);
    await expect(card.getByRole('button', { name: /PNG|Add to log/ })).toHaveCount(0);
    expect(await axe.scan({ include: '[data-decoder-id="selcall"]' })).toEqual([]);

    await card.getByRole('button', { name: `Stop ${name}` }).click();
    await expect(card).toHaveCount(0);
    await expectFocusNotOnBody(page, 'Stop');
    await afterReload(page, rtlsdr, 'selcall', SELCALL_TEXTS);
  });
});

// DMR Tier II signalling, like selcall, one run in
// its Worker over 438.500 MHz (a group voice call in an 840 ms loop on the
// `decodersDmrModeAc` antenna): the notice first, the live call row and table,
// an export, nothing left after a reload.
test.describe('DMR', () => {
  test.use({ rtlsdrScenario: 'decodersDmrModeAc' });
  const DMR_TEXTS = ['Group call 9 from 1234567', '1234567'];

  test('DMR on 438.500 MHz: the notice first, the live group call, exports, gone after reload', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '438.5', 'nfm');
    const name = decoderNames().dmr;

    const notice = await startDecoder(page, 'dmr', 'active', { notice: 'leave' });
    await expectResponsibility(notice);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await notice.getByRole('button', { name: 'I understand' }).click();
    await expect(notice).toBeHidden();
    const card = page.getByTestId('sdr-output-bar').locator('[data-decoder-id="dmr"]');
    await expect(card).toHaveAttribute('data-runs-in', 'worker');
    await expect(card.getByText('Group call 9 from 1234567').first()).toBeVisible({ timeout: 60_000 });
    await expect(card).toHaveAttribute('data-status', 'decoding');
    // A list view: no PNG, no Logbook action.
    await expectExport(page, card, DMR_TEXTS);
    await expect(card.getByRole('button', { name: /PNG|Add to log/ })).toHaveCount(0);
    expect(await axe.scan({ include: '[data-decoder-id="dmr"]' })).toEqual([]);

    await card.getByRole('button', { name: `Stop ${name}` }).click();
    await expect(card).toHaveCount(0);
    await expect(page.getByText('1234567')).toHaveCount(0);
    await expectFocusNotOnBody(page, 'Stop');
    await afterReload(page, rtlsdr, 'dmr', DMR_TEXTS);
  });
});

// TETRA V+D signalling, like DMR, one run in its
// Worker over 391.500 MHz (a made-up cell in a 2.040 s loop on the
// `decodersTetra` antenna): the notice first, the live call row, an export,
// nothing left after a reload.
test.describe('TETRA', () => {
  test.use({ rtlsdrScenario: 'decodersTetra' });
  const TETRA_TEXTS = ['Call 7 from 2000001', '2000001', 'Neighbour carrier 3661'];

  test('TETRA on 391.500 MHz: the notice first, the live call, exports, gone after reload', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '391.5', 'nfm');
    const name = decoderNames().tetra;

    const notice = await startDecoder(page, 'tetra', 'active', { notice: 'leave' });
    await expectResponsibility(notice);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await notice.getByRole('button', { name: 'I understand' }).click();
    await expect(notice).toBeHidden();
    const card = page.getByTestId('sdr-output-bar').locator('[data-decoder-id="tetra"]');
    await expect(card).toHaveAttribute('data-runs-in', 'worker');
    await expect(card.getByText('Call 7 from 2000001').first()).toBeVisible({ timeout: 60_000 });
    await expect(card).toHaveAttribute('data-status', 'decoding');
    // A list view: no PNG, no Logbook action.
    await expectExport(page, card, TETRA_TEXTS);
    await expect(card.getByRole('button', { name: /PNG|Add to log/ })).toHaveCount(0);
    expect(await axe.scan({ include: '[data-decoder-id="tetra"]' })).toEqual([]);

    await card.getByRole('button', { name: `Stop ${name}` }).click();
    await expect(card).toHaveCount(0);
    await expect(page.getByText('2000001')).toHaveCount(0);
    await expectFocusNotOnBody(page, 'Stop');
    await afterReload(page, rtlsdr, 'tetra', TETRA_TEXTS);
  });
});
