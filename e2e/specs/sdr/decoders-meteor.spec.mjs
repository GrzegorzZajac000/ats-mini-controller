// App code (not a port).
import { readFileSync } from 'node:fs';
import { expect, test } from '../../support/test.mjs';
import { decoderNames, expectFocusNotOnBody, pair, startDecoder, tuneVfoTo } from '../../support/sdr.mjs';
import { PASSES, TLES } from '../../../tests/unit/helpers/sgp4Fixtures.js';

// Meteor-M LRPT end to end on a desktop, against the fake stick's
// `decodersMeteor` antenna: the lrptLoop (QPSK 72k, APIDs 64–66, one packet
// count shared by all APIDs) on 137.900 MHz, played only at 1.8
// and 2.4 MS/s. The pass table comes from the fixture TLE of a Meteor-like
// orbit (catalogue 99101, sgp4Fixtures.js, numbers from satellite.js 7.1.0)
// and the locator KO02md, under a Playwright clock installed at the TLE's
// epoch + 1 min: the 24 h from then hold six passes reaching 10°, the next
// at 15:34 UTC. CelesTrak is mocked (page.route): the app may ask it only
// on a press, once, with the catalogue number and nothing else.

test.use({ rtlsdrScenario: 'decodersMeteor' });

const METEOR_HZ = 137_900_000;
const SAT = TLES.meteorLike;
const START_MS = SAT.epochMs + 60_000;
const TLE_TEXT = `${SAT.name}\n${SAT.line1}\n${SAT.line2}`;
const PASS_ROWS = PASSES.meteorLike.rows.filter(r => r.aboveMinEl10 && r.aosMs < START_MS + 86_400_000);
const CELESTRAK = 'https://celestrak.org/NORAD/elements/gp.php';
const utc = ms => new Date(ms).toISOString().slice(11, 16);

async function download(page, trigger) {
  const [file] = await Promise.all([page.waitForEvent('download'), trigger()]);
  return { name: file.suggestedFilename(), bytes: readFileSync(await file.path()) };
}

const showView = async (card, name) => {
  const views = card.getByRole('group', { name: 'View' });
  await views.getByRole('button', { name, exact: true }).click();
  await expect(views.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true');
};

/** Count every request to CelesTrak, answering each with `answer(request)` ({ status, body }). */
async function mockCelestrak(context, answer) {
  const seen = [];
  await context.route(`${CELESTRAK}*`, async route => {
    const request = route.request();
    seen.push({ url: request.url(), method: request.method(), headers: await request.allHeaders() });
    const { status, body } = answer(request);
    await route.fulfill({ status, body, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/plain; charset=utf-8' } });
  });
  return seen;
}

/** Pair at 1.8 MS/s with VFO A on 137.900 MHz (the follow-recentre keeps the carrier inside, off DC). */
async function onMeteor(page, rtlsdr, rate = 1_800_000) {
  await pair(page, { rtlsdr, rate });
  await tuneVfoTo(page, 'A', '137.9');
  await expect.poll(async () => {
    const { centreHz, sampleRate } = await rtlsdr.snapshot();
    return Math.abs(centreHz - METEOR_HZ) < sampleRate / 2 - 100_000;
  }, { timeout: 10_000 }).toBe(true);
}

/** The "N of M lines" a picture says it holds. */
async function linesShown(card) {
  const text = await card.getByText(/\d+ of \d+ lines/).first().textContent();
  return Number(text.match(/(\d+) of/)[1]);
}

test.describe('RTL-SDR decoders (desktop): Meteor-M LRPT', () => {
  test('a run locks, the planes grow, the composites switch, the PNG is the shown composite', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    await page.clock.install({ time: START_MS });
    await page.goto('/en');
    await onMeteor(page, rtlsdr);

    const card = await startDecoder(page, 'meteor');
    await expect(card).toHaveAttribute('data-runs-in', 'worker');
    // The state line: decoding, the mode `auto` locked on, the frames.
    await expect(card.getByText(/^Decoding pictures · QPSK 72k · Offset .* kHz · \d+ frames good, \d+ bad$/)).toBeVisible({ timeout: 30_000 });
    await expect(card.getByRole('img').first()).toBeVisible();
    const first = await linesShown(card);
    expect(first).toBeGreaterThan(0);
    await expect.poll(() => linesShown(card), { timeout: 15_000, message: 'the planes grow' }).toBeGreaterThan(first);

    // The composites: each channel in grey, and from three channels RGB and the swap.
    const pictures = card.getByRole('group', { name: 'Picture' });
    for (const label of ['Channel 64', 'Channel 65', 'Channel 66', 'Colour (RGB)', 'Colour, swapped (BGR)']) {
      await expect(pictures.getByRole('button', { name: label, exact: true })).toBeVisible();
    }
    const rgb = pictures.getByRole('button', { name: 'Colour (RGB)', exact: true });
    await rgb.click();
    await expect(rgb).toHaveAttribute('aria-pressed', 'true');
    await expect(card.getByRole('img', { name: new RegExp(`^${decoderNames().meteor.replace(/[()]/g, '\\$&')} · Colour \\(RGB\\)`) })).toBeVisible();
    await expectFocusNotOnBody(page, 'choosing a composite');
    expect(await axe.scan({ include: '[data-decoder-id="meteor"]' })).toEqual([]);

    // Save PNG: the shown composite, named after it.
    const png = await download(page, () => card.getByRole('button', { name: 'Save PNG' }).click());
    expect(png.name).toMatch(/^ats-sdr-meteor-rgb-\d{8}T\d{6}Z\.png$/);
    expect([...png.bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const swap = pictures.getByRole('button', { name: 'Colour, swapped (BGR)', exact: true });
    await swap.click();
    const png2 = await download(page, () => card.getByRole('button', { name: 'Save PNG' }).click());
    expect(png2.name).toMatch(/^ats-sdr-meteor-rgbSwap-\d{8}T\d{6}Z\.png$/);
  });

  test('the pass table from a pasted TLE and a set locator, its CSV, no request before a press', async ({ page, context, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    const asked = await mockCelestrak(context, () => ({ status: 200, body: `${TLE_TEXT}\n` }));
    await page.clock.install({ time: START_MS });
    await page.goto('/en');
    await onMeteor(page, rtlsdr);
    const card = await startDecoder(page, 'meteor');
    await showView(card, 'Passes');

    // No locator yet: the table says where to set it; no TLE: says to paste.
    await expect(card.getByText('Set your locator to see when satellites pass over you.', { exact: false }).first()).toBeVisible();
    await card.getByRole('textbox', { name: 'Locator' }).fill('KO02md');
    await card.getByRole('button', { name: 'Set locator' }).click();
    await expect(card.getByText('Receiver locator: KO02md')).toBeVisible();
    await expect(card.getByText('Paste orbital elements (TLEs) to see passes.')).toBeVisible();

    const area = card.getByRole('textbox', { name: 'Orbital elements (TLE)' });
    await area.fill(TLE_TEXT);
    await card.getByRole('button', { name: 'Save elements' }).click();
    await expect(card.getByRole('status').filter({ hasText: '1 satellite saved.' })).toBeVisible();

    const table = card.getByRole('table', { name: decoderNames().meteor });
    const rows = table.getByRole('row');
    await expect(rows).toHaveCount(PASS_ROWS.length + 1, { timeout: 20_000 });
    await expect(rows.nth(1)).toContainText(SAT.name);
    await expect(rows.nth(1)).toContainText(utc(PASS_ROWS[0].aosMs));
    await expect(rows.nth(1)).toContainText('Next');
    await expect(rows.nth(1)).toContainText(`${(Math.round(PASS_ROWS[0].maxElDeg * 10) / 10).toFixed(1)}°`);
    await expect(rows.nth(2)).toContainText('Later');
    expect(await axe.scan({ include: '[data-decoder-id="meteor"]' })).toEqual([]);

    // CSV: the pass rows only.
    const csv = await download(page, async () => {
      await card.getByRole('button', { name: /^Export/ }).click();
      await page.getByRole('button', { name: /^CSV/ }).click();
    });
    expect(csv.name).toMatch(/^ats-sdr-meteor-\d{8}T\d{6}Z\.csv$/);
    const text = csv.bytes.toString('utf8');
    expect(text.trim().split('\n')).toHaveLength(PASS_ROWS.length + 1);
    expect(text).toContain(SAT.name);
    expect(text).not.toMatch(/KO02|planes|lrpt|apid/i);

    // Nothing asked CelesTrak: not the start, the run, the view, the paste or the save.
    expect(asked).toEqual([]);
  });

  test('Fetch asks CelesTrak once on a press, with the catalogue number only, and then waits out 2 h', async ({ page, context, rtlsdr }) => {
    test.setTimeout(150_000);
    const asked = await mockCelestrak(context, () => ({ status: 200, body: `${TLE_TEXT}\n` }));
    await page.clock.install({ time: START_MS });
    await page.goto('/en');
    await onMeteor(page, rtlsdr);
    const card = await startDecoder(page, 'meteor');
    await showView(card, 'Passes');
    await card.getByRole('textbox', { name: 'Orbital elements (TLE)' }).fill(TLE_TEXT);
    await card.getByRole('button', { name: 'Save elements' }).click();
    expect(asked).toEqual([]);

    const fetchButton = card.getByRole('button', { name: 'Fetch from CelesTrak' });
    await expect(fetchButton).toHaveAccessibleDescription(/your locator is not sent/);
    await fetchButton.click();
    await expect(card.getByRole('status').filter({ hasText: '1 satellite fetched.' })).toBeVisible({ timeout: 10_000 });
    expect(asked).toHaveLength(1);
    const [req] = asked;
    expect(req.method).toBe('GET');
    expect(req.url).toBe(`${CELESTRAK}?CATNR=${SAT.noradId}&FORMAT=TLE`);
    // No locator, no referrer, no credentials, nothing about the page.
    expect(req.url).not.toMatch(/KO02|grid|locator|127\.0\.0\.1/i);
    expect(req.headers.referer).toBeUndefined();
    expect(req.headers.cookie).toBeUndefined();
    expect(req.headers.authorization).toBeUndefined();

    // The interval: aria-disabled with the time, a press asks nothing and says why.
    await expect(fetchButton).toHaveAttribute('aria-disabled', 'true');
    await expect(fetchButton).toHaveAccessibleDescription(/fetch again after \d\d:\d\d UTC/);
    await fetchButton.click({ force: true });
    await expect(page.getByText(/^CelesTrak is asked at most once every 2 hours: fetch again after \d\d:\d\d UTC\.$/).first()).toBeVisible();
    await expectFocusNotOnBody(page, 'the refused fetch');
    expect(asked).toHaveLength(1);
  });

  test('a 503 from CelesTrak: one polite toast, never retried, the button waits', async ({ page, context, rtlsdr }) => {
    test.setTimeout(150_000);
    const asked = await mockCelestrak(context, () => ({ status: 503, body: 'busy' }));
    await page.clock.install({ time: START_MS });
    await page.goto('/en');
    await onMeteor(page, rtlsdr);
    const card = await startDecoder(page, 'meteor');
    await showView(card, 'Passes');
    const fetchButton = card.getByRole('button', { name: 'Fetch from CelesTrak' });
    await fetchButton.click();
    await expect(page.getByText('CelesTrak answered 503. It is not asked again for 2 hours.').first()).toBeVisible({ timeout: 10_000 });
    expect(asked).toHaveLength(1);
    // The default set: METEOR-M2 3 (57166) when no TLE is stored.
    expect(asked[0].url).toBe(`${CELESTRAK}?CATNR=57166&FORMAT=TLE`);
    await expect(fetchButton).toHaveAttribute('aria-disabled', 'true');
    await fetchButton.click({ force: true });
    // Give a retry the time it would need; there is none.
    await page.waitForTimeout(1_500);
    expect(asked).toHaveLength(1);
    // Nothing else: the paste form keeps no error (the toast is the message).
    await expect(card.getByRole('textbox', { name: 'Orbital elements (TLE)' })).not.toHaveAttribute('aria-invalid', 'true');
  });
});
