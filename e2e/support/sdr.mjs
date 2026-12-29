import { readFileSync } from 'node:fs';
import { expect, test } from './test.mjs';

// Shared helpers of the RTL-SDR specs (e2e/specs/sdr/*), run against the fake stick.

// The connect card's way to the browser's USB picker: "Choose
// your receiver" with no stick granted, "Pair another receiver" beside a
// list of granted ones. Only one of the two is ever on the card.
export const PAIR_BUTTON = /^(Choose your receiver|Pair another receiver)$/;

/** The connect card's pair button → the workspace with its strip connected. */
// `rate`: the connect card's sample-rate select is preselected
// to 1.8 MS/s; the older specs' geometry (centres, view widths) is written
// around 2.4 MS/s, so pair() picks that unless a spec asks for another rate
// (`rate: null` leaves the card's own default alone).
export async function pair(page, { device = 'Blog V4', rtlsdr, rate = 2_400_000 } = {}) {
  const card = page.getByTestId('sdr-connect');
  // 2.4 MS/s unless asked: the specs' geometry (centres, Signals, "Use {rate}")
  // predates the default of 1.8 MS/s; `rate: null` keeps the card's choice.
  if (rate !== null) await card.getByLabel('Sample rate', { exact: true }).selectOption(String(rate));
  await card.getByRole('button', { name: PAIR_BUTTON }).click();
  await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
  // The desktop strip's chip is named after the stick ("Receiver connection:
  // USB · Blog V4"; it SHOWS "USB" alone); the narrower strips
  // do not, so below 1280 px the signal every presentation has is the VFO
  // field, plus (when the fake is passed) transfers actually arriving.
  if (presentation(page) === 'desktop') {
    await expect(page.getByTestId('sdr-status-bar').getByRole('button', { name: new RegExp(`: USB · ${device}$`) })).toBeVisible();
    return;
  }
  await expect(page.locator('[data-sdr-freq]').first()).toBeVisible({ timeout: 15_000 });
  if (rtlsdr) {
    await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { message: 'the stick never streamed', timeout: 15_000 }).toBeGreaterThan(0);
  }
}

/** The "Signals in view" frequencies, in Hz (the Output bar opened on that tab first). */
export async function signalsInView(page) {
  const values = await page.getByTestId('sdr-output-bar').locator('[data-signal-hz]').evaluateAll(els => els.map(el => el.getAttribute('data-signal-hz')));
  return values.map(Number);
}

export async function openSignals(page) {
  // From tablet up the Output section is open for good: the
  // tab; a phone's collapsed bar has a button of that name.
  const bar = page.getByTestId('sdr-output-bar');
  const tab = bar.getByRole('tab', { name: /^Signals in view/ });
  if (await tab.count()) await tab.click();
  else await bar.getByRole('button', { name: /^Signals in view/ }).click();
  await expect(page.getByRole('tab', { name: /Signals in view/ })).toHaveAttribute('aria-selected', 'true');
}

export async function expectSignal(page, hz, { tolerance = 2_000 } = {}) {
  await expect.poll(async () => (await signalsInView(page)).some(f => Math.abs(f - hz) <= tolerance), {
    message: `"Signals in view" never listed ${hz} Hz`,
    timeout: 10_000,
  }).toBe(true);
}

/**
 * A VFO's frequency in Hz, read from its spinbutton's aria-valuenow: the
 * digits' text is ten digits with leading zeros, so read the
 * value, never the text.
 */
export async function vfoFrequencyHz(page, id = 'A') {
  return Number(await page.getByRole('spinbutton', { name: `VFO ${id} frequency` }).getAttribute('aria-valuenow'));
}

/** Type a frequency into VFO A's spinbutton ("145.5M") and commit it. */
export async function typeFrequency(page, text) {
  const spin = page.getByRole('spinbutton', { name: 'VFO A frequency' });
  await spin.focus();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  return spin;
}

/**
 * Layout problems, as strings (none = it fits): `page` is a sideways scroll of
 * the whole page, `strip` the SDR status strip's own (an item outside the strip
 * or the window, two items overlapping, text clipped other than by an ellipsis,
 * an item squeezed narrower than its content, down to 0 px). The squeeze is
 * its own check: an item with `overflow: visible` lets its text spill over
 * the next item, which neither the boxes nor the clipping check can see (the
 * stream state was squeezed to 14 of its 71 px at 880 px before 2026-10-15).
 */
export async function layoutProblems(page) {
  // The width the test asked for, not window.innerWidth: under mobile
  // emulation (the sdr-mobile project) Chrome zooms an overflowing page out
  // and innerWidth grows with it (scrollWidth 323 = innerWidth 323 at 320 px),
  // so the old comparison passed while the page scrolled sideways.
  const viewWidth = page.viewportSize()?.width;
  return page.evaluate(viewWidth => {
    const pageProblems = [];
    const strip = [];
    const root = document.documentElement;
    if (root.scrollWidth > viewWidth) pageProblems.push(`page scrolls sideways: ${root.scrollWidth} > ${viewWidth}`);
    const bar = document.querySelector('[data-testid="sdr-status-bar"]');
    const inner = bar?.firstElementChild;
    if (!inner) return { page: pageProblems, strip: ['strip not found'] };
    const frame = inner.getBoundingClientRect();
    if (inner.scrollWidth > inner.clientWidth + 0.5) strip.push(`strip overflows: ${inner.scrollWidth} > ${inner.clientWidth}`);
    // Every item on screen counts, a 0 px one too: flex-shrink can take an
    // item's whole width, and a `width > 0` filter let exactly that item pass
    // every check below. Not on screen: display none, visibility hidden, and
    // visually hidden (position absolute, the visually-hidden mixin). An
    // empty item (the spacer) holds nothing, so 0 px is fine for it.
    const items = [...inner.children]
      .map(el => ({ el, box: el.getBoundingClientRect(), style: getComputedStyle(el) }))
      .filter(({ style }) => style.display !== 'none' && style.visibility !== 'hidden' && style.position !== 'absolute');
    const nameOf = ({ el, box }) => `${String(el.className).replace(/.*_/, '').split(' ')[0] || el.tagName} ${Math.round(box.left)}-${Math.round(box.right)}`;
    for (const item of items) {
      const empty = item.el.children.length === 0 && item.el.textContent.trim() === '';
      if (item.box.width === 0) {
        if (!empty) strip.push(`${nameOf(item)} squeezed to 0 px`);
        continue;
      }
      if (item.el.scrollWidth > item.el.clientWidth + 1) strip.push(`${nameOf(item)} squeezed: ${item.el.clientWidth} < ${item.el.scrollWidth}`);
      if (item.box.left < frame.left - 0.5 || item.box.right > frame.right + 0.5) strip.push(`${nameOf(item)} outside the strip (${Math.round(frame.left)}-${Math.round(frame.right)})`);
      if (item.box.right > viewWidth + 0.5) strip.push(`${nameOf(item)} outside the window`);
      for (const inside of [item.el, ...item.el.querySelectorAll('*')]) {
        const style = getComputedStyle(inside);
        if (inside.clientWidth > 1 && style.textOverflow !== 'ellipsis' && style.overflow !== 'visible' && inside.scrollWidth > inside.clientWidth + 1) {
          strip.push(`text clipped in ${nameOf(item)}`);
        }
      }
    }
    for (let a = 0; a < items.length; a++) {
      for (let b = a + 1; b < items.length; b++) {
        const x = items[a].box;
        const y = items[b].box;
        if (x.left < y.right - 0.5 && y.left < x.right - 0.5 && x.top < y.bottom - 0.5 && y.top < x.bottom - 0.5) {
          strip.push(`${nameOf(items[a])} overlaps ${nameOf(items[b])}`);
        }
      }
    }
    return { page: [...new Set(pageProblems)], strip: [...new Set(strip)] };
  }, viewWidth);
}

/** Resize, let the layout settle, and poll until `which` problems are gone (a real overflow never clears). */
export async function expectFits(page, width, which, label) {
  await page.setViewportSize({ width, height: 900 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect
    .poll(async () => (await layoutProblems(page))[which], { message: `${label} at ${width} px`, timeout: 5_000, intervals: [50, 100, 250, 500] })
    .toEqual([]);
}

/** Switch the site language from the header (default: English to Polish); the receiver outlives the remount. */
export async function switchLocale(page, { from = 'English', label = 'Polski', path = '/pl' } = {}) {
  await page.setViewportSize({ width: 1440, height: 900 });
  // `from` is the current language's name, or a RegExp for the trigger's
  // whole name when the page is not in English ("Język: Polski").
  await page.getByRole('banner').getByRole('button', { name: from instanceof RegExp ? from : `Language: ${from}` }).click();
  await page.getByRole('banner').getByRole('list', { name: from instanceof RegExp ? /^(Language|Język|Sprache|Lingua)$/ : 'Language' }).getByRole('link', { name: label }).click();
  await page.waitForURL(url => url.pathname === path);
  await expect(page.getByTestId('sdr-workspace')).toBeVisible();
}

/**
 * A known app defect, pinned narrowly. `check` asserts what the app SHOULD
 * do; while the defect stands it must fail with an error matching `reason`.
 * A failure for any other reason fails the test (a broken fake, a renamed
 * control, a half fix), and so does a pass: the day the app is fixed this
 * turns red, and `check` goes back to being a plain assertion. Everything
 * before the call (the fake, pairing) runs unguarded and must pass.
 */
export async function expectKnownDefect(defect, reason, check) {
  let error = null;
  try {
    await check();
  } catch (e) {
    error = e;
  }
  expect(error, `${defect}: the app now does it right; replace expectKnownDefect with the plain check`).not.toBeNull();
  expect(String(error?.message).replace(/\x1b\[[0-9;]*m/g, ''), `${defect}: failed for another reason`).toMatch(reason);
  test.info().annotations.push({ type: 'known app defect', description: defect });
}

/** Expand a settings-rail section by its title (a no-op when it is open already). */
export async function openRailSection(page, name) {
  const rail = page.getByTestId('sdr-workspace').locator('button[aria-expanded]').filter({ hasText: name }).first();
  await expect(rail).toBeVisible();
  if ((await rail.getAttribute('aria-expanded')) !== 'true') await rail.click();
  await expect(rail).toHaveAttribute('aria-expanded', 'true');
  return rail;
}

/** Select a tab of the Output bar ("Signals in view", "RDS"…) by name. */
export async function openOutputTab(page, name) {
  const tab = page.getByTestId('sdr-output-bar').getByRole('tab', { name });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  return tab;
}

/**
 * Elements under `selector` whose text is cut: `scrollWidth > clientWidth + 1`
 * without an ellipsis (clipping the user cannot tell from the whole text), or
 * a label whose box overlaps its control. Returned as strings (none = fine).
 */
export async function clippedTexts(page, selector) {
  return page.evaluate(sel => {
    const problems = [];
    const roots = [...document.querySelectorAll(sel)];
    const describe = el => `${el.tagName.toLowerCase()}${el.className ? '.' + String(el.className).replace(/.*_/, '').split(' ')[0] : ''} "${(el.textContent || '').trim().slice(0, 40)}"`;
    for (const root of roots) {
      for (const el of [root, ...root.querySelectorAll('*')]) {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || el.clientWidth <= 1) continue;
        if (style.overflow !== 'visible' && style.textOverflow !== 'ellipsis' && el.scrollWidth > el.clientWidth + 1) problems.push(`clipped: ${describe(el)}`);
      }
      for (const label of root.querySelectorAll('label')) {
        const control = label.control;
        if (!control) continue;
        const a = label.getBoundingClientRect();
        const b = control.getBoundingClientRect();
        if (a.width && b.width && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) problems.push(`label overlaps its control: ${describe(label)}`);
      }
    }
    return [...new Set(problems)];
  }, selector);
}


/**
 * Open the desktop side panel from its strip when it is collapsed (it starts
 * collapsed); a panel that is already open is left alone.
 */
export async function openSidePanel(page) {
  const panel = page.getByTestId('sdr-side-panel');
  if (!(await panel.isVisible())) await page.getByTestId('sdr-side-strip').locator('[data-sdr-rail-expand]').click();
  await expect(panel).toBeVisible();
  return panel;
}

/** Select a tab of the side panel (Bookmarks, Stations…) by name and wait for it to be selected. */
export async function openSidePanelTab(page, name) {
  await openSidePanel(page);
  const tab = page.getByTestId('sdr-side-panel').getByRole('tab', { name });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  return tab;
}

/** The fake's overrun counters, taken after pairing (a cold page loses ~280 000 samples while pairing). */
export async function saveOverrunBase(rtlsdr) {
  return (await rtlsdr.counters()).bulk;
}

/** Overrun samples and streamed samples since `base` (from `saveOverrunBase`). */
export async function overrunSince(rtlsdr, base) {
  const { bulk } = await rtlsdr.counters();
  return { lost: bulk.overrunSamples - base.overrunSamples, streamed: (bulk.bytes - base.bytes) / 2 };
}

/**
 * 'phone' (< 640 px), 'tablet' (640 to 1279) or 'desktop' (1280 and up), from
 * the viewport: the same rungs as the app's presentations (useSdrPresentation).
 */
export function presentation(page) {
  const width = page.viewportSize()?.width ?? 1440;
  return width < 640 ? 'phone' : width < 1280 ? 'tablet' : 'desktop';
}

// Display and Recording are not in the rail: they are the spectrum's
// "Display settings" and the VFO bar's "Recording settings" dialogs.
const RAIL_TITLES = { source: 'Source', radio: 'Radio', audio: 'Audio' };
const PHONE_TABS = { source: /^Source/, radio: /^Radio/, audio: /^Audio/ };

/**
 * Open a receiver-settings section for the current presentation: desktop the
 * rail's accordion trigger, tablet the strip's section button (the overlay
 * opens), phone the Radio view's "Receiver settings" button (the sheet) and
 * its tab. Resolves to the locator holding the section.
 */
export async function openSettings(page, section) {
  const mode = presentation(page);
  if (mode === 'desktop') return openRailSection(page, RAIL_TITLES[section]);
  if (mode === 'tablet') {
    await page.locator(`[data-sdr-rail-section="${section}"]`).click();
    const rail = page.getByTestId('sdr-settings-rail');
    await expect(rail).toBeVisible();
    await expect(rail).toHaveAttribute('data-presentation', 'overlay');
    return rail;
  }
  await page.locator('[data-sdr-open-settings]').click();
  const dialog = page.getByRole('dialog', { name: 'Receiver settings' });
  await expect(dialog).toBeVisible();
  const tab = dialog.getByRole('tab', { name: PHONE_TABS[section] });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  return dialog;
}

const SIDE_TABS = { bookmarks: 'Bookmarks', stations: 'Stations', scanner: 'Scanner' };

/**
 * Open a tab of the side panel ('bookmarks' | 'stations' | 'scanner'): desktop
 * the panel's tab (as openSidePanelTab), tablet the strip's toggle and the
 * drawer, phone the BottomBar's Bookmarks / Scanner or More > Stations.
 */
export async function openSideTab(page, tab) {
  const mode = presentation(page);
  const name = SIDE_TABS[tab];
  if (mode === 'phone') {
    if (tab === 'stations') {
      await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'More' }).click();
      await page.getByRole('dialog', { name: 'More' }).getByRole('button', { name: 'Stations', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Stations' });
      await expect(dialog).toBeVisible();
      return dialog;
    }
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name }).click();
    const dialog = page.getByRole('dialog', { name });
    await expect(dialog).toBeVisible();
    return dialog;
  }
  if (mode === 'tablet') {
    const panel = page.getByTestId('sdr-side-panel');
    if (!(await panel.isVisible())) await page.getByTestId('sdr-side-toggle').click();
    await expect(panel).toBeVisible();
    await openSidePanelTab(page, new RegExp(`^${name}`));
    return panel;
  }
  return openSidePanelTab(page, new RegExp(`^${name}`));
}

/** The BottomBar's navigation ("Sections"): a phone has it, the other presentations do not. */
export function sections(page) {
  return page.getByRole('navigation', { name: 'Sections' });
}

/**
 * The words a sighted user reads under `locator`, every element it matches
 * (the help budget): text nodes whose element is drawn
 * (checkVisibility with opacity and visibility) and whose own text box is
 * larger than 1 × 1 px, so a visually hidden name, a closed tip's text (kept
 * in the DOM for aria-describedby) and a collapsed panel count for
 * nothing. Text hidden from assistive tech but drawn (a ticking readout)
 * counts: it is read by eye. Resolves to { count, text }.
 */
export async function visibleWords(locator) {
  return locator.evaluateAll(roots => {
    const words = [];
    const drawn = (node, root) => {
      const parent = node.parentElement;
      if (!parent?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1) return false;
      // Clipped away by a 1 px ancestor (the visually-hidden mixin).
      for (let p = parent; p && p !== root.parentElement; p = p.parentElement) {
        const r = p.getBoundingClientRect();
        if (getComputedStyle(p).overflow !== 'visible' && (r.width <= 1 || r.height <= 1)) return false;
      }
      return true;
    };
    for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent.trim();
        if (!text || !drawn(node, root)) continue;
        words.push(...text.split(/\s+/).filter(word => /[\p{L}\p{N}]/u.test(word)));
      }
    }
    return { count: words.length, text: words.join(' ') };
  });
}

/**
 * From the receiver page with a streaming stick, a client-side navigation
 * to the Guides page (the footer's link; on phones the More sheet's), so the
 * session outlives the page; then waits for the SDR dock, whose
 * chunk loads on demand. Returns the dock's locator (the aside, or the
 * phone's bar region).
 */
export async function openDock(page) {
  if (presentation(page) === 'phone') {
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'More' }).click();
    await page.getByRole('dialog', { name: 'More' }).getByRole('link', { name: 'Guides' }).click();
  } else {
    await page.getByRole('contentinfo').getByRole('link', { name: 'Guides', exact: true }).click();
  }
  await expect(page).toHaveURL(/\/guides$/);
  const dock = page.getByTestId('sdr-dock');
  await expect(dock).toBeVisible({ timeout: 15_000 });
  return dock;
}

/** `<html data-radio-dock>`: 'docked' | 'rail' | 'bar', or null without a dock. */
export function dockShape(page) {
  return page.locator('html').getAttribute('data-radio-dock');
}

// The overload badge's fit. The fake's `hot`
// scenario with this antenna keeps the input overloaded at any gain, Auto's
// loop included (+40 dBFS at the default gain), so the badge holds still
// while a sweep resizes the page.
export const HOT_STUCK = Object.freeze({ extraCarriers: [{ hz: 145_050_000, dbfs: 40 }] });

const LANGUAGE = { en: 'English', pl: 'Polski', de: 'Deutsch', it: 'Italiano' };
const LANGUAGE_TRIGGER = /^(Language|Język|Sprache|Lingua): /;

/** The strip's overload badge (its first button; the panel's button comes after it). */
export const overloadBadge = page => page.getByTestId('sdr-status-bar').getByTestId('sdr-overload').locator('button').first();

/**
 * At each width: the strip and the page fit (layoutProblems), the badge is
 * drawn inside the window at least 24 px tall, and its panel, opened, lies
 * inside the window; Escape closes it. Returns the findings (empty: fine).
 */
export async function overloadFindings(page, widths, label) {
  const findings = [];
  const height = page.viewportSize()?.height ?? 900;
  for (const width of widths) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const badge = overloadBadge(page);
    await expect(badge, `${label} @${width}: the badge`).toBeVisible();
    // A real overflow never clears; a frame's settling does.
    let problems = [];
    await expect.poll(async () => {
      const p = await layoutProblems(page);
      problems = [...p.page, ...p.strip];
      return problems.length;
    }, { timeout: 2_000, intervals: [50, 100, 250, 500] }).toBe(0).catch(() => {});
    if (problems.length) findings.push(`${label} @${width}: ${problems.join('; ')}`);
    const box = await badge.boundingBox();
    if (!box || box.x < -0.5 || box.x + box.width > width + 0.5 || Math.round(box.height) < 24) findings.push(`${label} @${width}: badge ${JSON.stringify(box)}`);
    await badge.click();
    const panel = page.locator(`#${await badge.getAttribute('aria-controls')}`);
    await expect(panel).toBeVisible();
    const pb = await panel.boundingBox();
    if (!pb || pb.x < -0.5 || pb.x + pb.width > width + 0.5) findings.push(`${label} @${width}: panel ${pb ? `${Math.round(pb.x)}..${Math.round(pb.x + pb.width)}` : 'missing'}`);
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
  }
  return findings;
}

/**
 * Pair (in English), then for each step switch to its locale, start REC if
 * asked (and not running yet), and sweep the widths. With `dropping`, it
 * first waits for the strip's drop verdict. The page's starting
 * size comes back between steps (the language switch needs the desktop
 * header). Returns every finding.
 */
export async function overloadSweep(page, rtlsdr, { widths, steps, dropping = false }) {
  const start = page.viewportSize();
  await page.goto('/en');
  await pair(page, { rtlsdr });
  await expect(overloadBadge(page)).toBeVisible({ timeout: 10_000 });
  // `dropping`: the fake's throughput is cut, and the sweep waits for the verdict.
  if (dropping) await expect(page.getByTestId('sdr-status-bar').locator('[data-stream="dropping"]')).toBeAttached({ timeout: 15_000 });
  let locale = 'en';
  const findings = [];
  for (const step of steps) {
    if (step.locale !== locale) {
      await switchLocale(page, { from: LANGUAGE_TRIGGER, label: LANGUAGE[step.locale], path: `/${step.locale}` });
      locale = step.locale;
      await page.setViewportSize(start);
    }
    if (step.rec && (await page.getByTestId('sdr-rec').count()) === 0) {
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.press('r');
      await expect(page.getByTestId('sdr-rec')).toBeVisible();
    }
    findings.push(...await overloadFindings(page, widths, `${step.locale}${step.rec ? '+REC' : ''}`));
    await page.setViewportSize(start);
  }
  return findings;
}

/**
 * Open an IQ file through a button that opens the browser's file picker
 * (the connect card's "Open an IQ file" by default): the picker
 * answers with `files` (iqFiles.mjs builders: one file, or a SigMF pair).
 * Resolves once the files are handed over; the spec waits for what follows
 * (the workspace, the dialog, an alert).
 */
export async function openIqFile(page, files, { button } = {}) {
  const trigger = button ?? page.getByTestId('sdr-connect').getByRole('button', { name: 'Open an IQ file' });
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), trigger.click()]);
  expect(chooser.isMultiple(), 'the IQ picker takes several files (a SigMF pair)').toBe(true);
  await chooser.setFiles(files);
}

// ── Decoders ────────────────────────────────────────────────────

const DECODER_MESSAGES = new Map();
function decoderMessages(locale) {
  if (!DECODER_MESSAGES.has(locale)) {
    DECODER_MESSAGES.set(locale, JSON.parse(readFileSync(new URL(`../../src/i18n/messages/${locale}/SdrDecoders.json`, import.meta.url), 'utf8')));
  }
  return DECODER_MESSAGES.get(locale);
}
const reEscape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Start one of the e2e build's probe decoders (NEXT_PUBLIC_SDR_DECODER_PROBE=1;
 * `id` 'probe', L0 on the active VFO's audio, or 'probeWorker', L1 in a
 * Worker on the iq tap) from the Output bar's Decoders tab: the tab
 * selected, "Add decoder", the entry, then the responsibility notice
 * (the first decoder start of a page asks, whatever the
 * decoder): `notice` 'auto' (the default: accept it if it shows, else
 * expect the card), 'accept' (expect it, "I understand"), 'leave' (expect
 * it, leave it open, resolve to the dialog) or 'none' (expect none: an
 * earlier start already acknowledged it). `target`: 'active' (the iq tap at the active
 * VFO, the default) or 'here' (the tab was opened by "Decode here", whose
 * line must show). Resolves to the run card, `<article data-decoder-id>`.
 */
export async function startProbeDecoder(page, id = 'probe', target = 'active', { locale = 'en', notice: answer = 'auto' } = {}) {
  const m = decoderMessages(locale);
  const output = page.getByTestId('sdr-output-bar');
  const tab = output.getByRole('tab', { name: new RegExp(`^${reEscape(m.tab)}`) });
  if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  if (target === 'here') await expect(output.getByText(new RegExp(reEscape(m.decodeAt.split('{freq}')[0])))).toBeVisible();
  await output.getByRole('button', { name: new RegExp(`^${reEscape(m.add)}`) }).click();
  // An entry's name begins with its title: "Test decoder" must not pick "Test decoder in a worker".
  const label = m.names[id];
  const longer = Object.values(m.names).filter(n => n !== label && n.startsWith(label)).map(n => reEscape(n.slice(label.length)));
  const item = page.getByRole('button', { name: new RegExp(`^${reEscape(label)}${longer.length ? `(?!${longer.join('|')})` : ''}`) });
  await item.click();
  const notice = page.getByRole('dialog', { name: m.notice.title });
  const card = output.locator(`[data-decoder-id="${id}"]`);
  if (answer === 'auto') {
    await expect(card.or(notice).first()).toBeVisible();
    if (await notice.isVisible()) {
      await notice.getByRole('button', { name: m.notice.accept }).click();
      await expect(notice).toBeHidden();
    }
  } else if (answer === 'none') await expect(notice).toHaveCount(0);
  else {
    await expect(notice).toBeVisible();
    if (answer === 'leave') return notice;
    await notice.getByRole('button', { name: m.notice.accept }).click();
    await expect(notice).toBeHidden();
  }
  await expect(card).toBeVisible();
  return card;
}

/** Focus is somewhere real: never on <body> (or nowhere). */
export async function expectFocusNotOnBody(page, label = '') {
  const tag = await page.evaluate(() => (document.activeElement && document.activeElement !== document.body ? document.activeElement.tagName : 'BODY'));
  expect(tag, `focus on <body>${label ? ` after ${label}` : ''}`).not.toBe('BODY');
}

/**
 * Start a production decoder (cw, rtty, sstv, ft8, tones, aprs, ais)
 * the way startProbeDecoder starts a probe: the Decoders tab, "Add
 * decoder", the entry by its title; the notice as startProbeDecoder
 * answers it (`notice` 'auto' unless asked). `target` 'active' (the active VFO, or an
 * entry's own fixed frequency) or 'here' (the tab came from "Decode here").
 * Resolves to the run card.
 */
export async function startDecoder(page, id, target = 'active', { locale = 'en', notice = 'auto' } = {}) {
  return startProbeDecoder(page, id, target, { locale, notice });
}

/** The decoder titles of `locale` (SdrDecoders.names), for specs naming cards and menu items. */
export function decoderNames(locale = 'en') {
  return decoderMessages(locale).names;
}

// ── ADS-B, POCSAG, ACARS (decoders-adsb, decoders-signalling) ─────────────────────────────────

/**
 * Type `mhz` into VFO `id`'s frequency field (Enter), wait for the value,
 * then pick `mode` in the tune section's Mode select when given.
 */
export async function tuneVfoTo(page, id, mhz, mode) {
  const spin = page.getByRole('spinbutton', { name: `VFO ${id} frequency` });
  await spin.focus();
  await page.keyboard.type(`${mhz}M`);
  await page.keyboard.press('Enter');
  await expect(spin).toHaveAttribute('aria-valuenow', String(Math.round(Number(mhz) * 1e6)));
  if (mode) await page.getByTestId('sdr-tune-section').getByRole('combobox', { name: 'Mode' }).selectOption(mode);
}

/**
 * A test-only seam for decoder output the fake's antenna cannot carry (FT8
 * audio): an init script that remembers every Worker the page
 * creates and its 'message' listeners, so injectDecoderView can hand them
 * one `{ type: 'snapshot', changed: true, view }` message, the shape a
 * decoder worker answers with (src/sdr/decoders/worker/workerRuntime.js).
 * The app is not touched. Call before page.goto.
 */
export async function watchDecoderWorkers(page) {
  await page.addInitScript(() => {
    const Orig = window.Worker;
    if (typeof Orig !== 'function') return;
    const live = [];
    window.Worker = class extends Orig {
      constructor(...args) {
        super(...args);
        this.__listeners = [];
        live.push(this);
      }

      addEventListener(type, fn, options) {
        if (type === 'message') this.__listeners.push(fn);
        return super.addEventListener(type, fn, options);
      }

      removeEventListener(type, fn, options) {
        this.__listeners = this.__listeners.filter(f => f !== fn);
        return super.removeEventListener(type, fn, options);
      }

      terminate() {
        live.splice(live.indexOf(this), 1);
        return super.terminate();
      }
    };
    window.__injectDecoderView = view => {
      let n = 0;
      for (const w of live) for (const fn of w.__listeners) { fn({ data: { type: 'snapshot', changed: true, view, messages: 1, skipped: 0 } }); n += 1; }
      return n;
    };
  });
}

/** Hand `view` to every live decoder worker's listeners (watchDecoderWorkers); resolves to how many got it. */
export async function injectDecoderView(page, view) {
  return page.evaluate(v => window.__injectDecoderView?.(v) ?? 0, view);
}
