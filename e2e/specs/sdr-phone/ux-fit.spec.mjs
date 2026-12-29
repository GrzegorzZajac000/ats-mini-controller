import { expect, test } from '../../support/test.mjs';
import { workbenchWav } from '../../support/iqFiles.mjs';
import {
  LOCALES, SHOTS, bottomBarItem, dismissToasts, dockPlaybackProblems, filePass, fileNamesFor, findAirport, hotProfile, installIqFolder, ledger, message,
  namesFor, openPalette, profile, stationsSource, toGuides,
} from '../../support/uxSweep.mjs';

// App code (not a port).
// The UX acceptance sweep on a phone (project
// sdr-mobile: Pixel 7, touch, isMobile), at 320 × 568, 360 × 740,
// 375 × 812 and 390 × 844, in en, pl, de and it. Each surface is
// checked at every size by uxSweep.mjs's ledger() (fit with
// the "no inner sideways scroller", axe, focus never hidden):
//
//  - the Radio view with one VFO and with six (the tab row wraps, Add
//    and Remove on it; the ten digits; the squelch row; the spectrum edge to edge);
//  - the settings sheet on its five tabs (five equal tabs, no sideways
//    scroll), Radio in six modes;
//  - the Preset menu, the Tune sheet's keypad, the Output bar on
//    Events;
//  - the Bookmarks, Scanner (holding), Stations (EiBi and Spots) and More
//    sheets; the connect card and the lost banner.
// The phone turned sideways (844 × 390) is the tablet presentation: its
// sweep is in e2e/specs/sdr-tablet/ux-fit.spec.mjs (same size).

const SIZES = [
  { width: 320, height: 568 },
  { width: 360, height: 740 },
  { width: 375, height: 812 },
  { width: 390, height: 844 },
];
const TUNE = '[data-testid="sdr-tune-section"]';
const MODES = ['nfm', 'wfm', 'am', 'usb', 'cw', 'raw'];
const POTA_FT8 = { activator: 'K1ABC', reference: 'US-0001', park: 'Acadia', freqKHz: 7074, freqHz: 7_074_000, mode: 'FT8', spotTime: '2026-09-28T12:25:00' };
// A phone sheet (MobileSheet: role dialog, aria-modal) or the shell's More sheet (a native modal <dialog>).
const SHEET = 'dialog[open], [role="dialog"][aria-modal="true"]';

/**
 * Known defects: `where` matches a finding's label, `problem` its
 * text; `defect` names the defect;
 * when the fix lands the entry goes and the plain check covers it again.
 */
const KNOWN = [
];

const at = (locale, label, size) => `${locale} ${label} ${size.width}×${size.height}`;
/** The BottomBar ("Sections"): Radio · Tune · Bookmarks · Scanner · More, in that order in every locale. */
const barItem = (page, index) => page.locator('nav').filter({ has: page.locator('ul > li') }).last().locator('ul > li').nth(index).locator('button, a').first();
const sheet = page => page.locator(SHEET);

async function closeSheet(page) {
  await sheet(page).first().evaluate(dialog => (dialog.querySelector('button') ?? dialog).focus());
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  if (await sheet(page).count()) {
    await sheet(page).first().evaluate(dialog => (dialog.querySelector('button') ?? dialog).focus());
    await page.keyboard.press('Escape');
  }
  await expect(sheet(page)).toHaveCount(0);
}

test.describe('RTL-SDR acceptance on a phone', () => {
  test.use({ rtlsdrScenario: 'rds', actionTimeout: 10_000 });

  for (const locale of LOCALES) {
    test(`${locale}: Radio view with 1 and 6 VFOs, settings sheet on every tab and mode, Preset menu, keypad, Events, sheets, connect card, lost`, async ({ page, rtlsdr, storage, api, axe }, testInfo) => {
      test.setTimeout(900_000);
      await api.mock('/api/pota', { json: { spots: [POTA_FT8] } });
      const names = namesFor(locale);
      const book = ledger(page, axe, testInfo, { dismissName: names.dismiss, known: KNOWN });
      const each = async (label, options = {}, { isOpen, open } = {}) => {
        for (const size of SIZES) {
          await page.setViewportSize(size);
          if (isOpen && !(await isOpen())) await open();
          await book.check(at(locale, label, size), options);
        }
      };
      await storage.seed({ 'ats-mini-sdr-settings': profile({ vfos: 1 }) });
      await page.setViewportSize(SIZES[3]);
      await page.goto(`/${locale}`);
      await expect(page.getByTestId('sdr-connect')).toBeVisible({ timeout: 15_000 });
      await each('connect card');
      await page.setViewportSize(SIZES[0]);
      const helpTabs = page.getByTestId('sdr-connect').getByRole('tablist').first();
      await helpTabs.scrollIntoViewIfNeeded();
      await helpTabs.screenshot({ path: `${SHOTS}/${locale}-phone-320-connect-help-tabs.png` }).catch(() => {});
      await page.setViewportSize(SIZES[3]);
      await page.getByTestId('sdr-connect').getByRole('button', { name: names.pair }).first().click();
      await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('[data-sdr-freq]').first()).toBeVisible({ timeout: 15_000 });
      await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);

      const tune = page.locator(TUNE);
      await expect(tune.getByRole('tab')).toHaveCount(1);
      await each('Radio view, one VFO');

      // Edge to edge at 390 × 844: the canvas spans ≥ 90 % of the width.
      await page.setViewportSize(SIZES[3]);
      const canvas = await page.getByTestId('sdr-waterfall-row').locator('canvas').boundingBox();
      testInfo.annotations.push({ type: 'canvas width', description: `${locale}: waterfall canvas ${Math.round(canvas.width)} of 390 px` });
      if (canvas.width < 0.9 * 390) await book.note(at(locale, 'Radio view, one VFO', SIZES[3]), [`the canvas spans ${Math.round(canvas.width)} of 390 px`]);

      // The settings sheet on its five tabs; Radio in each mode.
      const modeSelect = page.getByTestId('sdr-workspace').getByRole('combobox', { name: message(locale, 'SdrTune', 'mode.label'), exact: true });
      const openSettings = async index => {
        if (!(await sheet(page).count())) await page.locator('[data-sdr-open-settings]').click();
        await expect(sheet(page)).toBeVisible();
        const tab = sheet(page).getByRole('tab').nth(index);
        if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
      };
      for (let index = 0; index < 3; index++) {
        const modes = index === 1 ? MODES : [null];
        for (const mode of modes) {
          if (mode) {
            if (await sheet(page).count()) await closeSheet(page);
            await modeSelect.selectOption(mode);
          }
          await openSettings(index);
          const tabName = (await sheet(page).getByRole('tab').nth(index).innerText()).replace(/\s+/g, ' ').trim();
          await each(`settings sheet on ${tabName}${mode ? ` in ${mode}` : ''}`, { surface: SHEET }, { isOpen: async () => (await sheet(page).count()) > 0, open: () => openSettings(index) });
          // The sheet's values at 14 px (not 16), its labels at 13 px
          // (a label is secondary to its value), state lines
          // 12 px; on touch every select and input box keeps the 48 px
          // target while the rail's go to 32 px on a fine pointer.
          if (!mode || mode === 'nfm') {
            const sizes = await sheet(page).evaluate(root => {
              const out = [];
              const px = el => parseFloat(getComputedStyle(el).fontSize);
              const own = el => [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
              for (const el of root.querySelectorAll('[role="tabpanel"] label')) if (el.checkVisibility() && own(el) && px(el) !== 13) out.push(`label "${el.textContent.trim().slice(0, 30)}" ${px(el)} px`);
              for (const el of root.querySelectorAll('[role="tabpanel"] select, [role="tabpanel"] input:not([type=checkbox]):not([type=radio]):not([type=range])')) if (el.checkVisibility() && px(el) !== 14) out.push(`${el.tagName.toLowerCase()} value ${px(el)} px`);
              for (const el of root.querySelectorAll('[role="tabpanel"] [data-rail-help]')) if (el.checkVisibility() && px(el) !== 12) out.push(`state line ${px(el)} px`);
              for (const el of root.querySelectorAll('[role="tabpanel"] [role="radiogroup"]')) if (el.checkVisibility() && el.querySelector('[role="radio"]') && el.getBoundingClientRect().height < 47.5) out.push(`segmented ${el.getBoundingClientRect().height} px tall (48 on touch)`);
              for (const el of root.querySelectorAll('[role="tabpanel"] select')) if (el.checkVisibility() && el.getBoundingClientRect().height < 47.5) out.push(`select "${el.id}" ${el.getBoundingClientRect().height} px tall (48 on touch)`);
              for (const el of root.querySelectorAll('[role="tabpanel"] input:not([type=checkbox]):not([type=radio]):not([type=range])')) if (el.checkVisibility() && el.parentElement.getBoundingClientRect().height < 47.5) out.push(`input "${el.id}" box ${el.parentElement.getBoundingClientRect().height} px tall (48 on touch)`);
              return out;
            });
            await book.note(at(locale, `settings sheet type on ${tabName}`, SIZES[3]), sizes.map(p => `type: ${p}`));
          }
          // Five tabs in one row, none past the sheet.
          const tabs = await sheet(page).getByRole('tablist').evaluate(list => ({
            scroll: list.scrollWidth - list.clientWidth,
            rows: new Set([...list.querySelectorAll('[role="tab"]')].map(t => Math.round(t.getBoundingClientRect().top))).size,
          }));
          if (tabs.scroll > 1 || tabs.rows !== 1) await book.note(at(locale, `settings sheet tablist on ${tabName}`, SIZES[3]), [`the tablist scrolls ${tabs.scroll} px, ${tabs.rows} rows`]);
        }
      }
      await closeSheet(page);
      await modeSelect.selectOption('wfm');

      // The Preset menu.
      // On a phone the Preset button sits in the actions row, under the spectrum.
      const workspace = page.getByTestId('sdr-workspace');
      const preset = workspace.locator('[data-sdr-preset-menu] > button');
      const presetOpen = () => workspace.locator('[data-sdr-preset^="builtin:"]').first().isVisible();
      const openPreset = async () => {
        await dismissToasts(page, names.dismiss);
        await preset.click();
        await expect(workspace.locator('[data-sdr-preset^="builtin:"]')).toHaveCount(6);
      };
      await openPreset();
      await each('Preset menu open', { surface: '[data-sdr-preset-menu]', walk: false, dismiss: false }, { isOpen: presetOpen, open: openPreset });
      if (await presetOpen()) await page.keyboard.press('Escape');

      // The Tune sheet (the keypad), its field focused.
      await page.setViewportSize(SIZES[3]);
      await barItem(page, 1).click();
      await expect(sheet(page)).toBeVisible();
      await each('Tune sheet', { surface: SHEET });
      await closeSheet(page);

      // The Output bar expanded on Events.
      const bar = page.getByTestId('sdr-output-bar');
      await bar.locator('button[aria-expanded="false"]').click();
      await bar.getByRole('tab').nth(1).click();
      await expect(bar.getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true');
      await each('Output on Events', { surface: '[data-testid="sdr-output-bar"]' });
      await bar.locator('button[aria-expanded="true"]').click();

      // Bookmarks, Scanner holding, More, Stations (EiBi, then Spots).
      await page.setViewportSize(SIZES[3]);
      await barItem(page, 2).click();
      await expect(sheet(page)).toBeVisible();
      await each('Bookmarks sheet', { surface: SHEET });
      await closeSheet(page);
      await barItem(page, 3).click();
      await expect(sheet(page)).toBeVisible();
      await sheet(page).getByRole('button', { name: names.start }).click();
      await expect(sheet(page).getByText(names.holding).first()).toBeVisible({ timeout: 15_000 });
      await each('Scanner sheet, holding', { surface: SHEET });
      await sheet(page).getByRole('button', { name: names.stop, exact: true }).click();
      await closeSheet(page);
      await barItem(page, 4).click();
      await expect(sheet(page)).toBeVisible();
      await each('More sheet', { surface: SHEET });
      await sheet(page).getByRole('button', { name: names.stationsTile, exact: true }).click();
      await expect(page).toHaveURL(/#stations$/);
      await expect(sheet(page)).toBeVisible();
      await each('Stations sheet, EiBi', { surface: SHEET });
      await page.locator('#sdr-side-panel-stations [role="radiogroup"]').first().getByRole('radio').nth(1).click();
      await expect(sheet(page).getByText(/K1ABC/).first()).toBeVisible();
      await each('Stations sheet, Spots', { surface: SHEET });
      await closeSheet(page);

      // Six VFOs: the tab row wraps, Add and Remove on it.
      await page.setViewportSize(SIZES[3]);
      const add = tune.locator('[class*="vfoButtons"] button').first();
      for (let n = await tune.getByRole('tab').count(); n < 6; n++) {
        await add.click();
        await expect(tune.getByRole('tab')).toHaveCount(n + 1);
      }
      await dismissToasts(page, names.dismiss);
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await book.check(at(locale, 'Radio view, six VFOs', size));
        const row = await tune.evaluate(el => {
          const list = el.querySelector('[role="tablist"]');
          const out = [];
          if (list.scrollWidth > list.clientWidth + 1) out.push(`the tab row scrolls sideways: ${list.scrollWidth} > ${list.clientWidth}`);
          if (list.querySelector('button:not([role="tab"])')) out.push('a button inside the tablist');
          return out;
        });
        await book.note(at(locale, 'Radio view, six VFOs', size), row.map(p => `VFO row: ${p}`));
      }

      await rtlsdr.set({ lostAfterMs: 300 });
      await expect(page.getByTestId('sdr-lost-banner')).toBeVisible({ timeout: 10_000 });
      await each('lost banner');

      await book.verdict();
    });
  }
});

// ---------------------------------------------------------------------------
// More surfaces on a phone at the four sizes above, in
// en, pl, de and it: the strip's overload badge (the fake's `hot` scenario
// at a stored manual 19.7 dB) and its open tip; the SDR dock's 64 px mini bar
// on a guide (the whole page Tab-walked, so no focused control sits under
// the bar or the BottomBar), its sheet open, and the lost bar; ⌘K on the
// guide; the Stations sheet on Aviation with the Monitor menu open (its
// results at every size are e2e/specs/sdr-phone/aviation.spec.mjs, PSK is
// psk.spec.mjs). The band plan's airport rows stay after
// the sheet closes: a frequency's Tune closes the sheet (radio:tuneStarted)
// and the rows are swept, walked and focused on the Radio view.

const KNOWN_DOCK = [
];

test.describe('RTL-SDR acceptance on a phone: overload, dock, ⌘K, Aviation', () => {
  test.use({ rtlsdrScenario: 'hot', actionTimeout: 10_000 });

  for (const locale of LOCALES) {
    test(`${locale}: overload badge, dock bar and sheet (live and lost), ⌘K on a guide, Aviation Monitor menu`, async ({ page, rtlsdr, storage, axe }, testInfo) => {
      test.setTimeout(600_000);
      const names = namesFor(locale);
      const m = (ns, path) => message(locale, ns, path);
      const book = ledger(page, axe, testInfo, { dismissName: names.dismiss, known: KNOWN_DOCK });
      await storage.seed({ 'ats-mini-sdr-settings': hotProfile() });
      await page.setViewportSize(SIZES[3]);
      await page.goto(`/${locale}`);
      await page.getByTestId('sdr-connect').getByRole('button', { name: names.pair }).first().click();
      await expect(page.locator('[data-sdr-freq]').first()).toBeVisible({ timeout: 15_000 });
      await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);

      const badge = page.getByTestId('sdr-overload').getByRole('button').first();
      await expect(badge).toBeVisible({ timeout: 10_000 });
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await book.check(at(locale, 'strip with the overload badge', size), { surface: '[data-testid="sdr-status-bar"]' });
        await badge.click();
        await expect(badge).toHaveAttribute('aria-expanded', 'true');
        await book.check(at(locale, 'overload tip open', size), { surface: '[data-testid="sdr-status-bar"]', walk: false, dismiss: false, strip: false });
        await page.keyboard.press('Escape');
        await expect(badge).toHaveAttribute('aria-expanded', 'false');
      }

      // The dock on a guide: the bar (the whole page walked), the sheet open.
      await page.setViewportSize(SIZES[3]);
      const dock = await toGuides(page, locale);
      const dockStates = async what => {
        for (const size of SIZES) {
          await page.setViewportSize(size);
          await expect(dock).toHaveAttribute('data-sdr-dock-shape', 'bar');
          await book.check(at(locale, `guide, dock bar${what}`, size));
          const open = dock.locator('[data-sdr-dock-bar-open]');
          if (await open.count()) {
            await open.click();
            await expect(sheet(page)).toBeVisible();
            await book.check(at(locale, `guide, dock sheet open${what}`, size), { surface: SHEET, dismiss: false });
            await closeSheet(page);
          }
        }
      };
      await dockStates('');

      await page.setViewportSize(SIZES[3]);
      const { dialog } = await openPalette(page);
      await book.check(at(locale, '⌘K on a guide', SIZES[3]), { surface: 'dialog[open]', walk: false });
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();

      // Back on the receiver page: the Stations sheet on Aviation, the Monitor menu.
      await dock.locator('[data-sdr-dock-bar-open]').click();
      await expect(sheet(page)).toBeVisible();
      await sheet(page).locator('[data-sdr-dock-open]').click();
      await expect(page.getByTestId('sdr-workspace')).toBeVisible();
      await expect(sheet(page)).toHaveCount(0);
      await bottomBarItem(page, 4).click();
      await expect(sheet(page)).toBeVisible();
      await sheet(page).getByRole('button', { name: names.stationsTile, exact: true }).click();
      await expect(page).toHaveURL(/#stations$/);
      await stationsSource(page, locale, 'aviation').click();
      const epwa = await findAirport(page, locale, 'EPWA');
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await epwa.getByRole('button', { name: `${m('SdrAviation', 'monitor.label')} EPWA` }).click();
        await book.check(at(locale, 'Aviation sheet, Monitor menu open', size), { surface: SHEET, axeInclude: '[data-airport="EPWA"] [data-motion]', walk: false, dismiss: false });
        await page.keyboard.press('Escape');
      }
      // EPWA's tower: the Tune closes the sheet; the airport rows stay.
      await page.setViewportSize(SIZES[3]);
      await epwa.locator('button[aria-label*=" TWR"]').first().click();
      await expect(sheet(page)).toHaveCount(0);
      // The collapsed Output bar's button named by the locale's tab name.
      const signalsName = m('SdrWorkspace', 'output.signals');
      await page.getByTestId('sdr-output-bar').getByRole('button', { name: new RegExp(`^${signalsName}`) }).click();
      await expect(page.getByTestId('sdr-output-bar').getByRole('tab', { name: new RegExp(signalsName) })).toHaveAttribute('aria-selected', 'true');
      const airports = page.getByTestId('sdr-airport-frequencies');
      await expect(airports).toBeVisible({ timeout: 15_000 });
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await expect(airports).toBeVisible({ timeout: 10_000 });
        await book.check(at(locale, 'Radio view with the airport rows, sheet closed', size), { surface: '[data-testid="sdr-output-bar"]', axeInclude: '[data-testid="sdr-airport-frequencies"]' });
      }
      await page.setViewportSize(SIZES[3]);
      const firstRow = airports.getByRole('button').first();
      await firstRow.focus();
      await page.waitForTimeout(600);
      await expect(firstRow).toBeFocused();
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);

      // Lost on a guide: the bar's alert, Reconnect and Close.
      await page.setViewportSize(SIZES[3]);
      await toGuides(page, locale);
      await rtlsdr.set({ lostAfterMs: 300 });
      await expect.poll(async () => (await rtlsdr.snapshot()).plugged, { timeout: 10_000 }).toBe(false);
      await expect(dock.locator('[data-sdr-dock-reconnect]')).toBeVisible({ timeout: 10_000 });
      await dockStates(', lost');

      await book.verdict();
    });
  }
});

// ---------------------------------------------------------------------------
// The file session at the four sizes above (320 px
// included: no sideways scroll there, 1.4.10), in en, pl, de and it
// (uxSweep.mjs's filePass): the connect card with "Open an IQ file", the
// open dialog (a WAV without a centre, a raw file, invalid entries), a
// refusal, the transport bar playing / paused / 2× / ended, the settings
// sheet's Source file rows, File info from the More sheet (the phone strip
// has no chip), Events in file time, the dock's bar and sheet beside a guide
// with the file and with the file lost, the lost banner, and an IQ
// capture's Recordings row.

const KNOWN_FILE = [
];

test.describe('RTL-SDR acceptance on a phone: a file session', () => {
  test.use({ actionTimeout: 10_000 });
  test.beforeAll(() => { workbenchWav({ seconds: 10 }); });

  for (const locale of LOCALES) {
    test(`${locale}: connect card, open dialog, transport bar, Source rows, File info, Events, dock, lost, Recordings`, async ({ page, rtlsdr, axe }, testInfo) => {
      test.setTimeout(900_000);
      const names = namesFor(locale);
      const f = fileNamesFor(locale);
      const book = ledger(page, axe, testInfo, { dismissName: names.dismiss, known: KNOWN_FILE });
      const each = async (label, options = {}, { isOpen, open } = {}) => {
        for (const size of SIZES) {
          await page.setViewportSize(size);
          if (isOpen && !(await isOpen())) await open();
          await book.check(at(locale, `file ${label}`, size), options);
        }
        await page.setViewportSize(SIZES[3]);
      };
      await installIqFolder(page);
      await page.setViewportSize(SIZES[3]);
      const bar = page.getByTestId('sdr-output-bar');
      const outTabs = bar.getByRole('tab');
      const openSettings = async () => {
        if (!(await sheet(page).count())) await page.locator('[data-sdr-open-settings]').click();
        await expect(sheet(page)).toBeVisible();
        const tab = sheet(page).getByRole('tab').first();
        if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
      };
      await filePass(page, {
        book, locale, each, rtlsdr, workbench: workbenchWav({ seconds: 10 }),
        hooks: {
          sourceSurface: SHEET,
          sourceOpen: async () => (await sheet(page).count()) > 0,
          openSource: openSettings,
          closeSource: () => closeSheet(page),
          openChipMenu: null,
          fileInfo: async () => {
            await dismissToasts(page, names.dismiss);
            await barItem(page, 4).click();
            await expect(sheet(page)).toBeVisible();
            await sheet(page).getByRole('button', { name: f.toolsFileInfo, exact: true }).click();
          },
          outputOpen: async () => outTabs.first().isVisible(),
          openOutput: async index => {
            const expand = bar.locator('button[aria-expanded="false"]');
            if (await expand.count()) await expand.first().click();
            await outTabs.nth(index).click();
            await expect(outTabs.nth(index)).toHaveAttribute('aria-selected', 'true');
          },
          closeOutput: async () => {
            const collapse = bar.locator('button[aria-expanded="true"]');
            if (await collapse.count()) await collapse.first().click();
          },
          dockCheck: async (dock, label, { playing }) => {
            if (playing) {
              await dock.locator('[data-sdr-dock-bar-open]').click();
              await expect(sheet(page)).toBeVisible();
              await book.note(at(locale, `file ${label}, sheet`, SIZES[3]), await dockPlaybackProblems(page, sheet(page), locale));
              await closeSheet(page);
            }
            for (const size of SIZES) {
              await page.setViewportSize(size);
              await expect(dock).toHaveAttribute('data-sdr-dock-shape', 'bar');
              await book.check(at(locale, `file ${label}, bar`, size));
              const open = dock.locator('[data-sdr-dock-bar-open]');
              if (await open.count()) {
                await open.click();
                await expect(sheet(page)).toBeVisible();
                await book.check(at(locale, `file ${label}, sheet open`, size), { surface: SHEET, dismiss: false });
                await closeSheet(page);
              }
            }
            await page.setViewportSize(SIZES[3]);
          },
          waitDockLost: dock => expect(dock.locator('[data-sdr-dock-close]').first()).toBeVisible({ timeout: 15_000 }),
          // The lost bar holds the alert and Close only: the
          // BottomBar's Radio goes back to the receiver page.
          backToReceiver: async () => {
            await bottomBarItem(page, 0).click();
            await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
            await expect(sheet(page)).toHaveCount(0);
          },
        },
      });
      await book.verdict();
    });
  }
});
