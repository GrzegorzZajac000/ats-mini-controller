import { expect, test } from '../../support/test.mjs';
import { PAIR_BUTTON, clippedTexts, expectFits, expectSignal, openSignals } from '../../support/sdr.mjs';

// The phone's Radio view: the VFO section, the
// spectrum, Mode · Bandwidth · Step, the VFO's actions, the volume row and
// the Output bar, top to bottom in the order the DOM has them (WCAG 1.3.2),
// fitting 320 to 390 px in every locale (1.4.10) with one VFO and with
// three, the RDS line and a bookmark name showing.

// The pair button → the workspace, which shows only while the stick
// streams. Not the shared pair(): it reads "USB · Blog V4" off the status
// strip, which a phone's strip no longer shows.
async function pair(page) {
  await page.getByTestId('sdr-connect').getByRole('button', { name: PAIR_BUTTON }).click();
  await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-sdr-freq]')).toBeVisible();
}

// The header's language menu at desktop width (the phone's is in More), from
// whichever language the header names now.
async function switchLocaleFrom(page, from, label, path) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('banner').getByRole('button', { name: new RegExp(`: ${from}, [A-Z]{2}$`) }).click();
  await page.getByRole('banner').getByRole('link', { name: label }).click();
  await page.waitForURL(url => url.pathname === path);
  await expect(page.getByTestId('sdr-workspace')).toBeVisible();
}

// en → pl → de → it → en, each from the one before (the header names the current language).
const LOCALE_CYCLE = [
  { path: '/pl', label: 'Polski', from: 'English' },
  { path: '/de', label: 'Deutsch', from: 'Polski' },
  { path: '/it', label: 'Italiano', from: 'Deutsch' },
  { path: '/en', label: 'English', from: 'Italiano' },
];

// pairedKey of the fake's default Blog V4: vendor 0x0bda, product 0x2838, serial 00000001.
const STICK_KEY = '3034:10296:00000001';
const LONG_NAME = 'Regional broadcaster, northern relay, morning programme on 98.8';
// VFO A on the fake's RDS station (98.8 MHz, WFM) with a bookmark of a long
// name; B and C beside it in the capture, so their tabs carry no state word.
const RDS_PROFILE = JSON.stringify({
  sticks: {
    [STICK_KEY]: {
      vfos: [
        { freqHz: 98_800_000, mode: 'wfm', bandwidth: 200_000, stepHz: 100_000, squelch: 0, rdsRegion: 'europe' },
        { freqHz: 99_600_000, mode: 'wfm', bandwidth: 200_000, stepHz: 100_000, squelch: 0 },
        { freqHz: 98_400_000, mode: 'nfm', bandwidth: 12_500, stepHz: 12_500, squelch: 0 },
      ],
      activeVfoId: 'A',
    },
  },
  bookmarks: [{ id: 'bm-long', name: LONG_NAME, freqHz: 98_800_000, mode: 'wfm', showOnSpectrum: false }],
});

const radioView = page => ({
  freq: page.locator('[data-sdr-freq]'),
  spectrum: page.getByTestId('sdr-spectrum-section'),
  mode: page.getByTestId('sdr-phone-rows').getByRole('combobox', { name: /./ }).first(),
  actions: page.getByTestId('sdr-phone-rows').getByRole('group', { name: /actions$/ }),
  volume: page.getByTestId('sdr-phone-rows').getByRole('slider'),
  output: page.getByTestId('sdr-output-bar'),
});

/** Text cut without an ellipsis in the VFO section and the rows under the spectrum. */
async function cutTexts(page) {
  return [
    ...await clippedTexts(page, '[data-testid="sdr-tune-section"]'),
    ...await clippedTexts(page, '[data-testid="sdr-phone-rows"]'),
  ];
}

/**
 * The VFO tab row: nothing in it scrolls sideways, Add and Remove sit
 * side by side after the last tab, and the frequency field's ten digits and
 * its unit are on one line inside the card.
 */
async function tuneSectionProblems(page) {
  return page.getByTestId('sdr-tune-section').evaluate(section => {
    const out = [];
    const box = el => el.getBoundingClientRect();
    for (const el of section.querySelectorAll('*')) {
      const style = getComputedStyle(el);
      if (/(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1) out.push(`scrolls sideways: ${el.className}`);
    }
    const list = section.querySelector('[role="tablist"]');
    const tabs = [...list.querySelectorAll('[role="tab"]')];
    const buttons = [...section.querySelectorAll('[data-sdr-vfo-buttons] button')];
    if (buttons.length !== 2) out.push(`expected Add and Remove, found ${buttons.length} buttons`);
    else {
      const [a, r] = buttons.map(box);
      if (Math.abs(a.top - r.top) > 1) out.push('Add and Remove on different lines');
      if (r.left < a.right) out.push('Remove not after Add');
      const last = box(tabs.at(-1));
      if (a.top < last.top - 1 || (Math.abs(a.top - last.top) <= 1 && a.left < last.right)) out.push('Add before the last tab');
    }
    const card = box(section);
    for (const el of [...tabs, ...buttons]) {
      const b = box(el);
      if (b.left < card.left - 0.5 || b.right > card.right + 0.5) out.push(`outside the card: ${el.textContent.trim().slice(0, 30)}`);
    }
    const spin = section.querySelector('[data-sdr-freq]');
    const digits = [...spin.querySelectorAll('[data-digit]')];
    if (digits.length !== 10) out.push(`${digits.length} digits`);
    const tops = new Set(digits.map(d => Math.round(box(d).top)));
    if (tops.size !== 1) out.push(`digits on ${tops.size} lines`);
    const unit = [...section.querySelectorAll('span')].find(el => el.textContent === 'MHz');
    if (unit) {
      const u = box(unit);
      const s = box(spin);
      if (u.top > s.bottom || u.left < s.right - 0.5) out.push('the unit is not on the field\'s line');
      if (u.right > card.right + 0.5) out.push('the unit is outside the card');
    }
    return out;
  });
}

test.describe('RTL-SDR on a phone: the Radio view', () => {
  test('top to bottom: frequency, spectrum, Mode, the VFO actions, Volume, Output; DOM order the same', async ({ page, rtlsdr }) => {
    void rtlsdr; // the fixture installs the fake stick before the first load
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const view = radioView(page);
    await expect(page.getByTestId('sdr-tune-section')).toBeVisible();
    await expect(view.actions).toHaveAccessibleName('VFO A actions');
    await expect(view.volume).toHaveAccessibleName('Volume');
    await expect(view.mode).toHaveAccessibleName('Mode');
    const order = ['freq', 'spectrum', 'mode', 'actions', 'volume', 'output'];
    const tops = [];
    for (const key of order) tops.push((await view[key].boundingBox()).y);
    for (let i = 1; i < tops.length; i++) expect(tops[i], `${order[i]} under ${order[i - 1]}`).toBeGreaterThan(tops[i - 1]);
    const domOrder = await page.evaluate(selectors => {
      const els = selectors.map(sel => document.querySelector(sel));
      return els.slice(1).every((el, i) => els[i].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    }, [
      '[data-sdr-freq]',
      '[data-testid="sdr-spectrum-section"]',
      '[data-testid="sdr-phone-rows"] select',
      '[data-testid="sdr-phone-rows"] [role="group"][aria-label$="actions"]',
      '[data-testid="sdr-phone-rows"] input[type="range"]',
      '[data-testid="sdr-output-bar"]',
    ]);
    expect(domOrder).toBe(true);
    // 48 px on a touch screen: the selects, the VFO actions, the
    // volume row's mute, −/+ and Receiver settings, and the frequency field.
    const volumeRow = page.locator('[data-sdr-volume-row]');
    const targets = [
      ...await page.getByTestId('sdr-phone-rows').getByRole('combobox').all(),
      ...await view.actions.getByRole('button').all(),
      ...await volumeRow.getByRole('button').all(),
      view.freq,
    ];
    expect(await volumeRow.getByRole('button').count()).toBe(4); // mute, −, +, Receiver settings
    for (const control of targets) {
      const name = (await control.getAttribute('aria-label')) ?? (await control.innerText());
      expect((await control.boundingBox()).height, name).toBeGreaterThanOrEqual(47.5);
    }
    // The field's 48 px are the digits' too: a press at its top or bottom
    // edge lands on the digit above or below it (the tap halves, the swipe).
    await view.freq.evaluate(el => el.scrollIntoView({ block: 'center' }));
    const hits = await view.freq.evaluate(spin => {
      const box = spin.getBoundingClientRect();
      const digit = spin.querySelector('[data-digit="4"]').getBoundingClientRect();
      const x = digit.left + digit.width / 2;
      return [box.top + 2, box.bottom - 2].map(y => document.elementFromPoint(x, y)?.closest('[data-digit]')?.dataset.digit ?? null);
    });
    expect(hits).toEqual(['4', '4']);
  });

  test('a rotation keeps focus: the field and its half-typed entry stay, Mode finds Mode, Receiver settings hands over to the field', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const portrait = { width: 390, height: 844 };
    const landscape = { width: 844, height: 390 };
    const focusedName = () => page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return '<body>';
      return el.hasAttribute('data-sdr-freq') ? 'field' : (el.getAttribute('aria-label') ?? el.labels?.[0]?.textContent ?? el.textContent).trim();
    });

    const field = page.locator('[data-sdr-freq]');
    await field.focus();
    await page.keyboard.type('14');
    await expect(field).toHaveAttribute('aria-valuetext', '14');
    await page.setViewportSize(landscape);
    await expect.poll(focusedName).toBe('field');
    await expect(field).toHaveAttribute('aria-valuetext', '14');
    await page.keyboard.press('Escape');
    await page.setViewportSize(portrait);
    await expect.poll(focusedName).toBe('field');

    await page.getByTestId('sdr-phone-rows').getByRole('combobox', { name: 'Mode' }).focus();
    await page.setViewportSize(landscape);
    await expect.poll(focusedName).toBe('Mode');
    await page.setViewportSize(portrait);
    await expect.poll(focusedName).toBe('Mode');
    await expect(page.getByTestId('sdr-phone-rows').getByRole('combobox', { name: 'Mode' })).toBeFocused();

    await page.locator('[data-sdr-open-settings]').focus();
    await page.setViewportSize(landscape);
    await expect.poll(focusedName).toBe('field');
  });

  test('the Output bar\'s Signals tab lists the two carriers in view', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await openSignals(page);
    await expectSignal(page, 145_200_000);
    await expectSignal(page, 145_800_000);
  });

  test('Receiver settings opens the settings sheet; closing it puts focus back on the button', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const button = page.locator('[data-sdr-open-settings]');
    await expect(button).toHaveAccessibleName('Receiver settings');
    await button.click();
    const sheet = page.getByRole('dialog', { name: 'Receiver settings' });
    await expect(sheet).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(button).toBeFocused();
  });

  test('axe finds nothing on the Radio view', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await expect(page.getByRole('slider', { name: 'Volume' })).toBeVisible();
    expect(await axe.scan({ include: '[data-testid="sdr-center-column"]' })).toEqual([]);
  });
});

test.describe('RTL-SDR on a phone: the frequency on one line', () => {
  test('at 320 px the ten digits, the dots and "MHz" fit one line, at least 24 px tall', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    for (const width of [320, 360, 390]) {
      await page.setViewportSize({ width, height: 740 });
      await expect.poll(() => tuneSectionProblems(page), { message: `${width} px`, timeout: 3_000 }).toEqual([]);
      const size = await page.locator('[data-sdr-freq]').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
      expect(size, `${width} px`).toBeGreaterThanOrEqual(24);
      expect(size, `${width} px`).toBeLessThanOrEqual(44);
      await expectFits(page, width, 'page', `${width} px`);
    }
  });
});

// The Radio view's first screen at 390 × 844
// with one VFO holds the frequency, the spectrum, the Mode · Bandwidth ·
// Step row and the squelch row above the BottomBar, nothing scrolled; the
// volume row may sit below the fold, one scroll away. (The squelch row was
// a known defect until the phone spectrum came down to ~320 px.) A
// state word must not move what is below it: the tab's badge keeps the room
// of the words a pan or a zoom switches it to.
test.describe('RTL-SDR on a phone: the first screen', () => {
  test('390 × 844, one VFO: frequency, spectrum, Mode · Bandwidth · Step and the squelch row above the BottomBar; the volume row one scroll away', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/en');
    await pair(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    const bar = await page.getByRole('navigation', { name: 'Sections' }).boundingBox();
    const view = radioView(page);
    const rows = page.getByTestId('sdr-phone-rows');
    const above = async (name, locator) => {
      const b = await locator.boundingBox();
      expect(b.y + b.height, `${name} ends at ${Math.round(b.y + b.height)}, below the BottomBar at ${Math.round(bar.y)}`).toBeLessThanOrEqual(bar.y + 0.5);
    };
    await above('the frequency', view.freq);
    await above('the spectrum', view.spectrum);
    await above('Mode', rows.getByRole('combobox', { name: 'Mode' }));
    await above('Bandwidth', rows.getByRole('spinbutton', { name: 'Bandwidth (BW)' }));
    await above('Step', rows.getByRole('combobox', { name: 'Step' }));
    await above('the squelch row', rows.getByRole('group', { name: 'Squelch' }));
    // The volume row may sit below the fold (the phone's
    // own volume keys cover the common case); it is one scroll away.
    const volume = page.locator('[data-sdr-volume-row]');
    await volume.scrollIntoViewIfNeeded();
    const v = await volume.boundingBox();
    const barNow = await page.getByRole('navigation', { name: 'Sections' }).boundingBox();
    expect(v.y + v.height, 'the volume row scrolls into view above the BottomBar').toBeLessThanOrEqual(barNow.y + 0.5);
    expect(v.y).toBeGreaterThanOrEqual(0);
  });

  // The most common Android width and the iPhone mini's: the
  // same first screen, the spectrum's toolbar one row.
  for (const [width, height] of [[360, 800], [375, 812]]) {
    test(`${width} × ${height}, one VFO: frequency, spectrum, Mode · Bandwidth · Step and the squelch row above the BottomBar; the spectrum toolbar one row`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      test.setTimeout(60_000);
      await page.setViewportSize({ width, height });
      await page.goto('/en');
      await pair(page);
      await page.evaluate(() => window.scrollTo(0, 0));
      const bar = await page.getByRole('navigation', { name: 'Sections' }).boundingBox();
      const view = radioView(page);
      const rows = page.getByTestId('sdr-phone-rows');
      const above = async (name, locator) => {
        const b = await locator.boundingBox();
        expect(b.y + b.height, `${name} ends at ${Math.round(b.y + b.height)}, below the BottomBar at ${Math.round(bar.y)}`).toBeLessThanOrEqual(bar.y + 0.5);
      };
      for (const [name, locator] of [
        ['the frequency', view.freq],
        ['the spectrum', view.spectrum],
        ['Mode', rows.getByRole('combobox', { name: 'Mode' })],
        ['Bandwidth', rows.getByRole('spinbutton', { name: 'Bandwidth (BW)' })],
        ['Step', rows.getByRole('combobox', { name: 'Step' })],
      ]) await above(name, locator);
      const squelch = rows.getByRole('group', { name: 'Squelch' });
      await above('the squelch row', squelch);
      // Mode · Bandwidth · Step on one line, and the squelch row's three
      // parts on the next (at 328 px the selects used to
      // wrap, 56 px more, which put the squelch row under the BottomBar).
      const top = async locator => Math.round((await locator.boundingBox()).y);
      const selectTops = new Set(await Promise.all([
        rows.getByRole('combobox', { name: 'Mode' }),
        rows.getByRole('spinbutton', { name: 'Bandwidth (BW)' }),
        rows.getByRole('combobox', { name: 'Step' }),
      ].map(top)));
      expect(selectTops.size, 'Mode, Bandwidth and Step share one line').toBe(1);
      const squelchTops = new Set(await Promise.all([
        squelch.getByRole('button', { name: 'SQL: squelch on' }),
        squelch.getByRole('spinbutton', { name: 'Squelch' }),
        squelch.getByRole('button', { name: 'Auto' }),
      ].map(top)));
      expect(squelchTops.size, 'SQL, the readout and Auto share one line').toBe(1);
      const toolbar = await page.getByRole('toolbar', { name: 'Spectrum tools' }).boundingBox();
      expect(toolbar.height, 'the spectrum toolbar wrapped').toBeLessThanOrEqual(60);
    });
  }

  test('320 px: SQL, the readout and Auto share one line; Preset and the three actions share the next', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto('/en');
    await pair(page);
    const rows = page.getByTestId('sdr-phone-rows');
    const squelch = rows.getByRole('group', { name: 'Squelch' });
    const tops = async locators => Promise.all(locators.map(async l => Math.round((await l.boundingBox()).y)));
    const sq = await tops([
      squelch.getByRole('button', { name: 'SQL: squelch on' }),
      squelch.getByRole('spinbutton', { name: 'Squelch' }),
      squelch.getByRole('button', { name: 'Auto' }),
    ]);
    expect(new Set(sq).size, `tops ${sq}`).toBe(1);
    const actions = rows.getByRole('group', { name: 'VFO A actions' });
    const act = await tops([
      actions.getByRole('button', { name: /^Preset · / }),
      actions.getByRole('button', { name: 'Record', exact: true }),
      actions.getByRole('button', { name: 'Add bookmark' }),
      actions.getByRole('button', { name: 'Solo VFO A' }),
    ]);
    expect(new Set(act).size, `tops ${act}`).toBe(1);
    // 48 px on a touch screen: the toggle, − and +, the readout, Auto.
    for (const control of [
      squelch.getByRole('button', { name: 'SQL: squelch on' }),
      squelch.getByRole('button', { name: 'Squelch 1 dB lower' }),
      squelch.getByRole('spinbutton', { name: 'Squelch' }),
      squelch.getByRole('button', { name: 'Squelch 1 dB higher' }),
      squelch.getByRole('button', { name: 'Auto' }),
    ]) {
      const b = await control.boundingBox();
      expect(b.height, await control.getAttribute('aria-label')).toBeGreaterThanOrEqual(47.5);
    }
    for (const name of ['SQL: squelch on', 'Squelch 1 dB lower', 'Squelch 1 dB higher', 'Auto']) {
      expect((await squelch.getByRole('button', { name }).boundingBox()).width, name).toBeGreaterThanOrEqual(47.5);
    }
    // The readout is whole.
    expect(await squelch.getByRole('spinbutton').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  });

  test('a pinch that takes VFO A out of view changes the tab\'s word, not the section\'s height', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/en');
    await pair(page);
    const tune = page.getByTestId('sdr-tune-section');
    const height = async () => (await tune.boundingBox()).height;
    const before = await height();
    // Zoom in on the view's centre (the capture's, a quarter of the rate
    // off VFO A since pairing) until A leaves the view: the toolbar's
    // button does what a pinch does to the view (touch.spec.mjs pinches).
    const tab = tune.getByRole('tab', { selected: true });
    // In view: no state word (no "RX"), the name ends with the mode.
    await expect(tab).toHaveAccessibleName(/MHz, [A-Z]+$/);
    const zoomIn = page.getByRole('button', { name: /^Zoom in/ }).first();
    for (let i = 0; i < 3; i++) await zoomIn.click();
    await expect(tab).toHaveAccessibleName(/Out of view$/);
    expect(Math.abs((await height()) - before)).toBeLessThanOrEqual(0.5);
  });
});

test.describe('RTL-SDR on a phone: the Radio view fits', () => {
  test.use({ rtlsdrScenario: 'rds' });

  test('320, 360 and 390 px in en, pl, de and it, with three VFOs and with one, the RDS line and a long bookmark name showing', async ({ page, rtlsdr, storage, axe }) => {
    void rtlsdr;
    test.setTimeout(240_000);
    await storage.seed({ 'ats-mini-sdr-settings': RDS_PROFILE });
    await page.goto('/en');
    await pair(page);
    const tune = page.getByTestId('sdr-tune-section');
    await expect(tune.getByRole('tab')).toHaveCount(3);
    await expect(tune.getByText(LONG_NAME, { exact: true })).toBeVisible();
    await expect(tune.getByText(/^RADIO 98/)).toBeVisible({ timeout: 15_000 });
    await expect(tune.getByText(/Now playing/)).toBeVisible({ timeout: 15_000 });
    // The tablist wraps, Add and Remove after it (never a sideways scroller).
    await expect(tune.getByRole('button', { name: 'Add VFO' })).toBeVisible();
    await expect(tune.getByRole('button', { name: 'Remove VFO A' })).toBeVisible();
    expect(await axe.scan({ include: '[data-testid="sdr-tune-section"]' })).toEqual([]);

    let at = 3; // LOCALE_CYCLE index of English
    for (const count of [3, 1]) {
      if (count === 1) {
        await page.setViewportSize({ width: 390, height: 844 });
        for (const id of ['C', 'B']) {
          await tune.getByRole('tab', { name: new RegExp(`^VFO ${id},`) }).press('Delete');
        }
        // One VFO keeps its tab row: the one place to add or remove.
        await expect(tune.getByRole('tab')).toHaveCount(1);
        await expect(tune.getByRole('button', { name: 'Remove VFO A' })).toHaveAttribute('aria-disabled', 'true');
      }
      for (let i = 0; i < 4; i++) {
        for (const width of [320, 360, 390]) {
          const where = `${count} VFO(s), ${LOCALE_CYCLE[at].path}, ${width} px`;
          await expectFits(page, width, 'page', where);
          await expect.poll(() => cutTexts(page), { message: where, timeout: 3_000 }).toEqual([]);
          await expect.poll(() => tuneSectionProblems(page), { message: where, timeout: 3_000 }).toEqual([]);
          // Nothing of the rows under the spectrum sticks out of their own box
          // (the volume's value is the row's last item, flush with its edge).
          const spill = await page.getByTestId('sdr-phone-rows').evaluate(rows => {
            const edge = rows.getBoundingClientRect().right;
            return Math.max(...[...rows.querySelectorAll('*')].map(el => el.getBoundingClientRect().right)) - edge;
          });
          expect(spill, where).toBeLessThanOrEqual(0.5);
        }
        at = (at + 1) % 4;
        const next = LOCALE_CYCLE[at];
        await switchLocaleFrom(page, next.from, next.label, next.path);
        await expect(tune.getByText(/^RADIO 98/)).toBeVisible({ timeout: 15_000 });
      }
    }
  });
});

// On the phone the bandwidth field's − and + walk the
// mode's preset widths (the select's options, one tap away).
test.describe('RTL-SDR on a phone: the bandwidth field', () => {
  test('− and + step through the presets; the field shows the short width', async ({ page, rtlsdr }) => {
    void rtlsdr;
    await page.goto('/en');
    await pair(page);
    const rows = page.getByTestId('sdr-phone-rows');
    const bw = rows.getByRole('spinbutton', { name: 'Bandwidth (BW)' });
    await expect(bw).toHaveValue('12.5k');
    await rows.getByRole('button', { name: 'Wider bandwidth' }).tap();
    await expect(bw).toHaveAttribute('aria-valuenow', '25000');
    await rows.getByRole('button', { name: 'Narrower bandwidth' }).tap();
    await rows.getByRole('button', { name: 'Narrower bandwidth' }).tap();
    await expect(bw).toHaveAttribute('aria-valuenow', '8330');
    await expect(bw).toHaveValue('8.33k');
  });
});
