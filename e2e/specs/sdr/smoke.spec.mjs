import { expect, test } from '../../support/test.mjs';
import { HOT_STUCK, expectFits, layoutProblems, openRailSection, openSignals, expectSignal, overloadSweep, pair, switchLocale, typeFrequency } from '../../support/sdr.mjs';

// Where pairing leaves the capture: VFO A (145.5 MHz) a quarter of 2.4 MS/s
// off DC (connect follows the VFO too).
const PAIRED_CENTRE_HZ = 144_900_000;

// The RTL-SDR mode end to end against a fake stick (e2e/support/fakeRtlsdr.mjs,
// held to the real engine by tests/contract/fakeRtlsdr.test.js). The fake
// starts as an RTL-SDR Blog V4 with carriers at 145.2 / 145.8 MHz and
// 99.6 / 100.3 MHz; the app's default VFO A sits at 145.5 MHz.

test.describe('RTL-SDR mode with a Blog V4', () => {
  test('pair, stream, a carrier in "Signals in view", tune with the spinbutton, back to ATS', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    const card = page.getByTestId('sdr-connect');
    await expect(card.getByRole('heading', { name: 'Connect an RTL-SDR' })).toBeVisible({ timeout: 15_000 });

    await pair(page);
    expect((await rtlsdr.counters()).pickerCalls).toBe(1);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    expect(await rtlsdr.snapshot()).toMatchObject({ streaming: true, sampleRate: 2_400_000, tuner: { chip: 'r828d', input: 'cable1' } });

    // The spectrum is drawn on canvases nobody reads out: the VFO field and
    // "Signals in view" are their text alternatives.
    const canvases = page.getByTestId('sdr-spectrum-section').locator('canvas');
    await expect(canvases.first()).toBeVisible();
    expect(await canvases.evaluateAll(list => list.map(c => c.getAttribute('aria-hidden')))).toEqual(['true', 'true']);

    await openSignals(page);
    await expectSignal(page, 145_800_000);
    await expectSignal(page, 145_200_000);

    // Far outside the capture: the stick recentres around the new VFO.
    const spin = await typeFrequency(page, '100M');
    await expect(spin).toHaveAttribute('aria-valuenow', '100000000');
    // The capture follows a quarter of the rate (600 kHz) off the VFO, toward where it came from.
    await rtlsdr.expectCentre(100_600_000);
    await expectSignal(page, 100_300_000);

    await typeFrequency(page, '145.5M');
    await expect(spin).toHaveAttribute('aria-valuenow', '145500000');
    await rtlsdr.expectCentre(144_900_000);
    await expect(page.getByTestId('sdr-status-bar')).toContainText('145.500.000');

    // Back to the ATS Mini: the stick is released, the ATS page returns.
    await page.getByRole('button', { name: /^Device: RTL-SDR/ }).click();
    await page.getByRole('radio', { name: 'ATS Mini' }).click();
    await expect(page.getByRole('heading', { name: 'Connect your ATS Mini' })).toBeVisible();
    await expect(page.getByTestId('sdr-workspace')).toHaveCount(0);
    await expect.poll(async () => (await rtlsdr.snapshot()).opened, { message: 'the stick stayed open after switching to ATS' }).toBe(false);
  });

  test('the status strip and the page fit from 640 to 1440 px in English and Polish, also with REC showing; the tablet set below 1280', async ({ page, rtlsdr, storage }) => {
    test.setTimeout(90_000);
    // VFO A behind a shut squelch (100: a 0 dBFS threshold), so the capture
    // below is gated and the strip shows REC in its widest form, "· paused".
    await storage.seed({
      'ats-mini-sdr-settings': JSON.stringify({ sticks: { '3034:10296:00000001': { vfos: [{ freqHz: 145_500_000, mode: 'nfm', squelch: 100 }] } } }),
    });
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    const strip = page.getByTestId('sdr-status-bar');
    const logbook = { en: 'Logbook', pl: 'Dziennik nasłuchu' };
    const sweep = async (label, { recording = false, locale = 'en' } = {}) => {
      // Below 1280 the tablet strip (e2e/specs/sdr-tablet/strip.spec.mjs
      // runs it with touch-sized buttons): 833/834 and 1023/1024 are its rungs
      // (the chip's words, the frequency's size, Rate while REC shows). From
      // 1280 the desktop strip, with its Logbook button and the clock.
      for (const width of [640, 833, 834, 1023, 1024, 1280, 1440]) {
        await expectFits(page, width, 'strip', `SDR strip (${label})`);
        // The chip shows "USB", its name keeps the stick.
        await expect(strip.getByRole('button', { name: /: USB · Blog V4$/ }), `the chip names the stick at ${width} px`).toBeVisible();
        await expect(strip, `the strip does not repeat the stick at ${width} px`).not.toContainText('Blog V4');
        await expect(strip.getByRole('slider'), `the strip volume at ${width} px`).toBeVisible();
        await expectFits(page, width, 'page', `SDR page (${label})`);
        // REC is never dropped by width (the widest case: squelch-gated, "· paused").
        if (recording) await expect(page.getByTestId('sdr-rec'), `REC at ${width} px (${label})`).toBeVisible();
        const desktop = width >= 1280;
        await expect(strip.getByRole('button', { name: logbook[locale], exact: true }), `the Logbook button at ${width} px (${label})`).toHaveCount(desktop ? 1 : 0);
        await expect(strip.getByTestId('sdr-side-toggle'), `the drawer button at ${width} px (${label})`).toHaveCount(desktop ? 0 : 1);
        await expect(strip.locator('time:not([data-testid="sdr-rec"] time)'), `the clock at ${width} px (${label})`).toHaveCount(desktop ? 1 : 0);
      }
    };
    const pressR = async () => {
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.press('r');
    };
    await sweep('en');
    // A capture started by R.
    await pressR();
    await expect(page.getByTestId('sdr-rec')).toContainText(/REC\s*\d\d:\d\d\s*· paused/);
    await sweep('en, recording', { recording: true });
    // The receiver, and its capture, outlive the language switch's remount.
    await switchLocale(page);
    await expect(page.getByTestId('sdr-rec')).toContainText(/REC\s*\d\d:\d\d\s*· wstrzymane/);
    await sweep('pl, recording', { recording: true, locale: 'pl' });
    // R again stops it (the file goes to Downloads).
    const download = page.waitForEvent('download');
    await pressR();
    await download;
    await expect(page.getByTestId('sdr-rec')).toHaveCount(0);
    await sweep('pl', { locale: 'pl' });
  });

  test('Blog V4 HF: 7.1 MHz goes through the upconverter and shows the 7.074 MHz carrier', async ({ page, rtlsdr }) => {
    // The upconverter offset is added once, by the R828D driver. The first
    // build this ran against added it in SdrService.stickHzFor too: a 7.1 MHz
    // VFO asked the driver for 35.9 MHz, cable1, upconverter off, no HF.
    await page.goto('/en');
    await pair(page);
    await typeFrequency(page, '7.1M');
    await expect.poll(async () => (await rtlsdr.snapshot()).upconverter, { message: 'the V4 upconverter (GPIO5 low) never switched on' }).toBe(true);
    // The capture follows a quarter of the rate (600 kHz) off the VFO, toward where it came from.
    await rtlsdr.expectCentre(7_700_000);
    expect((await rtlsdr.snapshot()).tuner.input).toBe('cable2');
    await openSignals(page);
    await expectSignal(page, 7_074_000);
  });
});

test.describe('RTL-SDR: a bus slower than the programmed rate', () => {
  test.use({ rtlsdrScenario: 'slowUsb' });

  // The stacked stream state ("Gubienie próbek" / "Samples
  // gehen verloren" over its detail) beside a running REC, in the two
  // longest locales, across the desktop rungs: nothing clipped, nothing
  // overlapping, no sideways scroll; where the detail shows it sits under
  // the state.
  test('dropping with REC in Polish and German: the strip fits at 1280, 1360, 1440 and 1600 px', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page);
    const strip = page.getByTestId('sdr-status-bar');
    await expect(strip).toContainText('Dropping samples', { timeout: 15_000 });
    expect((await rtlsdr.counters()).bulk.overrunSamples).toBeGreaterThan(0);
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('r');
    await expect(page.getByTestId('sdr-rec')).toBeVisible();
    for (const { locale, word, to } of [
      { locale: 'pl', word: 'Gubienie próbek', to: { from: 'English', label: 'Polski', path: '/pl' } },
      { locale: 'de', word: 'Samples gehen verloren', to: { from: 'Polski', label: 'Deutsch', path: '/de' } },
    ]) {
      // The header names the current language in the current language
      // ("Język: Polski, PL"), so the switch matches the button by its end.
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole('banner').getByRole('button', { name: new RegExp(`: ${to.from}, [A-Z]{2}$`) }).click();
      await page.getByRole('banner').getByRole('link', { name: to.label }).click();
      await page.waitForURL(url => url.pathname === to.path);
      await expect(strip).toContainText(word);
      await expect(page.getByTestId('sdr-rec')).toBeVisible();
      for (const width of [1280, 1360, 1440, 1600]) {
        const where = `dropping + REC (${locale})`;
        await expectFits(page, width, 'strip', where);
        await expectFits(page, width, 'page', where);
        await expect(strip.getByText(word)).toBeVisible();
        // From 1440 the loss detail shows (stacked, it has the room: measured
        // 2026-10-16, Polish needs 70 px more than the state word and the
        // 1440 strip had 222 to spare with REC), under its state.
        const detail = strip.locator('[data-stream-detail]');
        if (width >= 1440) {
          await expect(detail, `${where}, ${width} px: the loss detail shows`).toBeVisible();
          await expectStreamStacked(page, `${where}, ${width} px`);
        } else {
          await expect(detail).toBeHidden();
        }
      }
    }
    // German without REC: Logbook and Radio tools get their words back.
    const download = page.waitForEvent('download');
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('r');
    await download;
    await expect(page.getByTestId('sdr-rec')).toHaveCount(0);
    for (const width of [1280, 1360, 1440, 1600]) {
      await expectFits(page, width, 'strip', 'dropping (de)');
      await expectFits(page, width, 'page', 'dropping (de)');
      if (width >= 1440) await expectStreamStacked(page, `dropping (de), ${width} px`);
    }
  });

  test('the strip and a toast report the loss, though no transfer fails', async ({ page, rtlsdr }) => {
    test.setTimeout(45_000);
    await page.goto('/en');
    await pair(page);
    // Half the rate arrives and the chip drops the rest: the engine's
    // failed-transfer counter stays at zero, so only the throughput check
    // (2 s of bytes against 2.4 MS/s × 2, after a 2 s warm-up) can tell.
    const strip = page.getByTestId('sdr-status-bar');
    await expect(strip).toContainText('Dropping samples', { timeout: 15_000 });
    await expect(strip).not.toContainText('Stream OK');
    await expect(strip).toContainText(/\d+(\.\d)? % · [\d.,\s]+ lost\/s/);
    await expect(page.getByText('The receiver is losing samples at 2.4 MS/s.')).toBeVisible();
    // Above the stable default (1.8 MS/s): the default.
    await expect(page.getByRole('button', { name: 'Use 1.8 MS/s' })).toBeVisible();
    const { bulk } = await rtlsdr.counters();
    expect(bulk.overrunSamples).toBeGreaterThan(0);
    expect(bulk.rejected).toBe(0);
  });

  // Beside "Dropping samples" the strip offers the lower
  // rate in one press ("Lower to 1.8 MS/s"); the press sets it on the stick,
  // and the button leaves without dropping focus on <body>.
  test('"Lower to 1.8 MS/s" beside the loss sets the rate in one press; focus stays in the strip', async ({ page, rtlsdr }) => {
    test.setTimeout(45_000);
    await page.goto('/en');
    await pair(page);
    const strip = page.getByTestId('sdr-status-bar');
    await expect(strip).toContainText('Dropping samples', { timeout: 15_000 });
    const lower = strip.getByRole('button', { name: 'Lower to 1.8 MS/s' });
    await expect(lower).toBeVisible();
    await expect(lower).toHaveText(/Lower to 1\.8 MS\/s/);
    // Not inside a live region (it appears with the verdict the toast said).
    expect(await lower.evaluate(el => el.closest('[aria-live], [role="status"], [role="alert"]') === null)).toBe(true);
    await lower.focus();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await rtlsdr.snapshot()).sampleRate).toBe(1_800_000);
    await expect(strip.getByRole('button', { name: 'Lower to 1.8 MS/s' })).toHaveCount(0);
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  });

  test('the dropping strip, its widest text, fits at 1440, 1520 and 1600 px in English and Polish, with and without REC', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const strip = page.getByTestId('sdr-status-bar');
    await expect(strip).toContainText('Dropping samples', { timeout: 15_000 });
    // The widest detail: half the rate lost ("50.0 % · 1 200 000 lost/s").
    expect((await rtlsdr.counters()).bulk.overrunSamples).toBeGreaterThan(0);
    const sweep = async label => {
      for (const width of [1440, 1520, 1600]) {
        await expectFits(page, width, 'strip', `dropping SDR strip (${label})`);
      }
      // At 1600 the loss detail shows, under the state.
      await expectStreamStacked(page, `dropping, ${label}, 1600 px`);
    };
    const pressR = async () => {
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.press('r');
    };
    await sweep('en');
    await pressR();
    await expect(page.getByTestId('sdr-rec')).toBeVisible();
    await sweep('en, recording');
    await switchLocale(page);
    await expect(strip).toContainText('Gubienie próbek');
    await sweep('pl, recording');
    const download = page.waitForEvent('download');
    await pressR();
    await download;
    await expect(page.getByTestId('sdr-rec')).toHaveCount(0);
    await sweep('pl');
    // The state words stay at every width (only the detail may make room).
    await expect(strip.getByText('Gubienie próbek')).toBeVisible();
  });
});

/**
 * The strip's text sampled every half second for `ms` (no retrying: a single
 * flip to "Dropping samples" fails), and no drop toast at the end.
 */
async function expectStreamOkThroughout(page, ms, rtlsdr) {
  const strip = page.getByTestId('sdr-status-bar');
  // The fake paces itself in real time: under CPU contention the page can be
  // late to collect its transfers, the fake's FIFO then overruns, and the
  // app is RIGHT to report loss. Such a reading is excused (and noted) only
  // when the fake itself lost at least the 3 % the app flags, over the 2 s
  // window it judges; any other "Dropping" is a false alarm and fails.
  const overrun = async () => (await rtlsdr.counters()).bulk.overrunSamples;
  const realLoss = 0.03 * 2_400_000 * 2;
  const before = await overrun();
  for (let elapsed = 0; elapsed <= ms; elapsed += 500) {
    const text = await strip.innerText();
    if (!text.includes('Stream OK')) {
      const lost = (await overrun()) - before;
      if (lost >= realLoss) {
        test.info().annotations.push({ type: 'fake stick fell behind', description: `${lost} samples overrun in the fake: the loss was real` });
        return;
      }
      expect(text, `at ${elapsed} ms the strip read "${text}" (the fake overran only ${lost} samples)`).toContain('Stream OK');
    }
    await page.waitForTimeout(500);
  }
  await expect(page.getByText(/The receiver is losing samples/)).toHaveCount(0);
}

/**
 * The stream state and its detail ("Strumień OK" /
 * "0 utraconych") are two lines, the detail under the state, both inside the
 * strip; never side by side.
 */
async function expectStreamStacked(page, label) {
  const stream = page.getByTestId('sdr-status-bar').locator('[data-stream]');
  const got = await stream.evaluate(el => {
    const state = el.querySelector('[data-stream-state]')?.getBoundingClientRect();
    const detail = el.querySelector('[data-stream-detail]')?.getBoundingClientRect();
    const bar = el.closest('[data-testid="sdr-status-bar"]').getBoundingClientRect();
    if (!state || !detail) return { missing: !state ? 'state' : 'detail' };
    return {
      below: detail.top >= state.bottom - 0.5,
      sameColumn: Math.abs(detail.left - state.left) <= 0.5,
      inside: state.top >= bar.top - 0.5 && detail.bottom <= bar.bottom + 0.5,
    };
  });
  expect(got, `${label}: the stream detail sits under its state, inside the strip`).toEqual({ below: true, sameColumn: true, inside: true });
}

test.describe('RTL-SDR: a bus that keeps up', () => {
  test('the stream state and its detail are two lines, at 1440 and 1600 px in English and Polish', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const strip = page.getByTestId('sdr-status-bar');
    await expect(strip).toContainText('Stream OK');
    for (const locale of ['en', 'pl']) {
      if (locale === 'pl') {
        await switchLocale(page);
        await expect(strip).toContainText('Strumień OK');
      }
      for (const width of [1440, 1600]) {
        await page.setViewportSize({ width, height: 900 });
        await expectStreamStacked(page, `${locale}, ${width} px`);
        await expectFits(page, width, 'strip', `stacked stream (${locale})`);
      }
    }
  });

  test('stays "Stream OK" through the throughput warm-up and after it (no false loss)', async ({ page, rtlsdr }) => {
    // Real-time pacing: more time under a loaded CI machine.
    test.slow();
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    // The 2 s warm-up, a full 2 s window and some polls beyond it.
    await expectStreamOkThroughout(page, 6_000, rtlsdr);
  });

  test('two recentres within 2 s are the app’s own gaps, not loss', async ({ page, rtlsdr }) => {
    test.slow();
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    await page.waitForTimeout(2_500); // past the warm-up
    await typeFrequency(page, '100M');
    // The capture follows a quarter of the rate (600 kHz) off the VFO, toward where it came from.
    await rtlsdr.expectCentre(100_600_000);
    await page.waitForTimeout(800);
    await typeFrequency(page, '145.5M');
    await rtlsdr.expectCentre(144_900_000);
    await expectStreamOkThroughout(page, 5_000, rtlsdr);
  });
});

test.describe('RTL-SDR: a stick the operating system will not let the browser open', () => {
  test.use({ rtlsdrScenario: 'openFail' });

  // The platform the app reads its driver advice from (userAgentData first).
  const onPlatform = (page, platform) => page.addInitScript(name => {
    Object.defineProperty(navigator, 'userAgentData', {
      configurable: true,
      get: () => ({ platform: name, mobile: false, brands: [] }),
    });
  }, platform);

  test('Windows: the WinUSB / Zadig advice, not a generic transfer error', async ({ page, rtlsdr }) => {
    await onPlatform(page, 'Windows');
    await page.goto('/en');
    const card = page.getByTestId('sdr-connect');
    await card.getByRole('button', { name: 'Choose your receiver' }).click();
    const advice = card.getByTestId('sdr-error-winusb');
    await expect(advice).toBeVisible({ timeout: 15_000 });
    await expect(advice).toContainText('Windows is using its TV driver for this stick');
    await expect(advice).toContainText('Install the WinUSB driver with Zadig');
    await expect(page.getByTestId('sdr-workspace')).toHaveCount(0);
    expect((await rtlsdr.counters()).opens).toBe(0); // the open itself was refused
  });

  // After the Zadig fix the stick is unplugged
  // and plugged back in, and the browser hands the page a NEW USBDevice; the
  // one the failed attempt kept only throws NotFoundError at open(), which
  // showed the same WinUSB advice again. "Try again" opens the stick as it is
  // plugged in now, with no second picker.
  test('Windows: after the driver fix and a replug, Try again opens the stick', async ({ page, rtlsdr, axe }) => {
    await onPlatform(page, 'Windows');
    await page.goto('/en');
    const card = page.getByTestId('sdr-connect');
    await card.getByRole('button', { name: 'Choose your receiver' }).click();
    const advice = card.getByTestId('sdr-error-winusb');
    await expect(advice).toBeVisible({ timeout: 15_000 });
    expect(await axe.scan({ include: '[data-testid="sdr-error-winusb"]' })).toEqual([]);
    // Zadig done: the stick opens now, and the replug makes a new USBDevice.
    await page.evaluate(() => { window.__fakeRtlsdr.config.open = 'ok'; });
    await rtlsdr.disconnect();
    await rtlsdr.plugIn();
    await advice.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
    expect(await rtlsdr.counters()).toMatchObject({ pickerCalls: 1 });
  });

  // The banner stays through the retry (no remount,
  // focus stays on Try again) and a second failure says something new.
  test('Windows: a retry that fails again keeps focus on Try again and names the other causes', async ({ page, rtlsdr }) => {
    void rtlsdr; // opts the page into RTL-SDR mode
    await onPlatform(page, 'Windows');
    await page.goto('/en');
    const card = page.getByTestId('sdr-connect');
    await card.getByRole('button', { name: 'Choose your receiver' }).click();
    const advice = card.getByTestId('sdr-error-winusb');
    await expect(advice).toBeVisible({ timeout: 15_000 });
    const retry = advice.getByRole('button', { name: 'Try again' });
    await retry.click();
    await expect(advice).toContainText('Attempt 2 failed as well.', { timeout: 15_000 });
    await expect(advice).toContainText('Only one program can open the stick');
    await expect(retry).toBeFocused();
  });

  test('Linux: the busy-device advice', async ({ page, rtlsdr }) => {
    await onPlatform(page, 'Linux');
    await page.goto('/en');
    const card = page.getByTestId('sdr-connect');
    await card.getByRole('button', { name: 'Choose your receiver' }).click();
    const advice = card.getByTestId('sdr-error-linux-busy');
    await expect(advice).toBeVisible({ timeout: 15_000 });
    await expect(advice).toContainText('dvb_usb_rtl28xxu');
    expect((await rtlsdr.counters()).opens).toBe(0);
  });
});

test.describe('RTL-SDR: the picker closed without a choice', () => {
  test.use({ rtlsdrScenario: 'pickerCancel' });

  test('only the quiet line, no error banner', async ({ page, rtlsdr }) => {
    await page.goto('/en');
    const card = page.getByTestId('sdr-connect');
    await card.getByRole('button', { name: 'Choose your receiver' }).click();
    await expect(card.getByRole('status').filter({ hasText: 'No stick chosen. Plug the stick in, then choose it again.' })).toBeVisible();
    await expect(card.locator('[data-testid^="sdr-error-"]')).toHaveCount(0);
    await expect(card.getByRole('alert')).toHaveCount(0);
    await expect(page.getByTestId('sdr-workspace')).toHaveCount(0);
    expect(await rtlsdr.counters()).toMatchObject({ pickerCalls: 1, opens: 0 });
  });
});

// The ADC overload badge: with REC and while samples
// drop, in English, Polish and German, the strip and the page fit, the badge
// sits inside the window and its panel, opened, does too.
test.describe('RTL-SDR mode: the overload badge fits', () => {
  test.describe('overloaded', () => {
    test.use({ rtlsdrScenario: 'hot', rtlsdrConfig: HOT_STUCK });
    test('640 to 1600 px, en, pl and de with and without REC', async ({ page, rtlsdr }) => {
      test.setTimeout(240_000);
      const findings = await overloadSweep(page, rtlsdr, {
        widths: [640, 834, 1024, 1280, 1360, 1440, 1520, 1600, 1680, 1920],
        steps: [{ locale: 'en' }, { locale: 'pl' }, { locale: 'de' }, { locale: 'de', rec: true }, { locale: 'pl', rec: true }],
      });
      expect(findings).toEqual([]);
    });
  });
  test.describe('overloaded while samples drop', () => {
    test.use({ rtlsdrScenario: 'hot', rtlsdrConfig: { ...HOT_STUCK, throughput: 0.5 } });
    test('640 to 1600 px, pl and de, then with REC', async ({ page, rtlsdr }) => {
      test.setTimeout(240_000);
      const findings = await overloadSweep(page, rtlsdr, {
        widths: [640, 834, 1024, 1280, 1360, 1440, 1520, 1600, 1680, 1920],
        steps: [{ locale: 'pl' }, { locale: 'pl', rec: true }, { locale: 'de', rec: true }],
        dropping: true,
      });
      expect(findings).toEqual([]);
    });
  });
});

// The desktop strip without the badge, in Polish and German,
// with and without REC, with the stream fine and while samples drop: no
// item squeezed, at every desktop width the rungs pass through.
test.describe('RTL-SDR mode: the desktop strip in pl and de, every rung', () => {
  const WIDTHS = [1280, 1360, 1440, 1520, 1600, 1680, 1920];
  for (const [scenario, label, manual] of [['blogV4', 'stream fine', false], ['blogV4', 'stream fine, manual gain', true], ['slowUsb', 'dropping', false], ['slowUsb', 'dropping, manual gain', true]]) {
    test.describe(label, () => {
      test.use({ rtlsdrScenario: scenario });
      test(`${label}: pl and de, with and without REC`, async ({ page, rtlsdr }) => {
        test.setTimeout(180_000);
        await page.goto('/en');
        await pair(page, { rtlsdr });
        // A manual gain reads "GAIN 19,7 dB", wider than "AGC".
        if (manual) {
          await openRailSection(page, 'Source');
          await page.getByTestId('sdr-workspace').getByRole('radio', { name: 'Manual' }).click();
        }
        if (scenario === 'slowUsb') await expect(page.getByTestId('sdr-status-bar').locator('[data-stream="dropping"]')).toBeAttached({ timeout: 15_000 });
        const findings = [];
        const sweep = async name => {
          for (const width of WIDTHS) {
            await page.setViewportSize({ width, height: 900 });
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const problems = await layoutProblems(page);
            if (problems.page.length || problems.strip.length) findings.push(`${name} @${width}: ${[...problems.page, ...problems.strip].join('; ')}`);
          }
        };
        await switchLocale(page);
        await sweep('pl');
        await page.evaluate(() => document.activeElement?.blur());
        await page.keyboard.press('r');
        await expect(page.getByTestId('sdr-rec')).toBeVisible();
        await sweep('pl+REC');
        await switchLocale(page, { from: /^Język: /, label: 'Deutsch', path: '/de' });
        await sweep('de+REC');
        expect(findings).toEqual([]);
      });
    });
  }
});
