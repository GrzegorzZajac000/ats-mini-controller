import { expect, test } from '../../support/test.mjs';
import { HOT_STUCK, expectFits, overloadSweep } from '../../support/sdr.mjs';

// The status strip on a tablet, project sdr-tablet
// (834 × 1194, touch: the 48 px buttons): the chip, the frequency and mode,
// Rate and the stream state in words, then the side panel's drawer button and
// Radio tools as an icon; no Gain, PPM, clock or Logbook button (Logbook is a
// Radio tools item there). It fits from 640 to 1279 px in every locale, with
// and without REC, also with a real stick's longer name and while samples
// drop (the widest state words); the drawer button drives the drawer.

// The connect card's way to the USB picker with no stick granted.
const PAIR = { en: 'Choose your receiver', pl: 'Wybierz odbiornik', de: 'Wähle deinen Empfänger', it: 'Scegli il ricevitore' };
const TOOLS = { en: 'Radio tools', pl: 'Narzędzia radia', de: 'Radio-Werkzeuge', it: 'Strumenti radio' };
const LOGBOOK = { en: 'Logbook', pl: 'Dziennik nasłuchu', de: 'Logbuch', it: 'Diario di ascolto' };
const DROPPING = { en: 'Dropping samples', pl: 'Gubienie próbek', de: 'Samples gehen verloren', it: 'Campioni persi' };
// 1023/1024 and 833/834: where the chip's words and (below 834) Rate go and come back.
const WIDTHS = [640, 833, 834, 1023, 1024, 1279];
// VFO A behind a shut squelch (100: a 0 dBFS threshold), so a capture is
// gated and REC shows its widest form ("· paused", shown from 1100 px).
const GATED = { 'ats-mini-sdr-settings': JSON.stringify({ sticks: { '3034:10296:00000001': { vfos: [{ freqHz: 145_500_000, mode: 'nfm', squelch: 100 }] } } }) };

async function pairIn(page, locale) {
  await page.goto(`/${locale}`);
  await page.getByTestId('sdr-connect').getByRole('button', { name: PAIR[locale] }).click();
  await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('sdr-status-bar').getByRole('button', { name: /: USB · / })).toBeVisible();
}

/** The page scrolls sideways, by the root's own boxes (innerWidth can grow with an overflow). */
const sideways = page => page.evaluate(() => {
  const root = document.documentElement;
  return root.scrollWidth > root.clientWidth ? `scrollWidth ${root.scrollWidth} > clientWidth ${root.clientWidth}` : null;
});

/**
 * The pressable runs through the centre of `locator`, in px: how far a press
 * can be from the centre, across and up and down, and still land on it (a
 * transparent hit box counts; it need not be centred on what is drawn).
 */
const pressRun = locator => locator.evaluate(el => {
  const box = el.getBoundingClientRect();
  const cx = box.left + box.width / 2;
  const cy = box.top + box.height / 2;
  const hits = (x, y) => {
    const hit = document.elementFromPoint(x, y);
    return !!hit && (hit === el || el.contains(hit));
  };
  const run = (dx, dy) => {
    let n = 0;
    for (let d = 1; d < 80 && hits(cx + dx * d, cy + dy * d); d += 1) n = d;
    return n;
  };
  return { centre: hits(cx, cy), width: run(-1, 0) + run(1, 0) + 1, height: run(0, -1) + run(0, 1) + 1 };
});

async function record(page) {
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('r');
  await expect(page.getByTestId('sdr-rec')).toBeVisible();
}

/** The strip at every tablet width: it fits (no overflow, overlap, clipping or squeeze) and holds the tablet set. */
async function sweep(page, locale, label, { recording = false, dropping = false } = {}) {
  const strip = page.getByTestId('sdr-status-bar');
  for (const width of WIDTHS) {
    await expectFits(page, width, 'strip', `tablet strip (${label})`);
    await expectFits(page, width, 'page', `tablet page (${label})`);
    await expect.poll(() => sideways(page), { message: `tablet page (${label}) at ${width} px`, timeout: 5_000 }).toBeNull();
    await expect(strip.getByTestId('sdr-side-toggle'), `the drawer button at ${width} px (${label})`).toBeVisible();
    await expect(strip.getByRole('button', { name: TOOLS[locale] }), `Radio tools at ${width} px (${label})`).toBeVisible();
    await expect(strip.getByRole('button', { name: LOGBOOK[locale], exact: true }), `no Logbook button at ${width} px`).toHaveCount(0);
    await expect(strip.locator('time:not([data-testid="sdr-rec"] time)'), `no clock at ${width} px`).toHaveCount(0);
    if (recording) await expect(page.getByTestId('sdr-rec'), `REC at ${width} px (${label})`).toBeVisible();
    // The master volume's range is there at every width.
    await expect(strip.getByRole('slider'), `the volume at ${width} px (${label})`).toBeVisible();
    // Rate gives way to REC and the drop warning below 1024 (834 before the
    // strip volume).
    // "Lower to …" beside a drop takes Rate's place at every width (the
    // button names the rate it offers).
    if (await strip.locator('[data-lower-rate]').isVisible()) await expect(strip.locator('[data-rate]'), `no Rate beside "Lower to" at ${width} px (${label})`).toBeHidden();
    else if (!(recording || dropping) || width >= 1024) await expect(strip.locator('[data-rate]'), `Rate at ${width} px (${label})`).toBeVisible();
    else await expect(strip.locator('[data-rate]'), `no Rate at ${width} px (${label})`).toBeHidden();
  }
}

test.describe('RTL-SDR on a tablet: the status strip', () => {
  for (const locale of ['en', 'pl', 'de', 'it']) {
    test(`${locale}: fits at 640, 834, 1024 and 1279 px with the tablet set, with and without REC`, async ({ page, rtlsdr, storage }) => {
      void rtlsdr;
      test.setTimeout(90_000);
      await storage.seed(GATED);
      await pairIn(page, locale);
      await sweep(page, locale, locale);
      await record(page);
      await sweep(page, locale, `${locale}, recording`, { recording: true });
    });
  }

  test('the drawer button opens the drawer; Escape closes it and puts focus back on the button; a second press closes it too', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await pairIn(page, 'en');
    const toggle = page.getByTestId('sdr-side-toggle');
    const panel = page.getByTestId('sdr-side-panel');
    await expect(toggle).toHaveAccessibleName('Bookmarks, stations and scanner');
    await expect(toggle).toHaveAttribute('aria-controls', 'sdr-side-panel');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(panel).toBeHidden();
    await toggle.click();
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute('data-presentation', 'drawer');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toBeFocused();
    // The button is the drawer's own: pressing it again closes it.
    await toggle.click();
    await expect(panel).toBeVisible();
    await toggle.click();
    await expect(panel).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  test('axe finds nothing on the strip, with and without REC, at 640 and 834 px', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await pairIn(page, 'pl');
    for (const recording of [false, true]) {
      if (recording) await record(page);
      for (const width of [640, 834]) {
        await page.setViewportSize({ width, height: 1194 });
        expect(await axe.scan({ include: '[data-testid="sdr-status-bar"]' }), `axe at ${width} px${recording ? ', recording' : ''}`).toEqual([]);
      }
    }
  });

  test('the chip takes 48 px presses on touch, its words drawn or not', async ({ page, rtlsdr }) => {
    void rtlsdr;
    await pairIn(page, 'en');
    const trigger = page.getByTestId('sdr-status-bar').getByRole('button', { name: 'Receiver connection: USB · Blog V4' });
    // 834: the chip with its words; 640: the chip as its dot (32 px drawn).
    for (const width of [834, 640]) {
      await page.setViewportSize({ width, height: 1194 });
      await expect.poll(async () => {
        const run = await pressRun(trigger);
        return run.centre && run.width >= 48 && run.height >= 48 ? 'ok' : JSON.stringify(run);
      }, { message: `the chip's press area at ${width} px` }).toBe('ok');
    }
  });

  test('without a stick the chip keeps its words at every tablet width ("Not connected")', async ({ page, rtlsdr }) => {
    void rtlsdr;
    await page.goto('/pl');
    await expect(page.getByTestId('sdr-connect')).toBeVisible({ timeout: 15_000 });
    const label = page.getByTestId('sdr-status-bar').getByText('Nie połączono', { exact: true });
    for (const width of [640, 833, 1023]) {
      await page.setViewportSize({ width, height: 1194 });
      await expect.poll(() => label.evaluate(el => el.getBoundingClientRect().width), { message: `"Nie połączono" drawn at ${width} px` }).toBeGreaterThan(40);
    }
  });

  test('Logbook is a Radio tools item; the dialog it opens gives focus back to Radio tools', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await pairIn(page, 'en');
    const tools = page.getByTestId('sdr-status-bar').getByRole('button', { name: 'Radio tools' });
    await tools.click();
    await page.getByRole('button', { name: /^Logbook/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Logbook' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(tools).toBeFocused();
  });
});

test.describe('RTL-SDR on a tablet: the strip with a real R820T stick\'s longer name', () => {
  test.use({ rtlsdrScenario: 'r820t' });

  test('pl: the chip shows "USB" (the long name only in the chip\'s name), and the strip fits with and without REC', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(90_000);
    await pairIn(page, 'pl');
    await expect(page.getByTestId('sdr-status-bar').getByRole('button', { name: 'Połączenie odbiornika: USB · RTL2838UHIDIR' })).toBeVisible();
    await sweep(page, 'pl', 'pl, RTL2838UHIDIR');
    await record(page);
    await sweep(page, 'pl', 'pl, RTL2838UHIDIR, recording', { recording: true });
  });
});

test.describe('RTL-SDR on a tablet: the strip while samples drop', () => {
  test.use({ rtlsdrScenario: 'slowUsb' });

  for (const locale of ['de', 'en']) {
    test(`${locale}: the state words show and the strip fits, with and without REC`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      test.setTimeout(90_000);
      await pairIn(page, locale);
      const word = page.getByTestId('sdr-status-bar').getByText(DROPPING[locale]);
      await expect(word).toBeVisible({ timeout: 15_000 });
      await sweep(page, locale, `${locale}, dropping`, { dropping: true });
      await record(page);
      await sweep(page, locale, `${locale}, dropping, recording`, { recording: true, dropping: true });
      await expect(word).toBeVisible();
    });
  }

  // The short strip (a phone held sideways, 844 × 390): the German state
  // word while dropping was squeezed 2 px (160 < 162).
  for (const locale of ['de', 'pl']) {
    test(`${locale}: 844 × 390, the state word while dropping fits, with and without REC`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      test.setTimeout(90_000);
      await page.setViewportSize({ width: 844, height: 390 });
      await pairIn(page, locale);
      const word = page.getByTestId('sdr-status-bar').getByText(DROPPING[locale]);
      await expect(word).toBeVisible({ timeout: 15_000 });
      await expectFits(page, 844, 'strip', `short strip (${locale}, dropping)`);
      await record(page);
      await expectFits(page, 844, 'strip', `short strip (${locale}, dropping, recording)`);
      await expect(word).toBeVisible();
    });
  }
});

// The ADC overload badge: with REC and while samples
// drop, in English, Polish and German, the strip and the page fit, the badge
// sits inside the window and its panel, opened, does too.
test.describe('RTL-SDR on a tablet: the overload badge fits', () => {
  test.describe('overloaded', () => {
    test.use({ rtlsdrScenario: 'hot', rtlsdrConfig: HOT_STUCK });
    test('640 to 1279 px, en, pl and de with and without REC', async ({ page, rtlsdr }) => {
      test.setTimeout(240_000);
      const findings = await overloadSweep(page, rtlsdr, {
        widths: [640, 700, 760, 834, 1024, 1279],
        steps: [{ locale: 'en' }, { locale: 'en', rec: true }, { locale: 'pl', rec: true }, { locale: 'de', rec: true }],
      });
      expect(findings).toEqual([]);
    });
  });
  test.describe('overloaded while samples drop', () => {
    test.use({ rtlsdrScenario: 'hot', rtlsdrConfig: { ...HOT_STUCK, throughput: 0.5 } });
    test('640 to 1279 px, pl and de, then with REC', async ({ page, rtlsdr }) => {
      test.setTimeout(240_000);
      const findings = await overloadSweep(page, rtlsdr, {
        widths: [640, 700, 760, 834, 1024, 1279],
        steps: [{ locale: 'pl' }, { locale: 'pl', rec: true }, { locale: 'de', rec: true }],
        dropping: true,
      });
      expect(findings).toEqual([]);
    });
  });
});
