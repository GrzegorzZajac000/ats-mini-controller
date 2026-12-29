import { expect, test } from '../../support/test.mjs';
import { expectFits, openRailSection, openSidePanelTab, pair, switchLocale, typeFrequency } from '../../support/sdr.mjs';

// The RTL-SDR mode end to end against a fake stick (e2e/support/fakeRtlsdr.mjs).

// Where a fresh connect puts the capture: a quarter of the rate (2.4 MS/s)
// below the default VFO A at 145.5 MHz (connect is a follow
// too, m10).
const CONNECT_CENTRE_HZ = 145_500_000 - 600_000;

// switchLocale builds the English button name; the others are translated.
async function switchLocaleFrom(page, from, label, path) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('banner').getByRole('button', { name: new RegExp(`: ${from}, [A-Z]{2}$`) }).click();
  await page.getByRole('banner').getByRole('link', { name: label }).click();
  await page.waitForURL(url => url.pathname === path);
  await expect(page.getByTestId('sdr-workspace')).toBeVisible();
}

test.describe('RTL-SDR mode: VFO bar', () => {
  test('at 640 px the page does not scroll sideways (English, Polish, German, Italian)', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(CONNECT_CENTRE_HZ);
    // The mode row and the icon-button group wrap, the meter drops below the field; WCAG 1.4.10.
    const fits = async lang => {
      for (const width of [640, 834, 1280]) await expectFits(page, width, 'page', `SDR page (${lang}, ${width})`);
    };
    await fits('en');
    await switchLocale(page);
    await fits('pl');
    await switchLocaleFrom(page, 'Polski', 'Deutsch', '/de');
    await fits('de');
    await switchLocaleFrom(page, 'Deutsch', 'Italiano', '/it');
    await fits('it');
  });

  test('typing 162.4/12.5k tunes, sets the width and is remembered; 3G is refused with the hint', async ({ page, rtlsdr }) => {
    test.setTimeout(45_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(CONNECT_CENTRE_HZ);
    // The mode is set here, not taken from the fake's default.
    await page.getByTestId('sdr-tune-section').getByRole('combobox', { name: 'Mode' }).selectOption('nfm');
    const spin = await typeFrequency(page, '162.4/12.5k');
    await expect(spin).toHaveAttribute('aria-valuenow', '162400000');
    await expect(spin).toHaveAttribute('aria-valuetext', '162.400 MHz, NFM');
    await expect(page.getByTestId('sdr-tune-section').getByRole('spinbutton', { name: /^Bandwidth/ })).toHaveAttribute('aria-valuenow', '12500');
    await rtlsdr.expectCentre(162_400_000 - 600_000); // a quarter of the rate off the VFO
    // A typed frequency joins the recent list (the keypad offers it):
    // saved at once in the settings key, newest first, with the VFO's mode.
    const recent = () => page.evaluate(() => JSON.parse(localStorage.getItem('ats-mini-sdr-settings') ?? '{}').recentTunes ?? []);
    await expect.poll(recent).toEqual([expect.objectContaining({ freqHz: 162_400_000, mode: 'nfm' })]);
    await typeFrequency(page, '3G');
    await expect(page.getByText(/Not a frequency/)).toBeAttached();
    await expect(spin).toHaveAttribute('aria-valuenow', '162400000');
    // A step with the arrows is not a typed tune: the list stays as it was.
    await spin.press('ArrowUp');
    await expect(spin).not.toHaveAttribute('aria-valuenow', '162400000');
    expect(await recent()).toEqual([expect.objectContaining({ freqHz: 162_400_000, mode: 'nfm' })]);
  });

  test('Remove VFO B, Undo brings it back; Delete on a tab removes it; Solo silences the others', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(CONNECT_CENTRE_HZ);
    const tune = page.getByTestId('sdr-tune-section');
    await tune.getByRole('button', { name: 'Add VFO' }).click();
    await expect(tune.getByRole('tab', { name: /^VFO B,/ })).toBeVisible();
    await tune.getByRole('button', { name: 'Remove VFO B' }).click();
    await expect(tune.getByRole('tab', { name: /^VFO B,/ })).toHaveCount(0);
    await expect(tune.getByRole('tab', { selected: true })).toBeFocused();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(tune.getByRole('tab', { name: /^VFO B,/ })).toBeVisible();

    await tune.getByRole('button', { name: 'Solo VFO B' }).click();
    await expect(tune.getByRole('tab', { name: /^VFO A,.*Silent$/ })).toBeVisible();
    await expect(tune.getByRole('tab', { name: /^VFO B,.*Solo$/ })).toBeVisible();

    await tune.getByRole('tab', { name: /^VFO B,/ }).press('Delete');
    await expect(tune.getByRole('tab', { name: /^VFO B,/ })).toHaveCount(0);
    await expect(tune.getByRole('tab', { selected: true })).toBeFocused();
  });

  test('a VFO tuned outside the capture says it is silent; Re-centre here brings it back', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(CONNECT_CENTRE_HZ);
    await openRailSection(page, 'Radio');
    await page.locator('#sdr-radio-tuning').selectOption('free');
    await typeFrequency(page, '150M');
    const tune = page.getByTestId('sdr-tune-section');
    await expect(tune.getByText(/Outside the .* capture: VFO A is silent\./)).toBeVisible();
    await tune.getByRole('button', { name: 'Re-centre here' }).click();
    await rtlsdr.expectCentre(150_000_000 - 600_000); // a quarter of the rate off the VFO
    await expect(tune.getByText(/Outside the .* capture/)).toHaveCount(0);
    // The button went with its row: focus moved to the frequency field, not <body>.
    await expect(page.getByRole('spinbutton', { name: 'VFO A frequency' })).toBeFocused();
  });

  test('the VFO bar Record button toggles a capture', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(CONNECT_CENTRE_HZ);
    const tune = page.getByTestId('sdr-tune-section');
    const record = tune.getByRole('button', { name: 'Record', exact: true });
    await expect(record).toHaveAttribute('aria-pressed', 'false');
    await record.click();
    await expect(record).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('sdr-status-bar').getByText(/REC/)).toBeVisible();
    const download = page.waitForEvent('download', { timeout: 15_000 });
    await record.click();
    await expect(record).toHaveAttribute('aria-pressed', 'false');
    await download;
    await expect(page.getByTestId('sdr-status-bar').getByText(/REC/)).toHaveCount(0);
  });
});

// The VFO tab row (tabs, Add VFO, the hint) against the longest words each
// locale has: every tab whole inside the card, every badge and every
// frequency whole (no ellipsis exemption: a badge carries the VFO's state),
// only the mode or bookmark slot may end in an ellipsis, the tablist never
// scrolls (its hidden scrollbar would hide tabs), nothing overlaps. Seeded
// through the stick's profile (VFOs and bookmarks live in
// `ats-mini-sdr-settings`): `outside` puts B–F far off the capture, so they
// read "Out of view" (the longest badge in en, pl and de; B also carries an
// 80-character bookmark name); `solo` keeps every VFO in view with B on
// solo, so the others read "Silent" (the longest in it).

// pairedKey of the fake's default Blog V4: vendor 0x0bda, product 0x2838, serial 00000001.
const STICK_KEY = '3034:10296:00000001';
const seedVfo = (freqHz, extra = {}) => ({ freqHz, mode: 'nfm', bandwidth: 12_500, stepHz: 12_500, squelch: 0, ...extra });
const LONG_NAME = 'Regional repeater network, northern relay, input and output split, CTCSS 94.8';
const SEEDS = {
  outside: {
    vfos: [seedVfo(145_500_000), ...[150, 151, 152, 153, 154].map(mhz => seedVfo(mhz * 1_000_000))],
    bookmarks: [{ id: 'bm-long', name: LONG_NAME, freqHz: 150_000_000, mode: 'nfm', showOnSpectrum: false }],
  },
  solo: {
    vfos: [145_500_000, 145_525_000, 145_550_000, 145_475_000, 145_450_000, 145_575_000]
      .map((hz, i) => seedVfo(hz, i === 1 ? { solo: true } : {})),
    bookmarks: [],
  },
};
const settingsFor = ({ vfos, bookmarks }) => JSON.stringify({ sticks: { [STICK_KEY]: { vfos, activeVfoId: 'A' } }, bookmarks });

// en → pl → de → it → en, each from the one before (the header names the current language).
const LOCALE_CYCLE = [
  { path: '/pl', label: 'Polski', from: 'English' },
  { path: '/de', label: 'Deutsch', from: 'Polski' },
  { path: '/it', label: 'Italiano', from: 'Deutsch' },
  { path: '/en', label: 'English', from: 'Italiano' },
];

async function tabRowProblems(page) {
  return page.getByTestId('sdr-tune-section').evaluate(section => {
    const out = [];
    const box = el => el.getBoundingClientRect();
    const label = el => (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 48);
    const inside = (a, b) => a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;
    const overlap = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    const list = section.querySelector('[role="tablist"]');
    const card = box(section);
    // The tablist is an inline box (the buttons flow right after
    // the last pill), so its own rect says nothing; the row's items are the
    // pills, the Add/Remove box and the hint.
    const rowBox = box(list.parentElement);
    for (const el of [list, list.parentElement]) {
      if (/(auto|scroll)/.test(getComputedStyle(el).overflowX) && el.scrollWidth > el.clientWidth + 1) out.push(`the tab row scrolls: ${el.scrollWidth} > ${el.clientWidth}`);
    }
    const tabs = [...list.querySelectorAll('[role="tab"]')];
    for (const tab of tabs) {
      if (!inside(box(tab), rowBox) || !inside(box(tab), card)) out.push(`tab outside the row: ${label(tab)}`);
      if (tab.scrollWidth > tab.clientWidth + 1) out.push(`tab cut: ${label(tab)}`);
      // A VFO with nothing to report has no badge (no "RX"); one
      // that has a state shows it whole inside its tab.
      const badge = tab.querySelector('[data-sdr-badge]');
      if (badge && !inside(box(badge), box(tab))) out.push(`badge outside its tab: ${label(badge)}`);
      for (const el of tab.querySelectorAll('*')) {
        if (el.closest('[data-sdr-tab-slot]')) continue;
        // The read twin is clipped on purpose (visually hidden).
        if (getComputedStyle(el).clipPath === 'inset(50%)') continue;
        if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1) out.push(`cut in a tab: ${label(el)} (${el.scrollWidth} > ${el.clientWidth})`);
      }
    }
    for (let a = 0; a < tabs.length; a++) {
      for (let b = a + 1; b < tabs.length; b++) if (overlap(box(tabs[a]), box(tabs[b]))) out.push(`tabs overlap: ${label(tabs[a])} / ${label(tabs[b])}`);
    }
    const row = [...tabs, ...[...list.parentElement.children].filter(el => el !== list)]
      .filter(el => el.getClientRects().length > 0);
    for (let a = 0; a < row.length; a++) {
      if (!inside(box(row[a]), card)) out.push(`outside the card: ${label(row[a])}`);
      for (let b = a + 1; b < row.length; b++) if (overlap(box(row[a]), box(row[b]))) out.push(`row items overlap: ${label(row[a])} / ${label(row[b])}`);
    }
    return out;
  });
}

async function removeTabsDownTo(page, count) {
  const tune = page.getByTestId('sdr-tune-section');
  const tabs = tune.getByRole('tab');
  while (await tabs.count() > count) {
    const before = await tabs.count();
    await tabs.last().press('Delete');
    await expect(tabs).toHaveCount(before - 1);
  }
}

// Add and Remove sit side by side right after the last
// tab, at every count and width; a new VFO lands on the strongest signal
// in view that no VFO holds (the fake's default antenna: 145.8 MHz at
// −18 dBFS, then 145.2 MHz at −24), then the middle of the view, then next
// to the active VFO; each add is announced once.
async function addRemoveProblems(page) {
  return page.getByTestId('sdr-tune-section').evaluate(section => {
    const out = [];
    const box = el => el.getBoundingClientRect();
    const list = section.querySelector('[role="tablist"]');
    if (list.querySelector('button:not([role="tab"]), [role="button"]')) out.push('a button inside the tablist');
    const tabs = [...list.querySelectorAll('[role="tab"]')];
    const buttons = [...section.querySelectorAll('[data-sdr-vfo-buttons] button')];
    if (buttons.length !== 2) return [...out, `expected Add and Remove, found ${buttons.length}`];
    const [a, r] = buttons.map(box);
    if (Math.abs(a.top - r.top) > 1) out.push('Add and Remove on different lines');
    if (r.left < a.right || r.left - a.right > 16) out.push(`Remove not right after Add (${Math.round(r.left - a.right)} px)`);
    const last = box(tabs.at(-1));
    const sameLine = Math.abs(a.top + a.height / 2 - (last.top + last.height / 2)) < last.height / 2;
    if (sameLine ? a.left < last.right : a.top < last.bottom - 1) out.push('Add not after the last tab');
    for (const el of section.querySelectorAll('*')) {
      if (/(auto|scroll)/.test(getComputedStyle(el).overflowX) && el.scrollWidth > el.clientWidth + 1) out.push(`scrolls sideways: ${el.className}`);
    }
    return out;
  });
}

test.describe('RTL-SDR mode: Add and Remove after the tabs', () => {
  test('1, 3 and 6 VFOs at 640, 834, 1280 and 1440 px; each new VFO on the strongest free carrier, then the centre', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(CONNECT_CENTRE_HZ);
    const tune = page.getByTestId('sdr-tune-section');
    const add = tune.getByRole('button', { name: 'Add VFO' });
    const announced = page.getByTestId('sdr-tune-section').getByRole('status');
    const check = async count => {
      for (const width of [640, 834, 1280, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const where = `${count} VFO(s), ${width} px`;
        await expectFits(page, width, 'page', where);
        await expect.poll(() => addRemoveProblems(page), { message: where, timeout: 3_000 }).toEqual([]);
      }
      await page.setViewportSize({ width: 1440, height: 900 });
    };
    await check(1);
    // Add reads the latest spectrum frame: let the stream run first (the
    // display analyser needs a few transfers before its first frame).
    await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 10_000 }).toBeGreaterThan(2_000_000);
    await add.click();
    await expect(tune.getByRole('tab', { name: /^VFO B, 145\.800 MHz/ })).toBeVisible();
    await expect(announced).toHaveText('VFO B added at 145.800 MHz: the strongest signal in view');
    await expect(add).toBeFocused();
    await add.click();
    await expect(tune.getByRole('tab', { name: /^VFO C, 145\.200 MHz/ })).toBeVisible();
    await expect(announced).toHaveText('VFO C added at 145.200 MHz: the strongest signal in view');
    await check(3);
    await add.click();
    // Both carriers held: the middle of the view (the capture's centre).
    await expect(tune.getByRole('tab', { name: new RegExp(`^VFO D, ${(CONNECT_CENTRE_HZ / 1e6).toFixed(3).replace('.', '\\.')} MHz`) })).toBeVisible();
    await expect(announced).toHaveText(`VFO D added at ${(CONNECT_CENTRE_HZ / 1e6).toFixed(3)} MHz: the middle of the view`);
    await add.click();
    await add.click();
    await expect(tune.getByRole('tab')).toHaveCount(6);
    // No two VFOs on one frequency.
    const freqs = await tune.getByRole('tab').evaluateAll(tabs => tabs.map(t => t.querySelector('[class*="_tabFreq"]').textContent));
    expect(new Set(freqs).size).toBe(6);
    await expect(add).toHaveAttribute('aria-disabled', 'true');
    await check(6);
  });
});

test.describe('RTL-SDR mode: the VFO tab row fits', () => {
  test('pairing a stick whose profile holds six VFOs shows six tabs', async ({ page, rtlsdr, storage }) => {
    test.setTimeout(45_000);
    await storage.seed({ 'ats-mini-sdr-settings': settingsFor(SEEDS.outside) });
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(CONNECT_CENTRE_HZ);
    // Connect publishes the stick's own VFOs (it used to keep the old list on screen).
    await expect(page.getByTestId('sdr-tune-section').getByRole('tab')).toHaveCount(6, { timeout: 3_000 });
  });


  for (const combo of ['outside', 'solo']) {
    test(`1, 3 and 6 VFOs at 1280 and 1440 px in en, pl, de and it (${combo})`, async ({ page, rtlsdr, storage }) => {
      test.setTimeout(180_000);
      await storage.seed({ 'ats-mini-sdr-settings': settingsFor(SEEDS[combo]) });
      await page.goto('/en');
      await pair(page);
      await rtlsdr.expectCentre(CONNECT_CENTRE_HZ);
      const tune = page.getByTestId('sdr-tune-section');
      await expect(tune.getByRole('tab')).toHaveCount(6);
      if (combo === 'outside') await expect(tune.getByRole('tab', { name: /^VFO B,.*Out of view$/ })).toBeVisible();
      else await expect(tune.getByRole('tab', { name: /^VFO A,.*Silent$/ })).toBeVisible();
      let at = 3; // LOCALE_CYCLE index of English
      for (const count of [6, 3, 1]) {
        await removeTabsDownTo(page, count);
        for (let i = 0; i < 4; i++) {
          for (const width of [1280, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const where = `${combo}, ${count} VFOs, ${LOCALE_CYCLE[at].path}, ${width} px`;
            await expect.poll(() => tabRowProblems(page), { message: where, timeout: 3_000 }).toEqual([]);
          }
          at = (at + 1) % 4;
          const next = LOCALE_CYCLE[at];
          await switchLocaleFrom(page, next.from, next.label, next.path);
        }
      }
    });
  }
});

/** At 640 and 1280 px: no sideways scroll, the tab row whole, every state word whole, the hint shown. */
async function expectScanFits(page, label, hint) {
  const tune = page.getByTestId('sdr-tune-section');
  for (const width of [640, 1280]) {
    const where = `${label}, ${width} px`;
    await expectFits(page, width, 'page', where);
    await expect.poll(() => tabRowProblems(page), { message: where, timeout: 3_000 }).toEqual([]);
    // Every state word whole, the bar's "Scanner holding" included.
    expect(await tune.locator('[data-sdr-badge]').evaluateAll(els => els
      .filter(el => el.scrollWidth > el.clientWidth + 1)
      .map(el => `${el.textContent} (${el.scrollWidth} > ${el.clientWidth})`)), where).toEqual([]);
    await expect(tune.getByText(hint, { exact: true })).toBeVisible();
  }
}

// The scanner on the tune card: the scan VFO's tab says
// "Scanning", the hint says the scanner moves it, and on a hold its bar's
// squelch badge says "Scanner holding". The fake's `scanner` antenna keeps
// 144.800 MHz on the air all the time, so a 144–146 MHz scan holds there and
// stays. The scan outlives the language switch (the session does), so the
// fit is checked with all three showing, at 640 and 1280 px in pl and de.
test.describe('RTL-SDR mode: the scanner on the tune card', () => {
  test.use({ rtlsdrScenario: 'scanner' });

  test('Scanning on the tab, the hint, Scanner holding at 144.800, Scan paused; fits at 640 and 1280 px in pl and de', async ({ page, rtlsdr }) => {
    test.setTimeout(120_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(CONNECT_CENTRE_HZ);
    const tune = page.getByTestId('sdr-tune-section');
    const panel = page.getByTestId('sdr-side-panel');
    await openSidePanelTab(page, /^Scanner/);
    for (const [label, text] of [['From', '144'], ['To', '146']]) {
      const field = panel.getByLabel(label, { exact: true });
      await field.fill(text);
      await field.press('Enter');
    }
    await panel.getByRole('button', { name: 'Start scan' }).click();

    const tabA = tune.getByRole('tab', { name: /^VFO A,/ });
    await expect(tabA.locator('[data-sdr-badge]')).toHaveText('Scanning');
    await expect(tune.getByText('The scanner moves VFO A; the centre follows. Pause to stay on a station.')).toBeVisible();
    // The steady carrier: the scan holds there, VFO A moves to it once.
    await expect(tune.getByText('Scanner holding', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveAttribute('aria-valuenow', '144800000');
    await expect(tabA.locator('[data-sdr-badge]')).toHaveText('Scanning');

    for (const { from, label, path, scanning, holding, hint } of [
      { from: 'English', label: 'Polski', path: '/pl', scanning: 'Skanowanie', holding: 'Skaner na sygnale', hint: 'Skaner przestraja VFO A; środek pasma podąża za nim. Wstrzymaj, by zostać na stacji.' },
      { from: 'Polski', label: 'Deutsch', path: '/de', scanning: 'Scan läuft', holding: 'Scanner hält', hint: 'Der Scanner bewegt VFO A; die Mittenfrequenz folgt. Mit Pause bleibst du auf einem Sender.' },
    ]) {
      await switchLocaleFrom(page, from, label, path);
      await expect(tune.getByRole('tab', { selected: true }).locator('[data-sdr-badge]')).toHaveText(scanning);
      await expect(tune.getByText(holding, { exact: true })).toBeVisible();
      await expect(tune.getByText(hint, { exact: true })).toBeVisible();
      await expectScanFits(page, `${path} scanning`, hint);
    }

    // Paused, in German, the longest words: the tab and the
    // hint say so, the hold stays, and it all still fits.
    // The language switch remounted the side panel on its first tab.
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSidePanelTab(page, /^Scanner/);
    await panel.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(tune.getByRole('tab', { selected: true }).locator('[data-sdr-badge]')).toHaveText('Scan pausiert');
    const pausedHint = 'Scan pausiert: VFO A bleibt hier, bis du den Scan fortsetzt.';
    await expect(tune.getByText(pausedHint, { exact: true })).toBeVisible();
    await expect(tune.locator('[data-sdr-freq]')).toHaveAttribute('aria-valuenow', '144800000');
    await expectScanFits(page, '/de paused', pausedHint);
  });
});

test.describe('RTL-SDR mode: VFO bar RDS line', () => {
  test.use({ rtlsdrScenario: 'rds' });

  test('shows the station and its programme type under the field', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(CONNECT_CENTRE_HZ);
    await typeFrequency(page, '99.0M');
    await rtlsdr.expectCentre(99_600_000);
    await typeFrequency(page, '98.8M');
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('w');
    await expect(page.getByTestId('sdr-tune-section').getByText('RADIO 98 · Pop Music')).toBeVisible({ timeout: 10_000 });
    // With the line (and the RadioText) showing, nothing overflows.
    await expect(page.getByTestId('sdr-tune-section').getByText(/Now playing/)).toBeVisible({ timeout: 10_000 });
    for (const width of [640, 834, 1280]) await expectFits(page, width, 'page', `SDR page with RDS (${width})`);
  });
});

test.describe('RTL-SDR mode: VFO bar layout', () => {
  test('the actions are one row at the bar end, the selects show their whole value, Recording settings opens beside Record', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    // Paired below 1280 px: the desktop strip's device text is the strip specs'.
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.goto('/en');
    await pair(page, { rtlsdr });
    const check = async label => {
      for (const width of [1280, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const boxes = await page.locator('[data-sdr-vfo-actions] button:not(dialog button)').evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()));
        const row = await page.locator('[data-sdr-tuning-row]').evaluate(el => el.getBoundingClientRect().toJSON());
        expect(boxes.length, `${label} ${width}: five actions`).toBe(5);
        expect(new Set(boxes.map(b => Math.round(b.top))).size, `${label} ${width}: one row`).toBe(1);
        expect(Math.abs(boxes.at(-1).right - row.right), `${label} ${width}: at the end edge`).toBeLessThanOrEqual(1);
        const field = await page.locator('[data-sdr-freq]').first().evaluate(el => el.getBoundingClientRect().toJSON());
        expect(boxes[0].top, `${label} ${width}: beside the frequency`).toBeLessThan(field.bottom);
        const cut = await page.locator('[data-sdr-tuning-row] ~ * select').evaluateAll(els => els
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.getAttribute('aria-label') ?? el.id));
        expect(cut, `${label} ${width}: selects cut`).toEqual([]);
      }
    };
    await check('en');
    await page.getByRole('button', { name: 'Recording settings' }).click();
    const dialog = page.getByRole('dialog', { name: 'Recording settings' });
    await expect(dialog.getByRole('combobox', { name: 'Audio format' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Recording settings' })).toBeFocused();
    await page.setViewportSize({ width: 1440, height: 900 });
    await switchLocale(page);
    await check('pl');
  });
});

// The bandwidth is a number in kHz, not a select.
test.describe('RTL-SDR mode: the bandwidth field', () => {
  test('typed kHz commits on Enter, ↑/↓ walk the mode presets, an invalid width is refused with its reason', async ({ page, rtlsdr }) => {
    void rtlsdr;
    await page.goto('/en');
    await pair(page);
    const tune = page.getByTestId('sdr-tune-section');
    await expect(tune.getByRole('combobox', { name: 'Bandwidth' })).toHaveCount(0);
    const bw = tune.getByRole('spinbutton', { name: 'Bandwidth', exact: true });
    await expect(bw).toHaveValue('12.5 kHz');
    await bw.focus();
    await page.keyboard.type('9');
    await page.keyboard.press('Enter');
    await expect(bw).toHaveAttribute('aria-valuenow', '9000');
    await page.keyboard.press('ArrowUp');
    await expect(bw).toHaveAttribute('aria-valuenow', '12500');
    await page.keyboard.press('ArrowDown');
    await expect(bw).toHaveAttribute('aria-valuenow', '8330');
    await page.keyboard.press('Control+A');
    await page.keyboard.type('900');
    await page.keyboard.press('Enter');
    await expect(bw).toHaveAttribute('aria-invalid', 'true');
    await expect(bw).toHaveAccessibleDescription('Type a width from 0.05 to 500 kHz.');
    await expect(bw).toHaveAttribute('aria-valuenow', '8330');
    await page.keyboard.press('Escape');
    await expect(bw).not.toHaveAttribute('aria-invalid');
    await expect(bw).toHaveValue('8.33 kHz');
  });
});
