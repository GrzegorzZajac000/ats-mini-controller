import { expect, test } from '../../support/test.mjs';
import { workbenchWav } from '../../support/iqFiles.mjs';
import { startProbeDecoder } from '../../support/sdr.mjs';
import {
  LOCALES, dismissToasts, dockPlaybackProblems, escapeRe, filePass, fileNamesFor, findAirport, hotProfile, installIqFolder, ledger, message, namesFor,
  openPalette, openPsk, profile, stationsSource, toGuides,
} from '../../support/uxSweep.mjs';

// App code (not a port).
// The UX acceptance sweep in the tablet
// presentation (project sdr-tablet: touch), at 640 × 960, 834 × 1194,
// 1024 × 768, 1279 × 800 and a phone turned sideways (844 × 390), in en, pl,
// de and it. Each surface is checked at every size
// by uxSweep.mjs's ledger() (fit with the "no inner sideways scroller",
// axe, focus never hidden):
//
//  - the settings overlay on every section, Radio in six modes (rows hidden
//    per mode, the grid, the tips);
//  - the VFO bar with one VFO and with six (the tab row wraps, Add and
//    Remove after it), its squelch field and the Preset menu;
//  - the Output bar expanded on Events;
//  - the drawer on Bookmarks, Stations (EiBi and Spots) and Scanner;
//  - the connect card and the lost banner.

const SIZES = [
  { width: 640, height: 960 },
  { width: 834, height: 1194 },
  { width: 1024, height: 768 },
  { width: 1279, height: 800 },
  { width: 844, height: 390 },
];
const RAIL = '[data-testid="sdr-settings-rail"]';
const PANEL = '[data-testid="sdr-side-panel"]';
const STRIP = '[data-testid="sdr-settings-strip"]';
const TUNE = '[data-testid="sdr-tune-section"]';
// Display and Recording left the rail.
const SECTIONS = ['source', 'radio', 'audio'];
const MODES = ['nfm', 'wfm', 'am', 'usb', 'cw', 'raw'];
const POTA_FT8 = { activator: 'K1ABC', reference: 'US-0001', park: 'Acadia', freqKHz: 7074, freqHz: 7_074_000, mode: 'FT8', spotTime: '2026-09-28T12:25:00' };

/**
 * Known defects: `where` matches a finding's label, `problem` its
 * text; `defect` names the defect;
 * when the fix lands the entry goes and the plain check covers it again.
 */
const KNOWN = [
];

const at = (locale, label, size) => `${locale} ${label} ${size.width}×${size.height}`;

test.describe('RTL-SDR acceptance on a tablet', () => {
  test.use({ rtlsdrScenario: 'rds', actionTimeout: 10_000 });

  for (const locale of LOCALES) {
    test(`${locale}: overlay on every section and mode, VFO bar with 1 and 6 VFOs, Preset menu, squelch, Events, drawer, connect card, lost`, async ({ page, rtlsdr, storage, api, axe }, testInfo) => {
      test.setTimeout(900_000);
      await api.mock('/api/pota', { json: { spots: [POTA_FT8] } });
      const names = namesFor(locale);
      const book = ledger(page, axe, testInfo, { dismissName: names.dismiss, known: KNOWN });
      await storage.seed({ 'ats-mini-sdr-settings': profile({ vfos: 1 }) });
      await page.setViewportSize(SIZES[1]);
      await page.goto(`/${locale}`);
      await expect(page.getByTestId('sdr-connect')).toBeVisible({ timeout: 15_000 });
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await book.check(at(locale, 'connect card', size));
      }
      await page.setViewportSize(SIZES[1]);
      await page.getByTestId('sdr-connect').getByRole('button', { name: names.pair }).first().click();
      await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
      await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);
      await expect(page.getByTestId('sdr-status-bar')).toHaveAttribute('data-presentation', 'tablet');

      // The VFO bar with one VFO (on the page, its squelch field and Preset button included).
      const tune = page.locator(TUNE);
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await book.check(at(locale, 'workspace, one VFO', size));
      }

      // The split's dead band: at 834 px the zoom bar, the
      // split row and the waterfall follow each other with no empty band.
      // On touch the split is its own 44 px row (the target; the band
      // shrank from 61 px to exactly that row), so 44 px is the row itself.
      await page.setViewportSize(SIZES[1]);
      const band = await page.evaluate(() => {
        const zoom = document.querySelector('[data-sdr-spectrum] [role="scrollbar"]').getBoundingClientRect();
        const water = document.querySelector('[data-testid="sdr-waterfall-row"]').getBoundingClientRect();
        return Math.round(water.top - zoom.bottom);
      });
      testInfo.annotations.push({ type: 'split band', description: `${locale}: ${band} px from the zoom bar to the waterfall at 834 px` });
      if (band > 46) await book.note(at(locale, 'split row', SIZES[1]), [`${band} px between the zoom bar and the waterfall`]);

      // The settings overlay on every section; Radio in each mode.
      const rail = page.locator(RAIL);
      const openOverlay = async section => {
        await dismissToasts(page, names.dismiss);
        if (!(await rail.isVisible())) await page.locator(`${STRIP} [data-sdr-rail-section="${section}"]`).click();
        await expect(rail).toBeVisible();
        await expect(rail).toHaveAttribute('data-presentation', 'overlay');
        const trigger = rail.locator(`[data-sdr-rail-trigger="${section}"]`);
        if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
        await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      };
      const closeOverlay = async section => {
        if (await rail.isVisible()) {
          await rail.locator(`[data-sdr-rail-trigger="${section}"]`).focus();
          await page.keyboard.press('Escape');
        }
        await expect(rail).toBeHidden();
      };
      for (const section of SECTIONS) {
        const modes = section === 'radio' ? MODES : [null];
        for (const mode of modes) {
          if (mode) {
            await closeOverlay(section);
            await page.locator('#sdr-vfo-mode').selectOption(mode);
          }
          for (const size of SIZES) {
            await page.setViewportSize(size);
            await openOverlay(section);
            await book.check(at(locale, `settings overlay on ${section}${mode ? ` in ${mode}` : ''}`, size), { surface: RAIL, dismiss: false });
          }
          await closeOverlay(section);
        }
      }
      await page.locator('#sdr-vfo-mode').selectOption('wfm');

      // The Preset menu (the VFO bar's mode row).
      const preset = tune.locator('[data-sdr-preset-menu] > button');
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await dismissToasts(page, names.dismiss);
        await preset.click();
        await expect(tune.locator('[data-sdr-preset^="builtin:"]')).toHaveCount(6);
        await book.check(at(locale, 'Preset menu open', size), { surface: '[data-sdr-preset-menu]', walk: false, dismiss: false });
        await page.keyboard.press('Escape');
      }

      // Six VFOs: the tab row wraps, Add and Remove after it.
      const add = tune.locator('[class*="vfoButtons"] button').first();
      for (let n = await tune.getByRole('tab').count(); n < 6; n++) {
        await add.click();
        await expect(tune.getByRole('tab')).toHaveCount(n + 1);
      }
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await book.check(at(locale, 'VFO bar, six VFOs', size), { surface: TUNE });
        const row = await tune.evaluate(el => {
          const list = el.querySelector('[role="tablist"]');
          const group = el.querySelector('[class*="vfoButtons"]');
          const out = [];
          if (list.scrollWidth > list.clientWidth + 1) out.push(`the tab row scrolls sideways: ${list.scrollWidth} > ${list.clientWidth}`);
          if (!group || group.querySelectorAll('button').length !== 2) out.push('no Add + Remove pair');
          return out;
        });
        await book.note(at(locale, 'VFO bar, six VFOs', size), row.map(p => `VFO row: ${p}`));
      }

      // The Output bar on Events (open for good on a tablet).
      const bar = page.getByTestId('sdr-output-bar');
      await page.setViewportSize(SIZES[1]);
      await bar.getByRole('tab').nth(1).click();
      await expect(bar.getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true');
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await book.check(at(locale, 'Output on Events', size), { surface: '[data-testid="sdr-output-bar"]' });
      }

      // The drawer on each tab (Stations twice: EiBi, then Spots).
      const panel = page.locator(PANEL);
      const openDrawer = async index => {
        await dismissToasts(page, names.dismiss);
        if (!(await panel.isVisible())) await page.getByTestId('sdr-side-toggle').click();
        await expect(panel).toBeVisible();
        await expect(panel).toHaveAttribute('data-presentation', 'drawer');
        const tab = panel.getByRole('tab').nth(index);
        if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
      };
      for (const [index, what, before] of [
        [0, 'Bookmarks'],
        [1, 'Stations, EiBi'],
        [1, 'Stations, Spots', async () => {
          await page.locator('#sdr-side-panel-stations [role="radiogroup"]').first().getByRole('radio').nth(1).click();
          await expect(panel.getByText(/K1ABC/).first()).toBeVisible();
        }],
        [2, 'Scanner'],
      ]) {
        for (const size of SIZES) {
          await page.setViewportSize(size);
          await openDrawer(index);
          if (before && size === SIZES[0]) await before();
          await book.check(at(locale, `drawer on ${what}`, size), { surface: PANEL, dismiss: false });
        }
      }
      if (await panel.isVisible()) {
        await panel.getByRole('tab').first().focus();
        await page.keyboard.press('Escape');
      }

      await rtlsdr.set({ lostAfterMs: 300 });
      await expect(page.getByTestId('sdr-lost-banner')).toBeVisible({ timeout: 10_000 });
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await book.check(at(locale, 'lost banner', size));
      }

      await book.verdict();
    });
  }
});

// ---------------------------------------------------------------------------
// More surfaces in the tablet presentation, at the
// five sizes above, in en, pl, de and it: the strip's overload badge (the
// fake's `hot` scenario at a stored manual 19.7 dB) and its open tip, the
// SDR dock beside a guide as its 56 px rail and with its non-modal overlay
// open (live and lost), ⌘K on the guide, the drawer on Stations → Aviation
// (EPWA, the Monitor menu open), the Output bar's airport rows after tuning
// EPWA's tower, and Spots → PSK.

const DOCK = '#radio-dock';
// The airport-rows defect (focusing a row closed the drawer, took the rows
// away and dropped focus on <body>) is fixed: the
// labels belong to the last result and the switch, not to the drawer.
const KNOWN_DOCK = [
];

test.describe('RTL-SDR acceptance on a tablet: overload, dock, ⌘K, Aviation, PSK', () => {
  test.use({ rtlsdrScenario: 'hot', actionTimeout: 10_000 });

  for (const locale of LOCALES) {
    test(`${locale}: overload badge, dock rail and overlay (live and lost), ⌘K on a guide, Aviation with Monitor, airport rows, PSK`, async ({ page, rtlsdr, storage, api, axe }, testInfo) => {
      test.setTimeout(600_000);
      await api.mock('/api/pota', { json: { spots: [] } });
      await page.routeWebSocket(/pskreporter/, () => {});
      const names = namesFor(locale);
      const m = (ns, path) => message(locale, ns, path);
      const book = ledger(page, axe, testInfo, { dismissName: names.dismiss, known: KNOWN_DOCK });
      await storage.seed({ 'ats-mini-sdr-settings': hotProfile() });
      await page.setViewportSize(SIZES[1]);
      await page.goto(`/${locale}`);
      await page.getByTestId('sdr-connect').getByRole('button', { name: names.pair }).first().click();
      await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
      await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);

      const badge = page.getByTestId('sdr-overload').getByRole('button').first();
      await expect(badge).toBeVisible({ timeout: 10_000 });
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await expect(badge).toBeVisible();
        await book.check(at(locale, 'strip with the overload badge', size), { surface: '[data-testid="sdr-status-bar"]' });
      }
      await page.setViewportSize(SIZES[1]);
      await badge.click();
      await expect(badge).toHaveAttribute('aria-expanded', 'true');
      await book.check(at(locale, 'overload tip open', SIZES[1]), { surface: '[data-testid="sdr-status-bar"]', walk: false, dismiss: false, strip: false });
      await page.keyboard.press('Escape');

      // The dock beside a guide: the rail, then its overlay open.
      const dock = await toGuides(page, locale);
      const toggle = dock.getByRole('button', { name: m('SdrDock', 'toggle') }).first();
      const overlay = dock.getByTestId('sdr-dock-panel');
      const dockStates = async what => {
        for (const size of SIZES) {
          await page.setViewportSize(size);
          await expect(dock).toHaveAttribute('data-sdr-dock-shape', 'rail');
          await book.check(at(locale, `guide, dock rail${what}`, size), { surface: DOCK });
          await toggle.click();
          await expect(overlay).toBeVisible();
          await book.check(at(locale, `guide, dock overlay open${what}`, size), { surface: DOCK, dismiss: false });
          await page.keyboard.press('Escape');
          await expect(overlay).toBeHidden();
        }
      };
      await dockStates('');

      await page.setViewportSize(SIZES[1]);
      const { dialog } = await openPalette(page);
      await book.check(at(locale, '⌘K on a guide', SIZES[1]), { surface: 'dialog[open]', walk: false });
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();

      // Back to the receiver page through the overlay's footer link.
      await toggle.click();
      await overlay.locator('[data-sdr-dock-open]').click();
      await expect(page.getByTestId('sdr-workspace')).toBeVisible();

      // The drawer on Stations → Aviation, EPWA; the Monitor menu.
      const panel = page.getByTestId('sdr-side-panel');
      // The drawer is non-modal: the focus walk Tabbing out of it closes it,
      // so each step opens it again on Stations (Aviation's query and
      // the Stations source survive in module memory).
      const ensureDrawer = async () => {
        await dismissToasts(page, names.dismiss);
        if (!(await panel.isVisible())) await page.getByTestId('sdr-side-toggle').click();
        await expect(panel).toHaveAttribute('data-presentation', 'drawer');
        const tab = panel.getByRole('tab').nth(1);
        if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
      };
      await ensureDrawer();
      await stationsSource(page, locale, 'aviation').click();
      const epwa = await findAirport(page, locale, 'EPWA');
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await ensureDrawer();
        await book.check(at(locale, 'drawer on Aviation, EPWA', size), { surface: '[data-testid="sdr-side-panel"]' });
      }
      await page.setViewportSize(SIZES[1]);
      await ensureDrawer();
      await epwa.getByRole('button', { name: `${m('SdrAviation', 'monitor.label')} EPWA` }).click();
      await book.check(at(locale, 'Aviation, Monitor menu open', SIZES[1]), { surface: '[data-testid="sdr-side-panel"]', axeInclude: '[data-airport="EPWA"] [data-motion]', walk: false, dismiss: false });
      await page.keyboard.press('Escape');

      // EPWA's tower: the airport rows in the Output bar, labels on the spectrum.
      await ensureDrawer();
      await epwa.locator('button[aria-label*=" TWR"]').first().click();
      const airports = page.getByTestId('sdr-airport-frequencies');
      await expect(airports).toBeAttached({ timeout: 15_000 });
      // With the drawer open: fit and axe (a walk into the Output bar would
      // close the drawer; the closed case is walked below).
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await ensureDrawer();
        await expect(airports).toBeVisible({ timeout: 10_000 });
        await book.check(at(locale, 'Output with the airport rows, drawer open', size), { surface: '[data-testid="sdr-output-bar"]', axeInclude: '[data-testid="sdr-airport-frequencies"]', walk: false });
      }
      // The rows by keyboard: focus onto the first one (focus() is
      // what a Tab that reaches it does). The non-modal drawer closes, as
      // focus leaving it should; the rows and focus stay.
      await page.setViewportSize(SIZES[1]);
      await ensureDrawer();
      await expect(airports).toBeVisible({ timeout: 10_000 });
      const firstRow = airports.getByRole('button').first();
      await firstRow.focus();
      await page.waitForTimeout(600);
      await expect(panel).toBeHidden();
      await expect(airports).toBeVisible();
      await expect(firstRow).toBeFocused();
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
      // A real Tab from the row moves on, never to <body>.
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
      // The drawer closed: the rows are swept with the walk at every size.
      for (const size of SIZES) {
        await page.setViewportSize(size);
        if (await panel.isVisible()) await page.keyboard.press('Escape');
        await expect(panel).toBeHidden();
        await expect(airports).toBeVisible({ timeout: 10_000 });
        await book.check(at(locale, 'Output with the airport rows, drawer closed', size), { surface: '[data-testid="sdr-output-bar"]', axeInclude: '[data-testid="sdr-airport-frequencies"]' });
      }

      // Spots → PSK.
      await page.setViewportSize(SIZES[1]);
      await ensureDrawer();
      await openPsk(page, locale);
      await book.check(at(locale, 'drawer on Spots → PSK, prompt', SIZES[1]), { surface: '[data-testid="sdr-side-panel"]' });
      await ensureDrawer();
      await openPsk(page, locale, 'JO91');
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await ensureDrawer();
        await book.check(at(locale, 'drawer on Spots → PSK, JO91', size), { surface: '[data-testid="sdr-side-panel"]' });
      }
      if (await panel.isVisible()) {
        await panel.getByRole('tab').first().focus();
        await page.keyboard.press('Escape');
      }

      // Lost on a guide.
      await page.setViewportSize(SIZES[1]);
      await toGuides(page, locale);
      await rtlsdr.set({ lostAfterMs: 300 });
      await expect.poll(async () => (await rtlsdr.snapshot()).plugged, { timeout: 10_000 }).toBe(false);
      // The rail names the loss ("Disconnected. Last: …", SdrDock.rail.lost).
      await expect(dock.getByTestId('sdr-dock-rail')).toContainText(m('SdrDock', 'rail.lost').split('.')[0], { timeout: 10_000 });
      await dockStates(', lost');

      await book.verdict();
    });
  }
});

// ---------------------------------------------------------------------------
// The file session at the five sizes above, in en, pl,
// de and it (uxSweep.mjs's filePass): the connect card with "Open an IQ
// file", the open dialog (a WAV without a centre, a raw file, invalid
// entries), a refusal, the transport bar playing / paused / 2× / ended, the
// settings overlay's Source file rows, the chip menu and File info, Events
// in file time, the dock's rail and overlay beside a guide with the file and
// with the file lost, the lost banner, and an IQ capture's Recordings row.

const KNOWN_FILE = [
];

test.describe('RTL-SDR acceptance on a tablet: a file session', () => {
  test.use({ actionTimeout: 10_000 });
  test.beforeAll(() => { workbenchWav({ seconds: 10 }); });

  for (const locale of LOCALES) {
    test(`${locale}: connect card, open dialog, transport bar, Source rows, chip menu, File info, Events, dock, lost, Recordings`, async ({ page, rtlsdr, axe }, testInfo) => {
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
        await page.setViewportSize(SIZES[1]);
      };
      await installIqFolder(page);
      await page.setViewportSize(SIZES[1]);
      const rail = page.locator(RAIL);
      const trigger = rail.locator('[data-sdr-rail-trigger="source"]');
      const strip = page.getByTestId('sdr-status-bar');
      const chip = strip.getByRole('button', { name: new RegExp(`^${escapeRe(f.chipMenu)}`) });
      const outTabs = page.getByTestId('sdr-output-bar').getByRole('tab');
      const openChip = async () => {
        await dismissToasts(page, names.dismiss);
        if ((await chip.getAttribute('aria-expanded')) !== 'true') await chip.click();
        await expect(chip).toHaveAttribute('aria-expanded', 'true');
      };
      const toggleOf = dock => dock.getByRole('button', { name: message(locale, 'SdrDock', 'toggle') }).first();
      await filePass(page, {
        book, locale, each, rtlsdr, workbench: workbenchWav({ seconds: 10 }),
        hooks: {
          sourceSurface: RAIL,
          sourceOpen: async () => (await rail.isVisible()) && (await trigger.getAttribute('aria-expanded')) === 'true',
          openSource: async () => {
            await dismissToasts(page, names.dismiss);
            if (!(await rail.isVisible())) await page.locator(`${STRIP} [data-sdr-rail-section="source"]`).click();
            await expect(rail).toHaveAttribute('data-presentation', 'overlay');
            if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
            await expect(trigger).toHaveAttribute('aria-expanded', 'true');
          },
          closeSource: async () => {
            if (await rail.isVisible()) {
              await trigger.focus();
              await page.keyboard.press('Escape');
            }
            await expect(rail).toBeHidden();
          },
          chipMenuOpen: async () => (await chip.getAttribute('aria-expanded')) === 'true',
          openChipMenu: openChip,
          fileInfo: async () => {
            await openChip();
            await strip.getByRole('button', { name: f.fileInfo, exact: true }).click();
          },
          outputOpen: async () => true,
          openOutput: async index => {
            await outTabs.nth(index).click();
            await expect(outTabs.nth(index)).toHaveAttribute('aria-selected', 'true');
          },
          dockCheck: async (dock, label, { playing }) => {
            const overlay = dock.getByTestId('sdr-dock-panel');
            if (playing) {
              await toggleOf(dock).click();
              await expect(overlay).toBeVisible();
              await book.note(at(locale, `file ${label}, overlay`, SIZES[1]), await dockPlaybackProblems(page, overlay, locale));
              await page.keyboard.press('Escape');
              await expect(overlay).toBeHidden();
            }
            for (const size of SIZES) {
              await page.setViewportSize(size);
              await expect(dock).toHaveAttribute('data-sdr-dock-shape', 'rail');
              await book.check(at(locale, `file ${label}, rail`, size), { surface: DOCK });
              await toggleOf(dock).click();
              await expect(overlay).toBeVisible();
              await book.check(at(locale, `file ${label}, overlay open`, size), { surface: DOCK, dismiss: false });
              await page.keyboard.press('Escape');
              await expect(overlay).toBeHidden();
            }
            await page.setViewportSize(SIZES[1]);
          },
          waitDockLost: (dock, names5) => expect(dock.getByTestId('sdr-dock-rail')).toContainText(names5.dockLostFile.trim(), { timeout: 15_000 }),
          backToReceiver: async dock => {
            await toggleOf(dock).click();
            await dock.getByTestId('sdr-dock-panel').locator('[data-sdr-dock-open]').first().click();
            await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
          },
        },
      });
      await book.verdict();
    });
  }
});

// ---------------------------------------------------------------------------
// The decoders at 834 × 1194 in en, pl, de and it
// (the e2e build carries the probe decoders; the fake stick's
// `decoders` antenna): the Decoders tab empty and with its "Add decoder"
// menu open, the responsibility notice before the first start (the
// probe's), the probe's card in each of its four views, and both cards running.

const KNOWN_DECODERS = [
];

test.describe('RTL-SDR acceptance on a tablet: the decoders', () => {
  test.use({ rtlsdrScenario: 'decoders', actionTimeout: 10_000 });

  for (const locale of LOCALES) {
    test(`${locale}: Decoders tab, add menu, the notice, probe card in every view, two runs`, async ({ page, rtlsdr, axe }, testInfo) => {
      test.setTimeout(300_000);
      const names = namesFor(locale);
      const d = path => message(locale, 'SdrDecoders', path);
      const book = ledger(page, axe, testInfo, { dismissName: names.dismiss, known: KNOWN_DECODERS });
      const size = SIZES[1];
      await page.setViewportSize(size);
      await page.goto(`/${locale}`);
      await page.getByTestId('sdr-connect').getByRole('button', { name: names.pair }).first().click();
      await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
      await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);
      await expect(page.getByTestId('sdr-status-bar')).toHaveAttribute('data-presentation', 'tablet');

      const output = page.getByTestId('sdr-output-bar');
      const tab = output.getByRole('tab', { name: new RegExp(`^${escapeRe(d('tab'))}`) });
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await book.check(at(locale, 'Decoders tab, empty', size), { surface: '[data-testid="sdr-output-bar"]' });

      const add = output.getByRole('button', { name: new RegExp(`^${escapeRe(d('add'))}`) });
      await add.click();
      await expect(add).toHaveAttribute('aria-expanded', 'true');
      await book.check(at(locale, 'add menu', size), { surface: '[data-testid="sdr-output-bar"]', walk: false, dismiss: false });
      await page.keyboard.press('Escape');
      await expect(add).toHaveAttribute('aria-expanded', 'false');

      // The page's first decoder start asks for the responsibility notice.
      const notice = await startProbeDecoder(page, 'probe', 'active', { locale, notice: 'leave' });
      await book.check(at(locale, 'responsibility notice', size), { surface: 'dialog[open]', dismiss: false });
      await notice.getByRole('button', { name: d('notice.accept') }).click();
      await expect(notice).toBeHidden();
      const card = output.locator('[data-decoder-id="probe"]');
      await expect(card).toBeVisible();
      const views = card.getByRole('group', { name: d('card.view') });
      for (const view of ['list', 'table', 'image', 'map']) {
        await views.getByRole('button', { name: d(`card.views.${view}`), exact: true }).click();
        if (view === 'map') await expect(card.locator('canvas')).toBeVisible({ timeout: 10_000 });
        await book.check(at(locale, `probe card, ${view}`, size), { surface: '[data-decoder-id="probe"]' });
      }

      await startProbeDecoder(page, 'probeWorker', 'active', { locale, notice: 'none' });
      await expect(output.locator('[data-decoder-id="probeWorker"]')).toBeVisible();
      await book.check(at(locale, 'two runs', size), { surface: '[data-testid="sdr-output-bar"]' });
      await book.verdict();
    });
  }
});

// The real decoders at 834 × 1194 in en, pl, de and
// it, against the fake's `decoders` antenna: APRS on 144.800 MHz in
// each of its views, the tones card and the CTCSS badge on 145.500 MHz with
// "use as squelch tone", RTTY's settings form open on LSB, and AIS after a
// retune to 162 MHz in each of its views; the ledger's fit, axe and focus
// checks at each step.
const KNOWN_PACKET_TEXT = [
];

async function tuneTo(page, locale, mhz, mode) {
  const spin = page.locator('[data-sdr-freq]').first();
  await spin.focus();
  await page.keyboard.type(`${mhz}M`);
  await page.keyboard.press('Enter');
  await expect(spin).toHaveAttribute('aria-valuenow', String(Math.round(Number(mhz) * 1e6)));
  if (mode) await page.locator(TUNE).getByRole('combobox', { name: message(locale, 'SdrTune', 'mode.label'), exact: true }).selectOption(mode);
}

test.describe('RTL-SDR acceptance on a tablet: the real decoders', () => {
  test.use({ rtlsdrScenario: 'decoders', actionTimeout: 10_000 });

  for (const locale of LOCALES) {
    test(`${locale}: APRS, tones and its badge, RTTY settings, AIS, every view`, async ({ page, rtlsdr, axe }, testInfo) => {
      test.setTimeout(300_000);
      const names = namesFor(locale);
      const d = path => message(locale, 'SdrDecoders', path);
      const book = ledger(page, axe, testInfo, { dismissName: names.dismiss, known: KNOWN_PACKET_TEXT });
      const size = SIZES[1];
      await page.setViewportSize(size);
      await page.goto(`/${locale}`);
      await page.getByTestId('sdr-connect').getByRole('button', { name: names.pair }).first().click();
      await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
      await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);
      const output = page.getByTestId('sdr-output-bar');
      const viewsOf = card => card.getByRole('group', { name: d('card.view') });

      await tuneTo(page, locale, '144.8', 'nfm');
      const aprs = await startProbeDecoder(page, 'aprs', 'active', { locale });
      await expect(aprs.getByText(/^SP0ATS-9>APRS/).first()).toBeVisible({ timeout: 20_000 });
      for (const view of ['list', 'table', 'map']) {
        await viewsOf(aprs).getByRole('button', { name: d(`card.views.${view}`), exact: true }).click();
        if (view === 'map') await expect(aprs.locator('canvas')).toBeVisible({ timeout: 10_000 });
        await book.check(at(locale, `APRS card, ${view}`, size), { surface: '[data-decoder-id="aprs"]' });
      }
      await aprs.getByRole('button', { name: d('card.stopName').replace('{name}', d('names.aprs')) }).click();

      await tuneTo(page, locale, '145.5');
      const tones = await startProbeDecoder(page, 'tones', 'active', { locale });
      const badge = page.locator(TUNE).locator('[data-sdr-tone="ctcss"]');
      await expect(badge).toBeVisible({ timeout: 15_000 });
      await book.check(at(locale, 'tones card and CTCSS badge', size), { surface: '[data-testid="sdr-workspace"]' });
      await badge.getByRole('button', { name: message(locale, 'SdrWorkspace', 'tone.use') }).click();
      await expect(badge.getByRole('button', { name: message(locale, 'SdrWorkspace', 'tone.isSet') })).toHaveAttribute('aria-disabled', 'true');
      await book.check(at(locale, 'squelch tone set', size), { surface: TUNE });
      await tones.getByRole('button', { name: d('card.stopName').replace('{name}', d('names.tones')) }).click();

      await tuneTo(page, locale, '14.084', 'lsb');
      const rtty = await startProbeDecoder(page, 'rtty', 'active', { locale });
      const settings = rtty.locator('details');
      if (await settings.count()) {
        await settings.locator('summary').click();
        await book.check(at(locale, 'RTTY settings open', size), { surface: '[data-decoder-id="rtty"]' });
      }
      await rtty.getByRole('button', { name: d('card.stopName').replace('{name}', d('names.rtty')) }).click();

      await tuneTo(page, locale, '162', 'nfm');
      const ais = await startProbeDecoder(page, 'ais', 'active', { locale });
      await expect(ais.getByRole('row', { name: /211234560/ })).toBeVisible({ timeout: 20_000 });
      for (const view of ['table', 'map', 'list']) {
        await viewsOf(ais).getByRole('button', { name: d(`card.views.${view}`), exact: true }).click();
        if (view === 'map') await expect(ais.locator('canvas')).toBeVisible({ timeout: 10_000 });
        await book.check(at(locale, `AIS card, ${view}`, size), { surface: '[data-decoder-id="ais"]' });
      }
      await expect(output.locator('[data-decoder-id]')).toHaveCount(1);
      await book.verdict();
    });
  }
});

// The aviation and paging decoders at 834 × 1194 in
// en, pl, de and it, against the fake's `decoders` antenna: ADS-B on
// 1090 MHz (the capture centred there: 2.4 MS/s, a VFO 600 kHz above it, so
// the follow-recentre puts the centre on 1090.000 MHz) in each of its views,
// the responsibility notice before it (the page's first decoder start),
// then POCSAG on 439.9875 MHz (with its export menu) and ACARS on 131.725 MHz; the ledger's fit, axe and focus
// checks at each step.
// The fifteen-column ADS-B table once scrolled sideways in the 662 px
// card; it now takes the card layout below 60rem for 12 or more
// columns: the ledger holds no known defect, so any finding fails.
const KNOWN_ADSB = [];

test.describe('RTL-SDR acceptance on a tablet: ADS-B, POCSAG, ACARS', () => {
  test.use({ rtlsdrScenario: 'decoders', actionTimeout: 10_000 });

  for (const locale of LOCALES) {
    test(`${locale}: the notice, ADS-B in every view, POCSAG and ACARS cards`, async ({ page, rtlsdr, axe }, testInfo) => {
      test.setTimeout(300_000);
      const names = namesFor(locale);
      const d = path => message(locale, 'SdrDecoders', path);
      const book = ledger(page, axe, testInfo, { dismissName: names.dismiss, known: KNOWN_ADSB });
      const size = SIZES[1];
      await page.setViewportSize(size);
      await page.goto(`/${locale}`);
      const connect = page.getByTestId('sdr-connect');
      await connect.getByLabel(message(locale, 'SdrConnect', 'sampleRate'), { exact: true }).selectOption('2400000');
      await connect.getByRole('button', { name: names.pair }).first().click();
      await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
      await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);
      const viewsOf = card => card.getByRole('group', { name: d('card.view') });
      const stop = (card, id) => card.getByRole('button', { name: d('card.stopName').replace('{name}', d(`names.${id}`)) }).click();

      await tuneTo(page, locale, '1090.6');
      await rtlsdr.expectCentre(1_090_000_000);
      // The page's first decoder start (ADS-B) asks for the responsibility notice.
      const notice = await startProbeDecoder(page, 'adsb', 'active', { locale, notice: 'leave' });
      await book.check(at(locale, 'responsibility notice', size), { surface: 'dialog[open]' });
      await notice.getByRole('button', { name: d('notice.accept') }).click();
      const adsb = page.getByTestId('sdr-output-bar').locator('[data-decoder-id="adsb"]');
      await expect(adsb).toHaveAttribute('data-runs-in', 'worker');
      await expect(adsb.getByText('LOT123').first()).toBeVisible({ timeout: 20_000 });
      for (const view of ['table', 'map', 'list']) {
        await viewsOf(adsb).getByRole('button', { name: d(`card.views.${view}`), exact: true }).click();
        if (view === 'map') await expect(adsb.locator('canvas')).toBeVisible({ timeout: 10_000 });
        await book.check(at(locale, `ADS-B card, ${view}`, size), { surface: '[data-decoder-id="adsb"]' });
      }
      await stop(adsb, 'adsb');

      await tuneTo(page, locale, '439.9875', 'nfm');
      const pocsag = await startProbeDecoder(page, 'pocsag', 'active', { locale, notice: 'none' });
      await expect(pocsag.getByText('DAPNET TEST 1200').first()).toBeVisible({ timeout: 25_000 });
      // An export menu like any decoder's.
      await expect(pocsag.getByRole('button', { name: new RegExp(`^${escapeRe(message(locale, 'SdrDecoderViews', 'export.label'))}`) })).toBeVisible();
      await book.check(at(locale, 'POCSAG card', size), { surface: '[data-decoder-id="pocsag"]' });
      await stop(pocsag, 'pocsag');

      await tuneTo(page, locale, '131.725', 'am');
      const acars = await startProbeDecoder(page, 'acars', 'active', { locale, notice: 'none' });
      await expect(acars.getByText(/FUEL 12\.4 ETA 1432/).first()).toBeVisible({ timeout: 20_000 });
      await book.check(at(locale, 'ACARS card', size), { surface: '[data-decoder-id="acars"]' });
      await book.verdict();
    });
  }
});

// DAB+ and DTMF at 834 × 1194 in en, pl, de and it,
// against the fake's `decodersDab` antenna (DAB+ on block 5A, played only
// at 2.048 MS/s; DTMF on 145.500 MHz): the DAB+ station table, the row's
// Listen and the Now playing view (after the responsibility notice), then
// the DTMF card with its burst row; the ledger's fit, axe and focus checks at each step.
const KNOWN_DAB = [];

test.describe('RTL-SDR acceptance on a tablet: DAB+ and DTMF', () => {
  test.use({ rtlsdrScenario: 'decodersDab', actionTimeout: 10_000 });

  for (const locale of LOCALES) {
    test(`${locale}: the notice, the DAB+ table, Listen and Now playing, the DTMF card`, async ({ page, rtlsdr, axe }, testInfo) => {
      test.setTimeout(300_000);
      const names = namesFor(locale);
      const d = path => message(locale, 'SdrDecoders', path);
      const book = ledger(page, axe, testInfo, { dismissName: names.dismiss, known: KNOWN_DAB });
      const size = SIZES[1];
      await page.setViewportSize(size);
      await page.goto(`/${locale}`);
      const connect = page.getByTestId('sdr-connect');
      await connect.getByLabel(message(locale, 'SdrConnect', 'sampleRate'), { exact: true }).selectOption('2048000');
      await connect.getByRole('button', { name: names.pair }).first().click();
      await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
      await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);
      const viewsOf = card => card.getByRole('group', { name: d('card.view') });
      const stop = (card, id) => card.getByRole('button', { name: d('card.stopName').replace('{name}', d(`names.${id}`)) }).click();

      // The capture on block 5A: a VFO 512 kHz above it, then back on it.
      await tuneTo(page, locale, '174.928');
      await tuneTo(page, locale, '175.44');
      await rtlsdr.expectCentre(174_928_000);
      await tuneTo(page, locale, '174.928');
      // The page's first decoder start (DAB+) asks for the responsibility notice.
      const notice = await startProbeDecoder(page, 'dab', 'active', { locale, notice: 'leave' });
      await book.check(at(locale, 'responsibility notice', size), { surface: 'dialog[open]', dismiss: false });
      await notice.getByRole('button', { name: d('notice.accept') }).click();
      const dab = page.getByTestId('sdr-output-bar').locator('[data-decoder-id="dab"]');
      await expect(dab).toHaveAttribute('data-runs-in', 'worker');
      for (const label of ['ATS ONE', 'ATS TWO', 'ATS LOCK']) await expect(dab.getByText(label, { exact: true }).first()).toBeVisible({ timeout: 30_000 });
      await book.check(at(locale, 'DAB+ table', size), { surface: '[data-decoder-id="dab"]' });
      const listen = message(locale, 'SdrDecoderDab', 'listen');
      const action = message(locale, 'SdrDecoderViews', 'table.rowAction').replace('{action}', listen).replace('{row}', 'ATS ONE');
      const press = dab.getByRole('button', { name: action, exact: true });
      await press.click();
      await expect(press).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 });
      await book.check(at(locale, 'DAB+ listening', size), { surface: '[data-decoder-id="dab"]' });
      await viewsOf(dab).getByRole('button', { name: d('card.views.audio'), exact: true }).click();
      await expect(dab.getByText('Tone 987.5 Hz').first()).toBeVisible({ timeout: 20_000 });
      await book.check(at(locale, 'DAB+ Now playing', size), { surface: '[data-decoder-id="dab"]' });
      await stop(dab, 'dab');

      // DTMF: back to 2 m, no second notice, the burst row.
      await tuneTo(page, locale, '145.5', 'nfm');
      const dtmf = await startProbeDecoder(page, 'dtmf', 'active', { locale, notice: 'none' });
      await expect(dtmf.getByText('123A456B789C*0#D', { exact: true }).first()).toBeVisible({ timeout: 25_000 });
      await book.check(at(locale, 'DTMF card', size), { surface: '[data-decoder-id="dtmf"]' });
      await book.verdict();
    });
  }
});

// Meteor-M LRPT at 834 × 1194 in en, pl, de and it,
// against the fake's `decodersMeteor` antenna (the LRPT loop on 137.900 MHz,
// played at 1.8 MS/s): the picture with its state line and composites, then
// the Passes view (the locator, the TLE form, the pass table from the
// fixture TLE under a clock installed at its epoch + 1 min); the ledger's
// fit, axe and focus checks at each step. Nothing asks CelesTrak.
const KNOWN_METEOR = [];
const METEOR_SAT = Object.freeze({
  name: 'METEOR-LIKE SSO',
  // tests/unit/helpers/sgp4Fixtures.js TLES.meteorLike (synthetic, catalogue 99101).
  line1: '1 99101U 26001A   26302.50000000  .00000021  00000+0  29000-4 0  9994',
  line2: '2 99101  98.7100 340.1234 0004321 120.5000 239.6000 14.23870000 10008',
  epochMs: 1_793_275_200_000,
});

test.describe('RTL-SDR acceptance on a tablet: Meteor-M LRPT', () => {
  test.use({ rtlsdrScenario: 'decodersMeteor', actionTimeout: 10_000 });

  for (const locale of LOCALES) {
    test(`${locale}: the Meteor-M picture, its composites, and the Passes view`, async ({ page, rtlsdr, axe }, testInfo) => {
      test.setTimeout(300_000);
      const names = namesFor(locale);
      const d = path => message(locale, 'SdrDecoders', path);
      const m = path => message(locale, 'SdrDecoderMeteor', path);
      const book = ledger(page, axe, testInfo, { dismissName: names.dismiss, known: KNOWN_METEOR });
      const size = SIZES[1];
      const celestrak = [];
      await page.route('https://celestrak.org/**', route => {
        celestrak.push(route.request().url());
        return route.abort();
      });
      await page.clock.install({ time: METEOR_SAT.epochMs + 60_000 });
      await page.setViewportSize(size);
      await page.goto(`/${locale}`);
      const connect = page.getByTestId('sdr-connect');
      await connect.getByLabel(message(locale, 'SdrConnect', 'sampleRate'), { exact: true }).selectOption('1800000');
      await connect.getByRole('button', { name: names.pair }).first().click();
      await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
      await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);
      await tuneTo(page, locale, '137.9');
      const card = await startProbeDecoder(page, 'meteor', 'active', { locale });
      await expect(card).toHaveAttribute('data-runs-in', 'worker');
      await expect(card.getByText(new RegExp(`^${m('status.decoding')} · `))).toBeVisible({ timeout: 30_000 });
      await book.check(at(locale, 'Meteor picture', size), { surface: '[data-decoder-id="meteor"]' });
      const rgb = card.getByRole('group', { name: m('composite.label') }).getByRole('button', { name: m('composite.rgb'), exact: true });
      await rgb.click();
      await expect(rgb).toHaveAttribute('aria-pressed', 'true');
      await book.check(at(locale, 'Meteor RGB', size), { surface: '[data-decoder-id="meteor"]' });

      await card.getByRole('group', { name: d('card.view') }).getByRole('button', { name: d('card.views.passes'), exact: true }).click();
      await book.check(at(locale, 'Meteor passes, empty', size), { surface: '[data-decoder-id="meteor"]' });
      await card.getByRole('textbox', { name: message(locale, 'SdrDecoderViews', 'map.locatorLabel') }).fill('KO02md');
      await card.getByRole('button', { name: message(locale, 'SdrDecoderViews', 'map.locatorSave') }).click();
      await card.getByRole('textbox', { name: m('passes.tleLabel') }).fill(`${METEOR_SAT.name}\n${METEOR_SAT.line1}\n${METEOR_SAT.line2}`);
      await card.getByRole('button', { name: m('passes.save') }).click();
      const table = card.getByRole('table', { name: d('names.meteor') });
      await expect(table.getByText(METEOR_SAT.name).first()).toBeVisible({ timeout: 20_000 });
      await expect(table.getByText(m('passState.next'), { exact: true }).first()).toBeVisible();
      await book.check(at(locale, 'Meteor pass table', size), { surface: '[data-decoder-id="meteor"]' });
      expect(celestrak).toEqual([]);
      await book.verdict();
    });
  }
});

// The navaid, beacon and packet decoders at 834 ×
// 1194 in en, pl, de and it, against the fake's `decodersBeacons` antenna: VOR
// on 113.400 MHz (the table, then the map with a locator set), the 406 MHz
// beacons (messages and table), the 121.5 MHz ELT tone and G3RUH packets on
// 435.000 MHz; the ledger's fit, axe and focus checks at each step.
// (Selcall and NCDXF, which needs the clock: desktop specs.)
const KNOWN_BEACONS = [];

test.describe('RTL-SDR acceptance on a tablet: navaids, beacons and packets', () => {
  test.use({ rtlsdrScenario: 'decodersBeacons', actionTimeout: 10_000 });

  for (const locale of LOCALES) {
    test(`${locale}: VOR, the 406 MHz beacons, the ELT tone and G3RUH packets`, async ({ page, rtlsdr, axe }, testInfo) => {
      test.setTimeout(300_000);
      const names = namesFor(locale);
      const d = path => message(locale, 'SdrDecoders', path);
      const book = ledger(page, axe, testInfo, { dismissName: names.dismiss, known: KNOWN_BEACONS });
      const size = SIZES[1];
      await page.setViewportSize(size);
      await page.goto(`/${locale}`);
      await page.getByTestId('sdr-connect').getByRole('button', { name: names.pair }).first().click();
      await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
      await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);
      const viewsOf = card => card.getByRole('group', { name: d('card.view') });
      const stop = (card, id) => card.getByRole('button', { name: d('card.stopName').replace('{name}', d(`names.${id}`)) }).click();

      await tuneTo(page, locale, '113.4', 'am');
      const vor = await startProbeDecoder(page, 'vor', 'active', { locale });
      await expect(vor.getByRole('row', { name: /OKE/ })).toBeVisible({ timeout: 60_000 });
      await book.check(at(locale, 'VOR table', size), { surface: '[data-decoder-id="vor"]' });
      await viewsOf(vor).getByRole('button', { name: d('card.views.map'), exact: true }).click();
      await vor.getByRole('textbox', { name: message(locale, 'SdrDecoderViews', 'map.locatorLabel') }).fill('KO02md');
      await vor.getByRole('button', { name: message(locale, 'SdrDecoderViews', 'map.locatorSave') }).click();
      await expect(vor.locator('canvas')).toBeVisible({ timeout: 15_000 });
      await book.check(at(locale, 'VOR map with a locator', size), { surface: '[data-decoder-id="vor"]' });
      await stop(vor, 'vor');

      await tuneTo(page, locale, '406.05', 'nfm');
      const sarsat = await startProbeDecoder(page, 'sarsat', 'active', { locale });
      await expect(sarsat.getByText(/20A401579AFFBFF/).first()).toBeVisible({ timeout: 60_000 });
      for (const view of ['list', 'table']) {
        await viewsOf(sarsat).getByRole('button', { name: d(`card.views.${view}`), exact: true }).click();
        await book.check(at(locale, `406 MHz, ${view}`, size), { surface: '[data-decoder-id="sarsat"]' });
      }
      await stop(sarsat, 'sarsat');

      await tuneTo(page, locale, '121.5', 'am');
      const elt = await startProbeDecoder(page, 'elt', 'active', { locale });
      await expect(elt.getByText(message(locale, 'SdrDecoderElt', 'detected')).first()).toBeVisible({ timeout: 45_000 });
      await book.check(at(locale, 'ELT tone', size), { surface: '[data-decoder-id="elt"]' });
      await stop(elt, 'elt');

      await tuneTo(page, locale, '435', 'nfm');
      const packet = await startProbeDecoder(page, 'packet9600', 'active', { locale });
      await expect(packet.getByText(/ATS Mini fake 9600 baud one/).first()).toBeVisible({ timeout: 45_000 });
      await book.check(at(locale, 'G3RUH packets', size), { surface: '[data-decoder-id="packet9600"]' });
      await book.verdict();
    });
  }
});

// The DMR and Mode A/C cards at 834 × 1194 in en,
// pl, de and it, against the fake's `decodersDmrModeAc` antenna: DMR on
// 438.500 MHz (the list with the live call, then the table; the page's
// first decoder start, so the notice is accepted up front) and ADS-B with the Mode A/C replies on
// 1090 MHz (the messages, then the table); the ledger's fit, axe and focus
// checks at each step.
const KNOWN_DMR_MODEAC = [];

test.describe('RTL-SDR acceptance on a tablet: DMR and Mode A/C', () => {
  test.use({ rtlsdrScenario: 'decodersDmrModeAc', actionTimeout: 10_000 });

  for (const locale of LOCALES) {
    test(`${locale}: DMR calls and ADS-B with Mode A/C replies`, async ({ page, rtlsdr, axe }, testInfo) => {
      test.setTimeout(300_000);
      const names = namesFor(locale);
      const d = path => message(locale, 'SdrDecoders', path);
      const book = ledger(page, axe, testInfo, { dismissName: names.dismiss, known: KNOWN_DMR_MODEAC });
      const size = SIZES[1];
      await page.setViewportSize(size);
      await page.goto(`/${locale}`);
      // 2.4 MS/s like every other SDR spec: the capture-centre geometry
      // (VFO 600 kHz above 1090) is validated at this rate.
      await page.getByTestId('sdr-connect').getByLabel(message(locale, 'SdrConnect', 'sampleRate'), { exact: true }).selectOption('2400000');
      await page.getByTestId('sdr-connect').getByRole('button', { name: names.pair }).first().click();
      await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
      await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);
      const viewsOf = card => card.getByRole('group', { name: d('card.view') });
      const stop = (card, id) => card.getByRole('button', { name: d('card.stopName').replace('{name}', d(`names.${id}`)) }).click();

      await tuneTo(page, locale, '438.5', 'nfm');
      const dmr = await startProbeDecoder(page, 'dmr', 'active', { locale, notice: 'accept' });
      // The full row text: the bare IDs also match the colour-code select's
      // concatenated options (Any,0..15) in the collapsed Settings.
      // The row text is translated (SdrDecoderDmr.rows.callGroup).
      const groupCall = message(locale, 'SdrDecoderDmr', 'rows.callGroup').replace('{dst}', '9').replace('{src}', '1234567');
      await expect(dmr.getByText(groupCall).first()).toBeVisible({ timeout: 60_000 });
      await book.check(at(locale, 'DMR calls', size), { surface: '[data-decoder-id="dmr"]' });
      await viewsOf(dmr).getByRole('button', { name: d('card.views.table'), exact: true }).click();
      await book.check(at(locale, 'DMR table', size), { surface: '[data-decoder-id="dmr"]' });
      await stop(dmr, 'dmr');

      // ADS-B lives on the 1090 MHz capture: VFO A 600 kHz
      // above it centres the capture on exactly 1090.000 MHz.
      await tuneTo(page, locale, '1090.6');
      await rtlsdr.expectCentre(1_090_000_000);
      const adsb = await startProbeDecoder(page, 'adsb', 'active', { locale });
      // The setting lives in the card's collapsed Settings: expand first.
      await adsb.locator('summary').click();
      await adsb.getByRole('checkbox', { name: message(locale, 'SdrDecoderAdsb', 'settings.modeAC') }).check();
      await viewsOf(adsb).getByRole('button', { name: d('card.views.list'), exact: true }).click();
      await expect(adsb.getByText(/1234/).first()).toBeVisible({ timeout: 60_000 });
      await book.check(at(locale, 'Mode A/C messages', size), { surface: '[data-decoder-id="adsb"]' });
      await viewsOf(adsb).getByRole('button', { name: d('card.views.table'), exact: true }).click();
      await book.check(at(locale, 'ADS-B table with Mode A/C on', size), { surface: '[data-decoder-id="adsb"]' });
      await stop(adsb, 'adsb');
      await book.verdict();
    });
  }
});
