// App code (not a port).
import { readFileSync } from 'node:fs';
import { expect, test } from '../../support/test.mjs';
import { expectFocusNotOnBody, pair, startDecoder } from '../../support/sdr.mjs';

// Seven decoders end to end on a desktop, against the fake
// stick's `decoders` antenna (e2e/support/fakeRtlsdr.mjs): APRS on
// 144.800 MHz (a position whose comment begins with "=", a Mic-E, a
// message), CTCSS 88.5 Hz on 145.500 MHz, DCS 023 on 145.525 MHz (all in
// the capture pairing leaves), AIS on 161.975 / 162.025 MHz, Morse on
// 14.060 MHz and RTTY on 14.083 MHz (reached by a retune). FT8 and SSTV are
// not on the antenna: they start, listen and show their empty views.

test.use({ rtlsdrScenario: 'decoders' });

const tuneSection = page => page.getByTestId('sdr-tune-section');

async function tuneVfo(page, id, mhz, mode) {
  const spin = page.getByRole('spinbutton', { name: `VFO ${id} frequency` });
  await spin.focus();
  await page.keyboard.type(`${mhz}M`);
  await page.keyboard.press('Enter');
  await expect(spin).toHaveAttribute('aria-valuenow', String(Math.round(Number(mhz) * 1e6)));
  if (mode) await tuneSection(page).getByRole('combobox', { name: 'Mode' }).selectOption(mode);
}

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
  await views.getByRole('button', { name }).click();
  await expect(views.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
};

const stamp = '\\d{8}T\\d{6}Z';

test.describe('RTL-SDR decoders (desktop): APRS, AIS, tones, CW, RTTY, FT8, SSTV', () => {
  test('APRS on 144.800 MHz: packets, the station table, the map twin, every export (CSV formula guard)', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(120_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfo(page, 'A', '144.8', 'nfm');
    const card = await startDecoder(page, 'aprs');
    await expect(card).toHaveAttribute('data-runs-in', 'main');
    await expect(card.getByText('VFO A · 144.800 MHz')).toBeVisible();

    // The three frames cycle every 2 s: all three within two cycles plus margin.
    await expect(card.getByText(/^SP0ATS-9>APRS,WIDE1-1:!5213\.78N\/02100\.73E>/)).toBeVisible({ timeout: 20_000 });
    await expect(card.getByText(/^SP0MIC-7>.*Mic-E$/)).toBeVisible({ timeout: 20_000 });
    await expect(card.getByText(/^SP0ATS-9>APRS::SP0MSG {3}:Hello from the fake\{1$/)).toBeVisible({ timeout: 20_000 });
    await expect(card).toHaveAttribute('data-status', 'decoding');
    expect(await axe.scan({ include: '[data-decoder-id="aprs"]' })).toEqual([]);

    await showView(card, 'Table');
    const table = card.getByRole('table', { name: 'APRS' });
    await expect(table.getByRole('row', { name: /SP0ATS-9/ })).toBeVisible();
    await expect(table.getByRole('row', { name: /SP0MIC-7/ })).toBeVisible();
    expect(await axe.scan({ include: '[data-decoder-id="aprs"]' })).toEqual([]);

    await showView(card, 'Map');
    // The twin is always there (1.1.1): both positions as rows.
    const twin = card.getByRole('table', { name: 'Positions on the map' });
    await expect(twin.getByRole('row', { name: /SP0ATS-9/ })).toBeVisible();
    await expect(twin.getByRole('row', { name: /SP0MIC-7/ })).toBeVisible();
    expect(await axe.scan({ include: '[data-decoder-id="aprs"]' })).toEqual([]);

    // CSV: the station table; the comment "=HYPERLINK(…)" leaves guarded.
    let file = await exportAs(page, card, 'CSV');
    expect(file.name).toMatch(new RegExp(`^ats-sdr-aprs-${stamp}\\.csv$`));
    expect(file.text.split('\r\n')[0]).toBe('call,last,km,path,comment');
    expect(file.text).toContain(`"'=HYPERLINK(""x"") test"`);
    for (const line of file.text.split('\r\n')) for (const cell of line.split(',')) expect(cell.startsWith('=')).toBe(false);
    file = await exportAs(page, card, 'KML');
    expect(file.name).toMatch(new RegExp(`^ats-sdr-aprs-${stamp}\\.kml$`));
    expect(file.text).toContain('<name>SP0ATS-9</name>');
    expect(file.text).toMatch(/21\.01\d*,52\.22\d*/);
    file = await exportAs(page, card, 'GPX');
    expect(file.name).toMatch(new RegExp(`^ats-sdr-aprs-${stamp}\\.gpx$`));
    expect(file.text).toMatch(/<trkpt lat="54\.35\d*" lon="18\.64\d*"><time>/);
    file = await exportAs(page, card, 'JSON');
    expect(file.name).toMatch(new RegExp(`^ats-sdr-aprs-${stamp}\\.json$`));
    const json = JSON.parse(file.text);
    expect(json).toMatchObject({ id: 'aprs', legalClass: 'L0' });
    expect(json.view.list.rows.some(r => r.text.includes('Hello from the fake'))).toBe(true);
    await expectFocusNotOnBody(page, 'the exports');
  });

  test('AIS after a retune to 162.0 MHz: both channels, the type 5 name, the SART row, the map twin, every export', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(120_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfo(page, 'A', '162', 'nfm');
    const card = await startDecoder(page, 'ais');
    await expect(card).toHaveAttribute('data-runs-in', 'worker');
    await expect(card.getByText('162.000 MHz', { exact: true })).toBeVisible();

    // The table first (its first view): channel A's vessel by its type 5 name, channel B's by MMSI.
    const table = card.getByRole('table', { name: 'AIS (ships)' });
    await expect(table.getByRole('row', { name: /211234560.*FAKE VESSEL.*DABC/ })).toBeVisible({ timeout: 20_000 });
    await expect(table.getByRole('row', { name: /261000123/ })).toBeVisible({ timeout: 20_000 });
    await expect(table.getByRole('row', { name: /211234560/ })).toContainText('A');
    await expect(table.getByRole('row', { name: /261000123/ })).toContainText('B');
    // The SART's row says what it is (its type column).
    await expect(table.getByRole('row', { name: /970123456/ })).toBeVisible({ timeout: 20_000 });
    expect(await axe.scan({ include: '[data-decoder-id="ais"]' })).toEqual([]);

    await showView(card, 'Messages');
    await expect(card.getByText('SART 970123456: SART TEST').first()).toBeVisible({ timeout: 20_000 });
    expect(await axe.scan({ include: '[data-decoder-id="ais"]' })).toEqual([]);

    await showView(card, 'Map');
    const twin = card.getByRole('table', { name: 'Positions on the map' });
    await expect(twin.getByRole('row', { name: /FAKE VESSEL/ })).toBeVisible();
    await expect(twin.getByRole('row', { name: /261000123/ })).toBeVisible();
    expect(await axe.scan({ include: '[data-decoder-id="ais"]' })).toEqual([]);

    let file = await exportAs(page, card, 'CSV');
    expect(file.name).toMatch(new RegExp(`^ats-sdr-ais-${stamp}\\.csv$`));
    expect(file.text.split('\r\n')[0]).toBe('mmsi,name,call,type,country,sog,cog,heading,km,last,channel');
    // CSV keeps the raw keys: the MID's ISO code and the ship-type key.
    expect(file.text).toMatch(/\r\n211234560,FAKE VESSEL,DABC,cargo,DE,12\.3,90,88,/);
    file = await exportAs(page, card, 'KML');
    expect(file.name).toMatch(new RegExp(`^ats-sdr-ais-${stamp}\\.kml$`));
    expect(file.text).toContain('<name>FAKE VESSEL</name>');
    file = await exportAs(page, card, 'GPX');
    expect(file.name).toMatch(new RegExp(`^ats-sdr-ais-${stamp}\\.gpx$`));
    expect(file.text).toMatch(/<trkpt lat="54\.4\d*" lon="18\.7\d*">/);
    file = await exportAs(page, card, 'JSON');
    expect(file.name).toMatch(new RegExp(`^ats-sdr-ais-${stamp}\\.json$`));
    const json = JSON.parse(file.text);
    expect(json).toMatchObject({ id: 'ais', legalClass: 'L0' });
    expect(JSON.stringify(json.view.table.rows)).toContain('!AIVDM');
  });

  // The run starts on purpose inside the beacon's keying (the fake's stream
  // clock): the ATS CwDecoder once learned that key-down as its
  // noise floor and never decoded; now any start phase decodes.
  test('CW after a retune to 14.060 MHz in CW: "CQ TEST" as text, CSV and JSON', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(120_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfo(page, 'A', '14.06', 'cw');
    const output = page.getByTestId('sdr-output-bar');
    await output.getByRole('tab', { name: /^Decoders/ }).click();
    await output.getByRole('button', { name: /^Add decoder/ }).click();
    const item = page.getByRole('button', { name: /^CW \(Morse\)/ });
    await expect(item).toBeVisible();
    // The page's first decoder start asks for the responsibility notice;
    // "I understand" starts the run.
    await item.click();
    const notice = page.getByRole('dialog', { name: 'Your responsibility' });
    await expect(notice).toBeVisible();
    // Keyed 0–8.64 s of each 12 s: start inside the first word, 0.1–1.5 s.
    await expect.poll(async () => {
      const phase = (await rtlsdr.snapshot()).streamMs % 12_000;
      return phase > 100 && phase < 1_500;
    }, { timeout: 30_000, intervals: [50] }).toBe(true);
    await notice.getByRole('button', { name: 'I understand' }).click();
    const card = output.locator('[data-decoder-id="cw"]');
    await expect(card.getByText(/CQ TEST/).first()).toBeVisible({ timeout: 30_000 });
    expect(await axe.scan({ include: '[data-decoder-id="cw"]' })).toEqual([]);
    let file = await exportAs(page, card, 'CSV');
    expect(file.name).toMatch(new RegExp(`^ats-sdr-cw-${stamp}\\.csv$`));
    expect(file.text.split('\r\n')[0]).toBe('time_utc,frequency_hz,text');
    expect(file.text).toContain(',14060000,');
    file = await exportAs(page, card, 'JSON');
    expect(file.name).toMatch(new RegExp(`^ats-sdr-cw-${stamp}\\.json$`));
    expect(JSON.parse(file.text)).toMatchObject({ id: 'cw', legalClass: 'L0' });
  });

  // RTTY: the fake's mark is the higher RF. Amateur RTTY is worked on
  // LSB, where that mark is the lower audio tone; the dial 1 kHz above the
  // carrier puts the pair on the decoder's 1000 Hz centre. The defaults
  // decode it (the adapter flips the ATS decoder only on USB).
  test('RTTY after a retune to 14.084 MHz LSB: the text, CSV and JSON', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(120_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfo(page, 'A', '14.084', 'lsb');
    const card = await startDecoder(page, 'rtty');
    await expect(card.getByText(/DE SP0ATS/).first()).toBeVisible({ timeout: 30_000 });
    expect(await axe.scan({ include: '[data-decoder-id="rtty"]' })).toEqual([]);
    let file = await exportAs(page, card, 'CSV');
    expect(file.name).toMatch(new RegExp(`^ats-sdr-rtty-${stamp}\\.csv$`));
    expect(file.text).toContain('SP0ATS');
    file = await exportAs(page, card, 'JSON');
    expect(JSON.parse(file.text)).toMatchObject({ id: 'rtty', legalClass: 'L0' });
  });

  test('FT8 and SSTV on a USB VFO: they start to listening, their views are empty and not pending; FT8 JSON', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(120_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfo(page, 'A', '14.074', 'usb');
    const ft8 = await startDecoder(page, 'ft8');
    await expect(ft8).toHaveAttribute('data-runs-in', 'worker');
    await expect(ft8).toHaveAttribute('data-status', 'listening', { timeout: 20_000 });
    const sstv = await startDecoder(page, 'sstv');
    await expect(sstv).toHaveAttribute('data-status', 'listening', { timeout: 20_000 });
    for (const card of [ft8, sstv]) {
      await expect(card.getByText(/later|pending|coming soon/i)).toHaveCount(0);
    }
    // SSTV: no picture yet, so no Save PNG (the PNG is the image view's own button).
    await expect(sstv.getByRole('button', { name: /PNG/ })).toHaveCount(0);
    await expect(sstv.getByRole('button', { name: /^Export/ })).toHaveCount(0);
    // FT8 offers ADIF, CSV and JSON (with nothing decoded there is nothing
    // to write: the file contents are sdrDecoderFt8's and the export unit
    // tests').
    await ft8.getByRole('button', { name: /^Export/ }).click();
    for (const f of ['ADIF', 'CSV', 'JSON']) await expect(page.getByRole('button', { name: new RegExp(`^${f}`) })).toBeVisible();
    await page.keyboard.press('Escape');
    expect(await axe.scan({ include: '[data-testid="sdr-output-bar"]' })).toEqual([]);
  });

  test('CTCSS and DCS badges on their VFOs; "Use as squelch tone" sets 88.5; four runs at most', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    const tune = tuneSection(page);
    await tuneVfo(page, 'A', '145.5', 'nfm');
    let card = await startDecoder(page, 'tones');
    const badge = tune.locator('[data-sdr-tone]');
    await expect(badge).toHaveAttribute('data-sdr-tone', 'ctcss', { timeout: 15_000 });
    await expect(badge).toContainText('CTCSS 88.5');
    expect(await axe.scan({ include: '[data-testid="sdr-tune-section"]' })).toEqual([]);
    const use = badge.getByRole('button', { name: 'Use as squelch tone' });
    await use.click();
    await expect(badge.getByRole('button', { name: 'Squelch tone set' })).toHaveAttribute('aria-disabled', 'true');
    await expectFocusNotOnBody(page, '"Use as squelch tone"');
    await card.getByRole('button', { name: 'Stop CTCSS and DCS tones' }).click();
    await expect(badge).toHaveCount(0);

    // VFO B on 145.525 MHz: DCS 023, normal polarity.
    await tune.getByRole('button', { name: 'Add VFO' }).click();
    await tune.getByRole('tab', { name: /^VFO B,/ }).click();
    await tuneVfo(page, 'B', '145.525', 'nfm');
    card = await startDecoder(page, 'tones');
    await expect(card.getByText('VFO B · 145.525 MHz')).toBeVisible();
    await expect(badge).toHaveAttribute('data-sdr-tone', 'dcs', { timeout: 15_000 });
    await expect(badge).toContainText('DCS 023N');
    await expect(badge.getByRole('button')).toHaveCount(0);

    // Four runs at most: tones, APRS, SSTV and the probe on VFO B; a fifth says why.
    await startDecoder(page, 'aprs');
    await startDecoder(page, 'sstv');
    await startDecoder(page, 'probe');
    const output = page.getByTestId('sdr-output-bar');
    await output.getByRole('button', { name: /^Add decoder/ }).click();
    const fifth = page.getByRole('button', { name: /^AIS \(ships\)/ });
    await expect(fifth).toHaveAttribute('aria-disabled', 'true');
    await expect(fifth).toContainText('Four decoders at most: stop one first');
    await fifth.click({ force: true });
    await expect(output.locator('[data-decoder-id]')).toHaveCount(4);
    await expectFocusNotOnBody(page, 'the refused fifth run');
  });
});
