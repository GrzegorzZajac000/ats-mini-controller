import { readFileSync } from 'node:fs';
import { expect, test } from '../../support/test.mjs';
import { expectFits, layoutProblems } from '../../support/sdr.mjs';

// The status strip on a phone, project sdr-mobile
// (Pixel 7, 390 wide): the frequency and mode, Rate and a stream dot. The dot
// is decoration; the state word is read, not shown, while the stream is fine
// and shown when it is not (WCAG 1.4.1). No chip, Radio tools, Logbook or
// clock: the header's chip and the More sheet carry those. REC keeps its
// place. It fits at 320 and 390 px in every locale, with and without REC, and
// while samples drop. Also the connect card a phone sees first: the OTG lead
// and the iOS note.

// The connect card's way to the USB picker with no stick granted.
const PAIR = { en: 'Choose your receiver', pl: 'Wybierz odbiornik', de: 'Wähle deinen Empfänger', it: 'Scegli il ricevitore' };
const OK = { en: 'Stream OK', pl: 'Strumień OK', de: 'Stream OK', it: 'Stream OK' };
const DROPPING = { en: 'Dropping samples', pl: 'Gubienie próbek', de: 'Samples gehen verloren', it: 'Campioni persi' };
const WIDTHS = [320, 360, 390];
const GATED = { 'ats-mini-sdr-settings': JSON.stringify({ sticks: { '3034:10296:00000001': { vfos: [{ freqHz: 145_500_000, mode: 'nfm', squelch: 100 }] } } }) };

async function pairIn(page, locale) {
  await page.goto(`/${locale}`);
  await page.getByTestId('sdr-connect').getByRole('button', { name: PAIR[locale] }).click();
  await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
  // The phone strip has no chip: the frequency says the stick streams.
  await expect(page.getByTestId('sdr-status-bar')).toContainText('145.500.000');
}

async function record(page) {
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('r');
  await expect(page.getByTestId('sdr-rec')).toBeVisible();
}

/**
 * The page scrolls sideways, said by the root's own boxes: under mobile
 * emulation Chrome zooms an overflowing page out and innerWidth grows with
 * the overflow, so only scrollWidth against clientWidth tells.
 */
const sideways = page => page.evaluate(() => {
  const root = document.documentElement;
  return root.scrollWidth > root.clientWidth ? `scrollWidth ${root.scrollWidth} > clientWidth ${root.clientWidth}` : null;
});
async function expectNoSideways(page, label) {
  await expectFits(page, page.viewportSize().width, 'page', label);
  await expect.poll(() => sideways(page), { message: label, timeout: 5_000 }).toBeNull();
}

/** Drawn on screen, not just in the accessibility tree: a visually hidden word is a 1 px box. */
const drawnWidth = locator => locator.evaluate(el => el.getBoundingClientRect().width);

async function sweep(page, label, { recording = false } = {}) {
  const strip = page.getByTestId('sdr-status-bar');
  for (const width of WIDTHS) {
    await expectFits(page, width, 'strip', `phone strip (${label})`);
    await expectNoSideways(page, `phone page (${label}) at ${width} px`);
    await expect(strip.getByRole('button'), `no buttons in the phone strip at ${width} px`).toHaveCount(0);
    await expect(strip.locator('[data-stream-dot]'), `the stream dot at ${width} px`).toBeVisible();
    if (recording) await expect(page.getByTestId('sdr-rec'), `REC at ${width} px (${label})`).toBeVisible();
  }
}

test.describe('RTL-SDR on a phone: the status strip', () => {
  for (const locale of ['en', 'pl', 'de', 'it']) {
    test(`${locale}: frequency, mode, Rate and the dot; fits at 320 and 390 px with and without REC`, async ({ page, rtlsdr, storage }) => {
      void rtlsdr;
      test.setTimeout(90_000);
      await storage.seed(GATED);
      await pairIn(page, locale);
      const strip = page.getByTestId('sdr-status-bar');
      await expect(strip.getByText('NFM', { exact: true })).toBeVisible();
      await expect(strip.locator('[data-rate]')).toBeVisible();
      // Fine: the word is there for a screen reader only.
      const word = strip.getByText(OK[locale], { exact: true });
      await expect(word).toHaveCount(1);
      expect(await drawnWidth(word)).toBeLessThanOrEqual(1);
      await sweep(page, locale);
      await record(page);
      await sweep(page, `${locale}, recording`, { recording: true });
    });
  }

  test('axe finds nothing on the fine strip', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    await pairIn(page, 'en');
    expect(await axe.scan({ include: '[data-testid="sdr-status-bar"]' })).toEqual([]);
  });
});

test.describe('RTL-SDR on a phone: the strip while samples drop', () => {
  test.use({ rtlsdrScenario: 'slowUsb' });

  for (const locale of ['de', 'en', 'pl', 'it']) {
    test(`${locale}: the state words appear beside the dot, and the strip fits with and without REC`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      test.setTimeout(90_000);
      await pairIn(page, locale);
      const strip = page.getByTestId('sdr-status-bar');
      const word = strip.getByText(DROPPING[locale], { exact: true });
      await expect(word).toBeVisible({ timeout: 15_000 });
      expect(await drawnWidth(word)).toBeGreaterThan(20);
      await expect(strip).not.toContainText(OK[locale]);
      await sweep(page, `${locale}, dropping`);
      await record(page);
      await sweep(page, `${locale}, dropping, recording`, { recording: true });
      // REC and the warning both stay, at 320 too (the frequency is the Radio view's then).
      expect(await drawnWidth(word)).toBeGreaterThan(20);
    });
  }

  test('axe finds nothing on the strip, fine or dropping, with and without REC', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await pairIn(page, 'de');
    await expect(page.getByTestId('sdr-status-bar').getByText(DROPPING.de, { exact: true })).toBeVisible({ timeout: 15_000 });
    expect(await axe.scan({ include: '[data-testid="sdr-status-bar"]' }), 'axe, dropping').toEqual([]);
    await record(page);
    await page.setViewportSize({ width: 320, height: 844 });
    expect(await axe.scan({ include: '[data-testid="sdr-status-bar"]' }), 'axe at 320 px, dropping and recording').toEqual([]);
  });
});

const connectCopy = locale => JSON.parse(readFileSync(`src/i18n/messages/${locale}/SdrConnect.json`, 'utf8'));

test.describe('RTL-SDR on a phone: the connect card', () => {
  for (const locale of ['en', 'pl', 'de', 'it']) {
    test(`${locale}: the OTG lead, the help as tabs with the iOS note under them, and no sideways scroll at 320 and 390 px`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      const copy = connectCopy(locale);
      await page.goto(`/${locale}`);
      const card = page.getByTestId('sdr-connect');
      await expect(card.getByText(copy.leadPhone, { exact: true })).toBeVisible({ timeout: 15_000 });
      await expect(card.getByText(copy.lead, { exact: true })).toHaveCount(0);
      const help = page.locator('#sdr-driver-help');
      const tabs = help.getByRole('tablist', { name: copy.helpTitle });
      await expect(tabs).toBeVisible();
      await expect(help.getByText(copy.iosNote, { exact: true })).toBeVisible();
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        // German "E4000 · FC0012/13 · FC2580 (weniger Optionen)" was 290 px of nowrap in a 254 px list.
        await expectNoSideways(page, `the connect card (${locale}) at ${width} px`);
      }
      // At 320 the five tabs are wider than one line: they wrap onto a second
      // line (nothing scrolls sideways, the tab row included).
      await page.setViewportSize({ width: 320, height: 844 });
      expect(await tabs.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    });
  }
});

/**
 * Every frame from a 390 → 320 px resize, recorded in the page: the strip's
 * boxes past the asked width (`page.viewportSize().width`, not innerWidth,
 * which under mobile emulation grows with an overflow), and the page wider
 * than its viewport (`scrollWidth > clientWidth`, or Chrome zoomed out:
 * innerWidth past the asked width). A poll would wait out the first frames,
 * and those are the ones that went wrong: one frame wider than 320 makes
 * Chrome zoom the page out, and it stays zoomed (innerWidth 323) for ~2 s.
 */
async function framesThroughResize(page, width = 320) {
  await page.evaluate(limit => {
    const log = { strip: [], page: [] };
    window.__s2frames = log;
    const name = el => `${el.tagName.toLowerCase()}.${String(el.className).replace(/.*_/, '').split(' ')[0]}`;
    const t0 = performance.now();
    const tick = () => {
      const t = Math.round(performance.now() - t0);
      if (t > 1500) return;
      if (window.innerWidth <= limit + 40) {
        const root = document.documentElement;
        if (root.scrollWidth > root.clientWidth || window.innerWidth > limit) log.page.push(`${t} ms: scrollWidth ${root.scrollWidth}, clientWidth ${root.clientWidth}, innerWidth ${window.innerWidth}`);
        for (const el of document.querySelectorAll('[data-testid="sdr-status-bar"] *')) {
          const box = el.getBoundingClientRect();
          if (box.width > 1 && box.right > limit + 0.5) log.strip.push(`${t} ms: ${name(el)} ends at ${box.right.toFixed(1)}`);
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, width);
  await page.setViewportSize({ width, height: 844 });
  await page.waitForTimeout(1600);
  return page.evaluate(() => window.__s2frames);
}

const STATES = {
  streaming: { scenario: 'blogV4' },
  recording: { scenario: 'blogV4', record: true },
  dropping: { scenario: 'slowUsb', word: DROPPING },
  lost: { scenario: 'lost', word: { en: 'No stream', pl: 'Brak strumienia', de: 'Kein Stream', it: 'Nessuno stream' } },
};

for (const [state, { scenario, record: rec, word }] of Object.entries(STATES)) {
  test.describe(`RTL-SDR on a phone: the strip through a resize to 320 px, ${state}`, () => {
    test.use({ rtlsdrScenario: scenario });

    for (const locale of ['en', 'pl', 'de', 'it']) {
      test(`${locale}: no frame of the strip, nor of the page, wider than 320 px`, async ({ page, rtlsdr }) => {
        void rtlsdr;
        test.setTimeout(60_000);
        await pairIn(page, locale);
        if (rec) await record(page);
        if (word) await expect(page.getByTestId('sdr-status-bar').getByText(word[locale], { exact: true })).toBeVisible({ timeout: 15_000 });
        const frames = await framesThroughResize(page);
        // The strip never draws past the asked width, in any frame.
        expect(frames.strip, 'strip boxes past 320 px').toEqual([]);
        expect((await layoutProblems(page)).strip).toEqual([]);
        // Nor the page: the spectrum's frequency axis clips its labels to the
        // canvas width (SpectrumScreen's `.freqTrack`), so the first frame at
        // 320, whose labels still stand where 390 px put them, no longer
        // reaches 322.9 px and makes Chrome zoom the page out.
        expect(frames.page, 'the page wider than 320 px').toEqual([]);
      });
    }
  });
}
