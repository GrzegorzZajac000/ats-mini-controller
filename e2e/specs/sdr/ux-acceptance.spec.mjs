import { expect, test } from '../../support/test.mjs';
import { clippedTexts, expectKnownDefect, openSidePanel, pair, typeFrequency, vfoFrequencyHz, visibleWords } from '../../support/sdr.mjs';
import { workbenchWav } from '../../support/iqFiles.mjs';
import {
  LOCALES, SHOTS, dockPlaybackProblems, escapeRe, filePass, fileNamesFor, findAirport, frames, hotProfile, installIqFolder, ledger, message, namesFor,
  openPalette, openPsk, profile, stationsSource, toGuides,
} from '../../support/uxSweep.mjs';

// App code (not a port).
// The UX acceptance sweep on a desktop, against the
// fake stick. It checks, with measurements on the build:
//
//  - the rail: every section open in turn, Radio in every mode, at
//    1280 × 800, 1440 × 900 and 1920 × 1080, in en, pl, de and it, dark and
//    light: nothing scrolls sideways, no text is cut or ellipsised, the mode
//    table holds (what a mode ignores is hidden, with its one sentence), the
//    visible prose keeps the budget (en, 1440), every (i) tip opens on Enter
//    and closes on Escape, axe finds nothing, focus is never hidden;
//  - the VFO bar: ten digits in one box over five
//    frequencies, Add and Remove side by side with 1, 3 and 6 VFOs, the tab
//    row wrapping instead of scrolling, the squelch in 1 dB steps, the
//    Preset menu's six built-ins;
//  - the frame: the Output bar on screen without a page
//    scroll, full screen filling the screen, no pending entry in any menu,
//    the waterfall tuning under the mouse, the Events tab;
//  - the connect card, the side panel (Bookmarks, Stations with Spots,
//    Scanner) and the lost state, fit + axe + focus.
//
// Every finding is collected (uxSweep.mjs's ledger()) and asserted at the end;
// a known defect is pinned in KNOWN, through
// expectKnownDefect.

const RAIL = '[data-testid="sdr-settings-rail"]';
const TUNE = '[data-testid="sdr-tune-section"]';
// Display and Recording left the rail.
const SECTIONS = ['source', 'radio', 'audio'];
const SIZES = [
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];
const MODES = ['nfm', 'wfm', 'am', 'sam', 'dsb', 'usb', 'lsb', 'cw', 'cwr', 'raw', 'iq'];

// The table: the Radio rows each mode shows (the rest are hidden).
const ALL_BUT_RAW = m => m !== 'raw' && m !== 'iq';
const U8 = {
  'shape.label': ALL_BUT_RAW,
  'passband.label': m => ['am', 'sam', 'dsb', 'usb', 'lsb', 'cw', 'cwr'].includes(m),
  'sql.ctcss': m => m === 'nfm',
  'hp.label': m => m === 'nfm',
  'deemp.label': m => m === 'nfm' || m === 'wfm',
  'dev.label': m => m === 'nfm',
  'stereo.label': m => m === 'wfm',
  'rds.label': m => m === 'wfm',
  'agc.label': ALL_BUT_RAW,
  'nr.label': ALL_BUT_RAW,
  'nb.label': ALL_BUT_RAW,
  'notch.label': ALL_BUT_RAW,
  'cw.label': m => m === 'cw' || m === 'cwr',
  'raw.label': m => m === 'raw' || m === 'iq',
};

// The prose budget (en, 1440): words in the visible state lines.
const BUDGET = { source: 30, radio: 20, audio: 20 };

// Words that must never reach a user: developer wording and pending
// features. Matched against every menu, tab row and dialog the sweep opens.
// The IQ file is not in this list: "Open an IQ file" is a
// working way in, so the connect card is checked for the real button
// instead (CONNECT_FILE below and the S-meter test). Decoders and "Decode here"
// are not in it either: the e2e build carries the probe decoders, and their
// entries are the real ones (Output tab, Radio tools, actions menu).
const PENDING = /Arrives later|\(soon\)|coming soon|Signal history|Wideband survey|Share this receiver|DCS codes/i;

/**
 * The connect card in `locale`: one "Open an IQ file" button, usable
 * (not aria-disabled, nothing pending next to it) and described by its
 * formats line; the findings, empty when it holds.
 */
async function connectFileProblems(page, locale) {
  const card = page.getByTestId('sdr-connect');
  const name = message(locale, 'SdrIqFile', 'open');
  const hint = message(locale, 'SdrIqFile', 'openHint');
  const buttons = card.getByRole('button', { name, exact: true });
  const count = await buttons.count();
  if (count !== 1) return [`connect card: ${count} "${name}" buttons on the card`];
  const out = [];
  if (!(await buttons.isVisible())) out.push(`connect card: "${name}" is not shown`);
  if ((await buttons.getAttribute('aria-disabled')) === 'true') out.push(`connect card: "${name}" is aria-disabled`);
  const description = await buttons.evaluate(el => (el.getAttribute('aria-describedby') ?? '').split(/\s+/).map(id => document.getElementById(id)?.textContent?.trim() ?? '').join(' '));
  if (!description.includes(hint)) out.push(`connect card: "${name}" is described by "${description}", not its formats line`);
  return out;
}

/**
 * Known defects: `where` matches a finding's label, `problem` its
 * text, `defect` names the defect. When the fix lands the entry goes.
 */
const KNOWN = [
];

/** Pair from the connect card in `locale`. */
async function pairIn(page, locale, rtlsdr) {
  await page.goto(`/${locale}`);
  await page.getByTestId('sdr-connect').getByRole('button', { name: namesFor(locale).pair }).first().click();
  await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-sdr-freq]').first()).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { message: 'the stick never streamed', timeout: 15_000 }).toBeGreaterThan(0);
}

async function openSection(page, id) {
  const trigger = page.locator(`${RAIL} [data-sdr-rail-trigger="${id}"]`);
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator(`#sdr-sec-${id}`)).toBeVisible();
  await frames(page);
}

/**
 * Under the rail, beyond the ledger's fit: an element drawn
 * wider inside than its box (`scrollWidth > clientWidth + 1`, the
 * Switch 4 px), text cut with an ellipsis (summaries; a label
 * never ellipsises), and a state line set `nowrap`.
 */
function railRules(page, scope = RAIL) {
  return page.evaluate(sel => {
    const out = [];
    const root = document.querySelector(sel);
    const describe = el => `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0].replace(/^.*__/, '')} "${(el.textContent || '').trim().slice(0, 40)}"`;
    for (const el of root.querySelectorAll('*')) {
      if (!el.checkVisibility({ visibilityProperty: true }) || el.clientWidth <= 1) continue;
      const style = getComputedStyle(el);
      if (el.scrollWidth > el.clientWidth + 1) out.push(`wider inside than its box: ${describe(el)} ${el.scrollWidth} > ${el.clientWidth}`);
      else if (style.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth) out.push(`ellipsised: ${describe(el)}`);
    }
    for (const help of root.querySelectorAll('[data-rail-help]')) {
      if (help.checkVisibility() && getComputedStyle(help).whiteSpace === 'nowrap') out.push(`state line set nowrap: ${describe(help)}`);
    }
    return out;
  }, scope);
}

// Labels that wrap their own hidden radio (the colour-map tiles) read as
// "label overlaps its control": by design.
const realClips = problems => problems.filter(p => !/^label overlaps its control: label\.map(Tile|Checked)/.test(p));

/** Every (i) tip in `scope`: Enter opens it, Escape closes only it and focus stays on its button. */
async function tipProblems(page, scope) {
  const out = [];
  const buttons = page.locator(`${scope} button[aria-controls$="-tip-pop"]`);
  const count = await buttons.count();
  for (let i = 0; i < count; i++) {
    const button = buttons.nth(i);
    if (!(await button.isVisible())) continue;
    const name = await button.getAttribute('aria-label');
    await button.focus();
    await page.keyboard.press('Enter');
    const pop = page.locator(`#${await button.getAttribute('aria-controls')}`);
    try {
      await expect(button).toHaveAttribute('aria-expanded', 'true', { timeout: 1_500 });
      await expect(pop).toHaveAttribute('data-infotip-open', '', { timeout: 1_500 });
      // Measured together, once the rail has stopped scrolling the focused
      // (i) into view (the tip follows it a frame later): boxes read at
      // different moments of a smooth scroll disagree.
      const rowId = (await button.getAttribute('aria-controls')).replace(/-tip-pop$/, '');
      let boxes = null;
      for (let i = 0; i < 20; i++) {
        await frames(page);
        const next = await page.evaluate(([popId, buttonId, controlId]) => {
          const r = el => { if (!el || !el.checkVisibility()) return null; const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; };
          return { box: r(document.getElementById(popId)), icon: r(document.querySelector(`[aria-controls="${buttonId}"]`)), c: r(document.getElementById(controlId)) };
        }, [`${rowId}-tip-pop`, `${rowId}-tip-pop`, rowId]);
        if (boxes && JSON.stringify(next) === JSON.stringify(boxes)) break;
        boxes = next;
      }
      const { box, icon, c } = boxes;
      const vw = page.viewportSize().width;
      if (!box || box.x < -0.5 || box.x + box.width > vw + 0.5) out.push(`${name}: the tip is not inside the window`);
      // At its (i) (above it, its start edge at the (i)'s
      // unless the window's edge pushes it in), or flipped under the control
      // when there is no room above; never over the control it explains.
      if (box && icon) {
        const aboveIcon = box.y + box.height <= icon.y + 0.5;
        const underControl = c && box.y >= c.y + c.height - 0.5;
        if (!aboveIcon && !underControl) out.push(`${name}: the tip (${Math.round(box.y)}–${Math.round(box.y + box.height)}) is neither above its (i) (${Math.round(icon.y)}) nor under its control (${c ? Math.round(c.y + c.height) : 'none'})`);
        if (aboveIcon && box.x > 8.5 && Math.abs(box.x - icon.x) > 1 && box.x + box.width < vw - 8.5) out.push(`${name}: the tip starts ${Math.round(box.x - icon.x)} px from its (i)`);
        if (c && box.x < c.x + c.width - 0.5 && c.x < box.x + box.width - 0.5 && box.y < c.y + c.height - 0.5 && c.y < box.y + box.height - 0.5) out.push(`${name}: the tip covers its control`);
      }
      // Drawn over everything: no later part of the page (the VFO bar's
      // selects, the spectrum) paints over the tip where it reaches past the
      // rail (it opens at its (i) now, so a long tip leaves the column).
      const covered = await pop.evaluate(el => {
        const b = el.getBoundingClientRect();
        // Inside the rounded corners (radius/md is 10 px): a point in a
        // corner's cut-off is not the tip's to hit-test.
        const points = [[b.left + 12, b.top + 12], [b.right - 12, b.top + 12], [b.left + 12, b.bottom - 12], [b.right - 12, b.bottom - 12], [(b.left + b.right) / 2, (b.top + b.bottom) / 2]];
        const what = n => (n ? `${n.tagName.toLowerCase()}${n.id ? `#${n.id}` : ''}.${String(n.className).split(/\s+/)[0]}` : 'nothing');
        return points.filter(([x, y]) => !el.contains(document.elementFromPoint(x, y))).map(([x, y]) => `${Math.round(x)},${Math.round(y)} (${what(document.elementFromPoint(x, y))})`);
      });
      if (covered.length) out.push(`${name}: something paints over the tip at ${covered.join(' ')}`);
    } catch {
      out.push(`${name}: Enter did not open the tip`);
    }
    await page.keyboard.press('Escape');
    try {
      await expect(button).toHaveAttribute('aria-expanded', 'false', { timeout: 1_500 });
      await expect(button).toBeFocused({ timeout: 1_500 });
      await expect(page.locator(scope)).toBeVisible();
    } catch {
      out.push(`${name}: Escape did not close only the tip`);
    }
  }
  return { count, problems: out };
}

/** The mode table for `mode`: rows shown and hidden as the table says, the caption names the mode, one sentence says what is hidden. */
async function modeProblems(page, locale, mode) {
  const out = [];
  const body = page.locator('#sdr-sec-radio');
  const label = await page.locator(`#sdr-vfo-mode option[value="${mode}"]`).textContent();
  for (const [key, shown] of Object.entries(U8)) {
    const text = message(locale, 'SdrRadio', key);
    const visible = await body.getByText(text, { exact: true }).filter({ visible: true }).count();
    if (shown(mode) && visible === 0) out.push(`${mode}: "${text}" is missing`);
    if (!shown(mode) && visible > 0) out.push(`${mode}: "${text}" is shown (the mode hides it)`);
  }
  const caption = message(locale, 'SdrRadio', 'group.demod').replace('{mode}', label.trim());
  if (!(await body.getByText(caption, { exact: true }).isVisible().catch(() => false))) out.push(`${mode}: no caption "${caption}"`);
  // "N options for other modes are hidden in AM." in whichever plural form.
  const branches = [...message(locale, 'SdrRadio', 'hidden').matchAll(/(?:one|few|many|other) \{((?:[^{}]|\{mode\})*)\}/g)].map(b => b[1]);
  const sentence = new RegExp(`^(${branches.map(b => escapeRe(b).replace('#', '\\d+').replace(escapeRe('{mode}'), escapeRe(label.trim()))).join('|')})$`);
  if (!(await body.getByText(sentence).filter({ visible: true }).count())) out.push(`${mode}: no "options for other modes are hidden" sentence`);
  return out;
}

/** Type sizes (en 1440): labels 13 px (a secondary label such as "Filter shape" is smaller than the value), values 14 px, state lines 12 px. */
function typeProblems(page, id) {
  return page.evaluate(sec => {
    const out = [];
    const root = document.querySelector(`#sdr-sec-${sec}`);
    const size = el => parseFloat(getComputedStyle(el).fontSize);
    // A label's own words (a colour-map tile's <label> wraps a 12 px name and a swatch: no words of its own).
    const ownText = el => [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    for (const label of root.querySelectorAll('label')) if (label.checkVisibility() && ownText(label) && size(label) !== 13) out.push(`label "${label.textContent.trim().slice(0, 30)}" is ${size(label)} px`);
    for (const control of root.querySelectorAll('select, input:not([type=checkbox]):not([type=radio]):not([type=range])')) if (control.checkVisibility() && size(control) !== 14) out.push(`${control.tagName.toLowerCase()} "${control.id || control.name}" value is ${size(control)} px`);
    for (const help of root.querySelectorAll('[data-rail-help]')) if (help.checkVisibility() && size(help) !== 12) out.push(`state line "${help.textContent.trim().slice(0, 30)}" is ${size(help)} px`);
    return out;
  }, id);
}

/**
 * Rail density (a fine pointer): a
 * caption sits at most 8 px over its first row, and the space above it (the
 * block before its group, 24 px plus a rule and 16 px) is larger than the
 * space between the rows of its group, so the levels read apart; every
 * select, input box and segmented choice is 32 px tall (the
 * segmented ones too); a unit inside an input keeps at least 11.5 px from
 * the box's end edge (the primitive's 12 px).
 */
function densityProblems(page, id) {
  return page.evaluate(sec => {
    const out = [];
    const root = document.querySelector(`#sdr-sec-${sec}`);
    const shown = el => el.checkVisibility() && !el.closest('dialog');
    for (const caption of root.querySelectorAll('h3')) {
      if (!shown(caption)) continue;
      const c = caption.getBoundingClientRect();
      const text = caption.textContent.trim();
      const first = caption.nextElementSibling;
      if (first) {
        const gap = first.getBoundingClientRect().top - c.bottom;
        if (gap > 8.5) out.push(`caption "${text}" sits ${Math.round(gap)} px over its first row (8 at most)`);
      }
      // The block before the caption's group (a group, a fieldset, a line).
      let node = caption.parentElement;
      while (node && node !== root && !node.previousElementSibling) node = node.parentElement;
      let prev = node && node !== root ? node.previousElementSibling : null;
      while (prev && !shown(prev)) prev = prev.previousElementSibling;
      if (prev) {
        const gap = c.top - prev.getBoundingClientRect().bottom;
        // The rows of the caption's own group: the larger gap above it.
        const rows = [...caption.parentElement.children].filter(el => el !== caption && shown(el));
        let inner = 0;
        for (let i = 1; i < rows.length; i++) inner = Math.max(inner, rows[i].getBoundingClientRect().top - rows[i - 1].getBoundingClientRect().bottom);
        if (gap < 32 - 0.5) out.push(`caption "${text}" sits ${Math.round(gap)} px under the block before it (32 at least)`);
        if (gap <= inner + 8) out.push(`caption "${text}": ${Math.round(gap)} px above it is not clearly more than the ${Math.round(inner)} px between its rows`);
      }
    }
    for (const select of root.querySelectorAll('select')) {
      if (!shown(select)) continue;
      const h = select.getBoundingClientRect().height;
      if (Math.abs(h - 32) > 0.5) out.push(`select "${select.id}" is ${h} px tall (32)`);
    }
    // The segmented choices match them.
    for (const group of root.querySelectorAll('[role="radiogroup"]')) {
      if (!shown(group) || !group.querySelector('[role="radio"]')) continue;
      const h = group.getBoundingClientRect().height;
      if (Math.abs(h - 32) > 0.5) out.push(`segmented "${group.getAttribute('aria-labelledby') ?? ''}" is ${h} px tall (32)`);
    }
    for (const input of root.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=range])')) {
      if (!shown(input)) continue;
      const box = input.parentElement.getBoundingClientRect();
      if (Math.abs(box.height - 32) > 0.5) out.push(`input "${input.id}" box is ${box.height} px tall (32)`);
      const end = input.nextElementSibling;
      if (end) {
        const room = box.right - 1 - end.getBoundingClientRect().right;
        if (room < 11.5) out.push(`input "${input.id}": its unit sits ${Math.round(room)} px from the box's end edge (12 at least)`);
      }
    }
    return out;
  }, id);
}

/** Selects in the rail: their label sits above them, nothing beside. */
function labelAboveProblems(page, id) {
  return page.evaluate(sec => {
    const out = [];
    for (const select of document.querySelectorAll(`#sdr-sec-${sec} select`)) {
      if (!select.checkVisibility()) continue;
      const label = select.labels?.[0];
      if (!label) { out.push(`select "${select.id}" has no <label>`); continue; }
      const a = label.getBoundingClientRect();
      const b = select.getBoundingClientRect();
      if (a.bottom > b.top + 1) out.push(`"${label.textContent.trim().slice(0, 30)}" is not above its select (${Math.round(a.bottom)} > ${Math.round(b.top)})`);
    }
    return out;
  }, id);
}

/** Elements of the spectrum card drawn over the Output bar: none, at any VFO count. */
function cardOverBar(page) {
  return page.evaluate(() => {
    const bar = document.querySelector('[data-testid="sdr-output-bar"]')?.getBoundingClientRect();
    const card = document.querySelector('[data-sdr-spectrum]');
    if (!bar || !card) return [];
    return [card, ...card.querySelectorAll('*')]
      .filter(el => {
        const b = el.getBoundingClientRect();
        return b.width > 0 && b.height > 0 && b.bottom > bar.top + 0.5 && b.top < bar.bottom - 0.5;
      })
      .map(el => `${el.tagName.toLowerCase()}${el.getAttribute('aria-label') ? ` "${el.getAttribute('aria-label')}"` : ''} over the Output bar`)
      .slice(0, 5);
  });
}

for (const scheme of ['dark', 'light']) {
  test.describe(`RTL-SDR acceptance: the rail (${scheme})`, () => {
    test.use({ colorScheme: scheme, actionTimeout: 10_000 });
    for (const size of SIZES) {
      for (const locale of LOCALES) {
        test(`${size.width} × ${size.height} (${locale}): every section, Radio in every mode, fits, axe and focus clean`, async ({ page, rtlsdr, axe }, testInfo) => {
          test.setTimeout(600_000);
          const names = namesFor(locale);
          const book = ledger(page, axe, testInfo, { dismissName: names.dismiss, known: KNOWN });
          const at = what => `${scheme} ${locale} ${size.width}×${size.height} ${what}`;
          await page.setViewportSize(size);
          await pairIn(page, locale, rtlsdr);
          const sweepModes = scheme === 'dark' ? MODES : ['nfm', 'am', 'wfm'];
          for (const id of SECTIONS) {
            const modes = id === 'radio' ? sweepModes : [null];
            for (const mode of modes) {
              if (mode) await page.locator('#sdr-vfo-mode').selectOption(mode);
              await openSection(page, id);
              const label = at(`rail ${id}${mode ? ` in ${mode}` : ''}`);
              await book.check(label, { surface: RAIL });
              await book.note(label, [
                ...(await railRules(page)).map(p => `rail: ${p}`),
                ...realClips(await clippedTexts(page, RAIL)).map(p => `rail: ${p}`),
                ...(await labelAboveProblems(page, id)).map(p => `grid: ${p}`),
                ...(mode ? (await modeProblems(page, locale, mode)).map(p => `mode rows: ${p}`) : []),
              ]);
              if (locale === 'en' && size.width === 1440 && scheme === 'dark' && (!mode || mode === 'nfm')) {
                const prose = await visibleWords(page.locator(`#sdr-sec-${id} [data-rail-help]`));
                const all = await visibleWords(page.locator(`#sdr-sec-${id}`));
                testInfo.annotations.push({ type: 'words', description: `${id}: ${prose.count} words of state lines, ${all.count} visible words in all ("${prose.text}")` });
                const problems = [];
                if (prose.count > BUDGET[id]) problems.push(`budget: ${prose.count} words of prose > ${BUDGET[id]} ("${prose.text}")`);
                problems.push(...(await typeProblems(page, id)).map(p => `type: ${p}`));
                problems.push(...(await densityProblems(page, id)).map(p => `density: ${p}`));
                await book.note(label, problems);
              }
              if (scheme === 'dark' && size.width === 1440 && (!mode || locale === 'en' || mode === 'nfm' || mode === 'am' || mode === 'wfm')) {
                const tips = await tipProblems(page, `#sdr-sec-${id}`);
                testInfo.annotations.push({ type: 'tips', description: `${locale} ${id}${mode ? ` ${mode}` : ''}: ${tips.count} tips` });
                await book.note(label, tips.problems.map(p => `tip: ${p}`));
              }
            }
          }
          await book.verdict();
        });
      }
    }
  });
}

// A POTA activation in /api/pota's shape (as e2e/specs/sdr/stations.spec.mjs).
const POTA_FT8 = { activator: 'K1ABC', reference: 'US-0001', park: 'Acadia', freqKHz: 7074, freqHz: 7_074_000, mode: 'FT8', spotTime: '2026-09-28T12:25:00' };

/** Add / Remove: two buttons after the tablist, next to each other, never inside it; the tab row never scrolls. */
function vfoRowProblems(page) {
  return page.evaluate(sel => {
    const out = [];
    const tune = document.querySelector(sel);
    const list = tune.querySelector('[role="tablist"]');
    if (!list) return ['no VFO tablist'];
    if (list.querySelector('button:not([role="tab"])')) out.push('a button inside the tablist');
    if (list.scrollWidth > list.clientWidth + 1) out.push(`the tab row scrolls sideways: ${list.scrollWidth} > ${list.clientWidth}`);
    const buttons = [...tune.querySelectorAll('button:not([role="tab"])')].filter(b => /^(Add VFO|Remove VFO)/.test(b.textContent.trim()) || b.closest('[class*="vfoButtons"]'));
    const box = el => el.getBoundingClientRect();
    const group = tune.querySelector('[class*="vfoButtons"]');
    if (!group) return [...out, 'no Add / Remove group'];
    const [add, remove] = group.querySelectorAll('button');
    if (!add || !remove) return [...out, `the Add / Remove group holds ${buttons.length} buttons`];
    const a = box(add);
    const r = box(remove);
    const gap = Math.max(r.left - a.right, a.left - r.right, r.top - a.bottom, a.top - r.bottom);
    if (gap > 16) out.push(`Add and Remove are ${Math.round(gap)} px apart`);
    if (!(list.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING)) out.push('Add / Remove are not after the tablist');
    return out;
  }, TUNE);
}

/** Frequency-axis labels drawn over each other (axes never cut, in mono-small). */
function axisOverlaps(page) {
  return page.evaluate(() => {
    const out = [];
    const labels = [...document.querySelectorAll('[data-testid="sdr-freq-axis"] > span')]
      .filter(el => el.checkVisibility({ visibilityProperty: true }) && el.textContent.trim())
      .map(el => ({ text: el.textContent.trim(), box: el.getBoundingClientRect() }))
      .sort((a, b) => a.box.left - b.box.left);
    for (let i = 1; i < labels.length; i++) {
      const a = labels[i - 1];
      const b = labels[i];
      if (a.box.right > b.box.left + 0.5) out.push(`"${a.text}" (${Math.round(a.box.left)}–${Math.round(a.box.right)}) overlaps "${b.text}" (${Math.round(b.box.left)}–${Math.round(b.box.right)})`);
    }
    return out;
  });
}

/** Text of every item in a menu or dialog that reads as pending. */
async function pendingIn(locator) {
  const texts = await locator.allInnerTexts();
  return texts.join('\n').split('\n').filter(line => PENDING.test(line)).map(line => `pending entry: "${line.trim().slice(0, 60)}"`);
}

for (const scheme of ['dark', 'light']) {
  test.describe(`RTL-SDR acceptance: the workspace (${scheme})`, () => {
    test.use({ colorScheme: scheme, rtlsdrScenario: 'rds', actionTimeout: 10_000 });
    for (const size of SIZES) {
      for (const locale of scheme === 'dark' ? LOCALES : ['en', 'pl']) {
        test(`${size.width} × ${size.height} (${locale}): connect card, VFO bar with 1, 3 and 6 VFOs, Preset menu, Output tabs, menus, side panel, lost banner`, async ({ page, rtlsdr, storage, api, axe }, testInfo) => {
          test.setTimeout(600_000);
          await api.mock('/api/pota', { json: { spots: [POTA_FT8] } });
          const names = namesFor(locale);
          const book = ledger(page, axe, testInfo, { dismissName: names.dismiss, known: KNOWN });
          const at = what => `${scheme} ${locale} ${size.width}×${size.height} ${what}`;
          await storage.seed({ 'ats-mini-sdr-settings': profile({ vfos: 1 }) });
          await page.setViewportSize(size);
          await page.goto(`/${locale}`);
          await expect(page.getByTestId('sdr-connect')).toBeVisible({ timeout: 15_000 });
          await book.check(at('connect card'));
          await book.note(at('connect card'), [...await pendingIn(page.getByTestId('sdr-connect')), ...await connectFileProblems(page, locale)]);
          await page.getByTestId('sdr-connect').getByRole('button', { name: names.pair }).first().click();
          await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
          await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);

          const tune = page.locator(TUNE);
          const add = tune.locator('[class*="vfoButtons"] button').first();
          for (const count of [1, 3, 6]) {
            for (let n = await tune.getByRole('tab').count(); n < count; n++) {
              await add.click();
              await expect(tune.getByRole('tab')).toHaveCount(n + 1);
            }
            await expect(tune.getByRole('tab')).toHaveCount(count);
            const label = at(`VFO bar with ${count} VFO${count > 1 ? 's' : ''}`);
            await book.check(label, count === 1 ? {} : { surface: TUNE });
            await book.note(label, [
              ...(await vfoRowProblems(page)).map(p => `VFO row: ${p}`),
              ...(await cardOverBar(page)).map(p => `Output bar: ${p}`),
            ]);
          }
          // Six is the most: Add stays focusable, aria-disabled with its reason (WCAG rule).
          await expect(add).toHaveAttribute('aria-disabled', 'true');

          // The Preset menu: six built-ins, Save, Manage; nothing pending.
          const presetButton = tune.locator('[data-sdr-preset-menu] > button');
          await presetButton.click();
          const builtIns = tune.locator('[data-sdr-preset^="builtin:"]');
          await expect(builtIns).toHaveCount(6);
          await book.check(at('Preset menu open'), { surface: '[data-sdr-preset-menu]', walk: false });
          await book.note(at('Preset menu open'), await pendingIn(tune.locator('[data-sdr-preset-menu]')));
          await page.keyboard.press('Escape');

          // The Output bar on each tab, open for good on a desktop
          // (Events is the text twin; Decoders with the
          // e2e build's probe decoders).
          const bar = page.getByTestId('sdr-output-bar');
          const outTabs = bar.getByRole('tab');
          await expect(outTabs).toHaveCount(5);
          await book.note(at('Output tab row'), await pendingIn(bar.getByRole('tablist')));
          for (let i = 0; i < 5; i++) {
            await outTabs.nth(i).click();
            await expect(outTabs.nth(i)).toHaveAttribute('aria-selected', 'true');
            await book.check(at(`Output on ${(await outTabs.nth(i).innerText()).split('\n')[0].trim()}`), { surface: '[data-testid="sdr-output-bar"]' });
          }
          // Nothing to collapse: back to Signals, the section's first tab.
          await outTabs.first().click();

          // Radio tools (nothing pending).
          const strip = page.getByTestId('sdr-status-bar');
          const tools = strip.getByRole('button', { name: message(locale, 'SdrStatus', 'tools.label'), exact: true });
          await tools.click();
          await expect(strip.getByRole('list')).toBeVisible();
          await book.check(at('Radio tools menu'), { surface: '[data-testid="sdr-status-bar"]', walk: false });
          await book.note(at('Radio tools menu'), await pendingIn(strip.getByRole('list')));
          // Keyboard shortcuts (the item before the always-last report entry), then back.
          await strip.getByRole('list').getByRole('button', { name: message(locale, 'SdrStatus', 'tools.shortcuts') }).click();
          const shortcuts = page.getByRole('dialog').filter({ visible: true }).last();
          await expect(shortcuts).toBeVisible();
          await book.check(at('Keyboard shortcuts dialog'), { surface: 'dialog[open]', walk: false });
          await book.note(at('Keyboard shortcuts dialog'), await pendingIn(shortcuts));
          await page.keyboard.press('Escape');
          await expect(shortcuts).toBeHidden();

          // The spectrum's actions menu from the keyboard ("Decode here" last).
          const overlay = page.getByTestId('sdr-spectrum-overlay');
          await overlay.focus();
          await page.keyboard.press('Shift+F10');
          const actions = page.getByTestId('sdr-spectrum-actions');
          await expect(actions).toBeVisible();
          await book.check(at('spectrum actions menu'), { surface: '[data-testid="sdr-spectrum-actions"]', walk: false });
          await book.note(at('spectrum actions menu'), await pendingIn(actions));
          await page.keyboard.press('Escape');

          // The side panel: Bookmarks, Stations (EiBi, then Spots), Scanner holding.
          const panel = page.getByTestId('sdr-side-panel');
          await openSidePanel(page);
          const sideTabs = panel.getByRole('tab');
          await sideTabs.nth(0).click();
          await book.check(at('side panel on Bookmarks'), { surface: '[data-testid="sdr-side-panel"]' });
          await sideTabs.nth(1).click();
          await book.check(at('side panel on Stations, EiBi'), { surface: '[data-testid="sdr-side-panel"]' });
          const sourceRadios = page.locator('#sdr-side-panel-stations [role="radiogroup"]').first().getByRole('radio');
          await sourceRadios.nth(1).click();
          await expect(panel.getByText(/K1ABC/).first()).toBeVisible();
          await book.check(at('side panel on Stations, Spots'), { surface: '[data-testid="sdr-side-panel"]' });
          await sourceRadios.nth(0).click();
          await sideTabs.nth(2).click();
          await panel.getByRole('button', { name: names.start }).click();
          await expect(panel.getByText(names.holding).first()).toBeVisible({ timeout: 15_000 });
          await book.check(at('side panel on Scanner, holding'), { surface: '[data-testid="sdr-side-panel"]' });
          await panel.getByRole('button', { name: names.stop, exact: true }).click();
          // The three tabs share the panel's width.
          const share = await panel.getByRole('tablist').evaluate(list => {
            const tabs = [...list.querySelectorAll('[role="tab"]')];
            return tabs.reduce((sum, t) => sum + t.getBoundingClientRect().width, 0) / list.getBoundingClientRect().width;
          });
          if (share < 0.9) await book.note(at('side panel tab row'), [`the three tabs fill ${Math.round(share * 100)} % of the row`]);

          // Lost (the banner, the inert spectrum, Reconnect).
          await rtlsdr.set({ lostAfterMs: 300 });
          await expect(page.getByTestId('sdr-lost-banner')).toBeVisible({ timeout: 10_000 });
          await book.check(at('lost banner'));

          await book.verdict();
        });
      }
    }
  });
}

test.describe('RTL-SDR acceptance: measured (en, dark)', () => {
  for (const size of SIZES) {
    test(`${size.width} × ${size.height}: ten digits in one box over five frequencies`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      test.setTimeout(90_000);
      await page.setViewportSize(size);
      await page.goto('/en');
      await pair(page);
      const spin = page.getByRole('spinbutton', { name: 'VFO A frequency' });
      const unit = page.locator(TUNE).getByText('MHz', { exact: true });
      const boxes = [];
      for (const [text, hz, digits] of [
        ['0.6M', 600_000, '0000600000'],
        ['9.5M', 9_500_000, '0009500000'],
        ['90M', 90_000_000, '0090000000'],
        ['145.5M', 145_500_000, '0145500000'],
        ['1090M', 1_090_000_000, '1090000000'],
      ]) {
        await typeFrequency(page, text);
        await expect.poll(() => vfoFrequencyHz(page), { message: `${text} did not tune` }).toBe(hz);
        expect((await spin.locator('[data-digit]').allTextContents()).join('')).toBe(digits);
        const b = await spin.boundingBox();
        const u = await unit.boundingBox();
        boxes.push({ text, x: Math.round(b.x), w: Math.round(b.width * 10) / 10, h: Math.round(b.height), unitX: Math.round(u.x) });
      }
      test.info().annotations.push({ type: 'frequency', description: JSON.stringify(boxes) });
      for (const b of boxes) expect({ ...b, text: '' }, `the field at ${b.text}`).toEqual({ ...boxes[0], text: '' });
      // 44 px, scaled down by the field's container query where the
      // centre column is narrower (both rails open at 1280: about 36 px).
      const font = parseFloat(await spin.evaluate(el => getComputedStyle(el).fontSize));
      test.info().annotations.push({ type: 'frequency size', description: `${font} px` });
      expect(font).toBeGreaterThanOrEqual(28);
      expect(font).toBeLessThanOrEqual(44);
      if (size.width >= 1440) expect(font).toBe(44);
    });

    test(`${size.width} × ${size.height}: the spectrum fills the first screen under the VFO bar, the Output section below; full screen fills the screen`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      test.setTimeout(60_000);
      await page.setViewportSize(size);
      await page.goto('/en');
      await pair(page);
      await frames(page);
      const g = await page.evaluate(() => ({
        bar: document.querySelector('[data-testid="sdr-output-bar"]').getBoundingClientRect().top,
        card: document.querySelector('[data-sdr-spectrum]').getBoundingClientRect().bottom,
        innerHeight: window.innerHeight,
        scrollY: window.scrollY,
      }));
      test.info().annotations.push({ type: 'output bar', description: `bar top ${Math.round(g.bar)}, spectrum bottom ${Math.round(g.card)} of ${g.innerHeight}` });
      expect(g.scrollY).toBe(0);
      // A scrolling page; the
      // card fills the first screen (16 px above its bottom edge, 560 px at
      // least), the Output section starts below it.
      expect(g.bar).toBeGreaterThanOrEqual(g.card);

      // The frequency axis on the page: labels side by side.
      expect(await axisOverlaps(page), 'axis labels overlap on the page').toEqual([]);

      // With more VFOs: each Add may grow the VFO bar (a second tab row).
      const tune = page.locator(TUNE);
      const add = tune.getByRole('button', { name: 'Add VFO' });
      const bottoms = [];
      for (const count of [2, 3, 4, 5, 6]) {
        await add.click();
        await expect(tune.getByRole('tab')).toHaveCount(count);
        await page.evaluate(() => window.scrollTo(0, 0));
        await frames(page);
        bottoms.push({ count, ...await page.evaluate(() => {
          const bar = document.querySelector('[data-testid="sdr-output-bar"]').getBoundingClientRect();
          const card = document.querySelector('[data-sdr-spectrum]').getBoundingClientRect();
          return {
            bar: Math.round(bar.bottom),
            card: Math.round(card.height),
            overlap: [document.querySelector('[data-sdr-spectrum]'), ...document.querySelectorAll('[data-sdr-spectrum] *')]
              .some(el => { const b = el.getBoundingClientRect(); return b.height > 0 && b.width > 0 && b.bottom > bar.top + 0.5 && b.top < bar.bottom - 0.5; }),
            sideways: document.scrollingElement.scrollWidth > window.innerWidth,
          };
        }) });
      }
      test.info().annotations.push({ type: 'output bar by VFO count', description: JSON.stringify(bottoms) });
      await page.screenshot({ path: `${SHOTS}/greg-output-bar-${size.width}-6-vfos.png` });
      // At every VFO count: the card keeps 560 px at least,
      // the Output section stays under it (one scroll away), nothing
      // overlaps and nothing scrolls sideways.
      const outputBar = page.getByTestId('sdr-output-bar');
      await outputBar.scrollIntoViewIfNeeded();
      await expect(outputBar.getByRole('tablist', { name: 'Output' })).toBeInViewport();
      await page.evaluate(() => window.scrollTo(0, 0));
      for (const b of bottoms) {
        expect(b.card, `${b.count} VFOs: the spectrum card`).toBeGreaterThanOrEqual(559);
        expect(b.overlap, `${b.count} VFOs: an element of the card over the Output bar`).toBe(false);
        expect(b.sideways, `${b.count} VFOs: sideways scroll`).toBe(false);
      }
      for (let n = 6; n > 1; n--) await tune.getByRole('tab').nth(n - 1).press('Delete');
      await expect(tune.getByRole('tab')).toHaveCount(1);

      await page.getByRole('button', { name: 'Full screen (F)' }).click();
      await expect.poll(() => page.evaluate(() => document.fullscreenElement?.hasAttribute('data-sdr-spectrum') === true)).toBe(true);
      const f = await page.evaluate(() => {
        const card = document.querySelector('[data-sdr-spectrum]').getBoundingClientRect();
        const stack = document.querySelector('[data-testid="sdr-spectrum-stack"]').getBoundingClientRect();
        return { cardW: card.width, cardH: card.height, stackBottom: stack.bottom, w: window.innerWidth, h: window.innerHeight };
      });
      test.info().annotations.push({ type: 'fullscreen', description: JSON.stringify(f) });
      // The frequency axis in full screen: labels side by side, none over another.
      await page.waitForTimeout(300);
      const overlaps = await axisOverlaps(page);
      test.info().annotations.push({ type: 'fullscreen axis', description: overlaps.join('; ') || 'no overlap' });
      // Ticks are spaced by the measured label and none
      // sits within half a label of an edge, so none is pushed inward.
      expect(overlaps, 'axis labels overlap').toEqual([]);
      expect(f.cardW).toBe(f.w);
      expect(f.cardH).toBe(f.h);
      expect(f.h - f.stackBottom, 'empty band under the stack').toBeLessThanOrEqual(8);
      await page.screenshot({ path: `${SHOTS}/greg-fullscreen-${size.width}.png` });
      await page.keyboard.press('Escape');
    });

    test(`${size.width} × ${size.height}: a mouse click on the waterfall tunes; the pointer is a crosshair; the hover names the frequency and time`, async ({ page, rtlsdr }) => {
      test.setTimeout(60_000);
      await page.setViewportSize(size);
      await page.goto('/en');
      await pair(page);
      await rtlsdr.expectCentre(144_900_000);
      await page.waitForTimeout(1_500);
      const canvas = page.getByTestId('sdr-waterfall-row').locator('canvas');
      expect(await canvas.evaluate(el => getComputedStyle(el).cursor)).toBe('crosshair');
      const box = await canvas.boundingBox();
      // 145.8 MHz is 7/8 across a 2.4 MHz view round 144.9 MHz.
      await page.mouse.move(box.x + box.width * 0.875, box.y + 10);
      await expect(page.getByTestId('sdr-waterfall-hover')).toContainText(/14[56]\.\d{4} MHz.*\d\d:\d\d:\d\d UTC · \d+ s ago/);
      await page.mouse.click(box.x + box.width * 0.875, box.y + 10);
      await expect.poll(async () => Math.abs((await vfoFrequencyHz(page)) - 145_800_000)).toBeLessThanOrEqual(12_500);
    });
  }

  test('squelch in whole dB: + five times reads five consecutive integers; PageUp is 5 dB; the meter says Open / Closed in words', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const tune = page.locator(TUNE);
    const spin = tune.getByRole('spinbutton', { name: 'Squelch' });
    await spin.fill('-80');
    await spin.press('Enter');
    await expect(spin).toHaveAttribute('aria-valuenow', '-80');
    const seen = [];
    for (let i = 0; i < 5; i++) {
      await tune.getByRole('button', { name: 'Squelch 1 dB higher' }).click();
      await expect(spin).toHaveAttribute('aria-valuenow', String(-79 + i));
      seen.push(await spin.inputValue());
    }
    test.info().annotations.push({ type: 'squelch', description: seen.join(', ') });
    expect(new Set(seen).size).toBe(5);
    await spin.focus();
    await page.keyboard.press('PageUp');
    await expect(spin).toHaveAttribute('aria-valuenow', '-70');
    await tune.getByRole('button', { name: 'SQL: squelch on' }).click();
    await expect(tune.locator('[data-sdr-squelch-word]')).toHaveText(/^(Open|Closed)$/);
  });

  test('the Preset menu: six built-ins, Save and Manage; Airband applies AM 6 kHz', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const tune = page.locator(TUNE);
    await tune.locator('[data-sdr-preset-menu] > button').click();
    await expect(tune.locator('[data-sdr-preset^="builtin:"]')).toHaveText([/^Broadcast FM/, /^Airband/, /^2 m \/ 70 cm voice/, /^PMR446/, /^SSB voice/, /^CW narrow/]);
    await expect(tune.getByRole('button', { name: 'Save current settings as a preset…' })).toBeVisible();
    await expect(tune.getByRole('button', { name: 'Manage presets…' })).toBeVisible();
    await tune.locator('[data-sdr-preset="builtin:air"]').click();
    await expect(tune.getByRole('combobox', { name: 'Mode' })).toHaveValue('am');
    await expect(tune.getByRole('spinbutton', { name: /^Bandwidth/ })).toHaveAttribute('aria-valuenow', '6000');
  });

  test('Add VFO and Remove VFO side by side after the tabs; a new VFO lands off the active one', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const tune = page.locator(TUNE);
    const add = tune.getByRole('button', { name: 'Add VFO' });
    const remove = tune.getByRole('button', { name: /^Remove VFO/ });
    const where = async () => ({ add: await add.boundingBox(), remove: await remove.boundingBox() });
    const before = await where();
    expect(Math.abs(before.add.y - before.remove.y)).toBeLessThanOrEqual(2);
    expect(before.remove.x - (before.add.x + before.add.width)).toBeLessThanOrEqual(16);
    await add.click();
    await expect(tune.getByRole('tab')).toHaveCount(2);
    const b = Number(await page.getByRole('spinbutton', { name: 'VFO B frequency' }).getAttribute('aria-valuenow'));
    expect(b).not.toBe(145_500_000);
    await expect(add).toBeFocused();
    const after = await where();
    expect(Math.abs(after.add.y - after.remove.y)).toBeLessThanOrEqual(2);
    expect(after.remove.x - (after.add.x + after.add.width)).toBeLessThanOrEqual(16);
    test.info().annotations.push({ type: 'add/remove', description: `1 VFO: Add ${JSON.stringify(before.add)}, Remove ${JSON.stringify(before.remove)}; 2 VFOs: Add ${JSON.stringify(after.add)}, Remove ${JSON.stringify(after.remove)}; VFO B at ${b} Hz` });
    // The VFO bar's selects, and the bandwidth field (a number field),
    // carry a visible label above them.
    for (const [role, name] of [['combobox', 'Mode'], ['spinbutton', 'Bandwidth'], ['combobox', 'Step']]) {
      const select = tune.getByRole(role, { name, exact: true });
      const label = tune.locator(`label[for="${await select.getAttribute('id')}"]`);
      await expect(label).toBeVisible();
      const l = await label.boundingBox();
      const s = await select.boundingBox();
      expect(l.y + l.height, `"${name}" is not above its select`).toBeLessThanOrEqual(s.y + 1);
    }
    await page.locator(TUNE).screenshot({ path: `${SHOTS}/greg-vfo-bar-2.png` });
  });

  test('the S-meter scale stays inside its box; the IQ file is a working button on the card, not in a stick\'s Source panel; the empty Bookmarks state names three ways', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await expect(page.getByTestId('sdr-connect')).toBeVisible({ timeout: 15_000 });
    // "Open an IQ file" is real:
    // exactly one, usable, described by its formats line, and nothing on
    // the card reads as pending.
    expect(await connectFileProblems(page, 'en')).toEqual([]);
    const fileButton = page.getByTestId('sdr-connect').getByRole('button', { name: message('en', 'SdrIqFile', 'open'), exact: true });
    await expect(fileButton).toBeEnabled();
    await expect(fileButton).toHaveAccessibleDescription(new RegExp(escapeRe(message('en', 'SdrIqFile', 'openHint'))));
    expect(await pendingIn(page.getByTestId('sdr-connect'))).toEqual([]);
    await pair(page);
    const overflow = await page.locator(TUNE).locator('[data-sdr-meter-reading]').evaluate(reading => {
      const meter = reading.closest('[class*="meter"]') ?? reading.parentElement;
      const scale = meter.parentElement.querySelector('[class*="scale"]');
      if (!scale) return 'no scale';
      const m = scale.parentElement.getBoundingClientRect();
      return [...scale.children].filter(c => c.getBoundingClientRect().right > m.right + 0.5).map(c => c.textContent);
    });
    expect(overflow).toEqual([]);
    await openSection(page, 'source');
    await expect(page.locator('#sdr-sec-source')).not.toContainText(/IQ file/);
    await expect(page.getByTestId('sdr-side-panel')).toContainText('No bookmarks yet. Add one with the + button above, the B key, or the bookmark button in the VFO bar.');
  });
});

test.describe('RTL-SDR acceptance: burst marks on the waterfall history', () => {
  test.use({ rtlsdrScenario: 'scanner' });
  test('the keyed 145.625 MHz carrier is listed in Events as a burst within one key cycle; the waterfall carries its mark', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(144_900_000);
    // Open for good on a desktop.
    await page.getByTestId('sdr-output-bar').getByRole('tab', { name: /^Events/ }).click();
    const rows = page.getByRole('grid', { name: 'Events' }).locator('tr[data-mark-id]');
    await expect.poll(async () => (await rows.evaluateAll(rs => rs.filter(r => r.cells[4].textContent === 'Burst' && Math.abs(Number(r.getAttribute('data-freq-hz')) - 145_625_000) < 5_000).length)), {
      message: 'no burst for the keyed carrier', timeout: 20_000,
    }).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Freeze' }).click();
    await page.locator('[data-sdr-spectrum]').screenshot({ path: `${SHOTS}/greg-burst-marks.png` });
  });
});

// ---------------------------------------------------------------------------
// More surfaces on a desktop, in en, pl, de and it, dark and
// light (light at 1440 only), through the same ledger(): the strip's overload
// badge and its open tip (the fake's `hot` scenario at a stored manual
// 19.7 dB), the SDR dock beside a guide (docked, folded to its rail, with the
// overload block, lost), ⌘K on that guide, Stations → Aviation (EPWA's
// results, the Monitor menu open), the airport labels on the spectrum and the
// band plan's airport rows after tuning EPWA's tower, and Spots → PSK (the
// prompt, a locator in use; the feed's socket goes to Playwright's route).

const DOCK_SIZES = [{ width: 1440, height: 900 }, { width: 1280, height: 800 }];
const STRIP = '[data-testid="sdr-status-bar"]';
const PANEL = '[data-testid="sdr-side-panel"]';
const DOCK = '#radio-dock';

/** Known defects: `where` / `problem` / `defect` (see KNOWN). */
const KNOWN_DOCK = [
];

for (const scheme of ['dark', 'light']) {
  test.describe(`RTL-SDR acceptance: overload, dock, ⌘K, Aviation, PSK (${scheme})`, () => {
    test.use({ colorScheme: scheme, rtlsdrScenario: 'hot', actionTimeout: 10_000 });
    for (const size of scheme === 'dark' ? DOCK_SIZES : DOCK_SIZES.slice(0, 1)) {
      for (const locale of LOCALES) {
        test(`${size.width} × ${size.height} (${locale}): overload badge, dock docked / rail / lost, ⌘K on a guide, Aviation with Monitor, airport labels, PSK`, async ({ page, rtlsdr, storage, api, axe }, testInfo) => {
          test.setTimeout(300_000);
          await api.mock('/api/pota', { json: { spots: [] } });
          await page.routeWebSocket(/pskreporter/, () => {});
          const names = namesFor(locale);
          const m = (ns, path) => message(locale, ns, path);
          const book = ledger(page, axe, testInfo, { dismissName: names.dismiss, known: KNOWN_DOCK });
          const at = what => `${scheme} ${locale} ${size.width}×${size.height} ${what}`;
          await storage.seed({ 'ats-mini-sdr-settings': hotProfile() });
          await page.setViewportSize(size);
          await pairIn(page, locale, rtlsdr);

          // The overload badge in the strip, then its tip open.
          const badge = page.getByTestId('sdr-overload').getByRole('button').first();
          await expect(badge).toBeVisible({ timeout: 10_000 });
          await book.check(at('strip with the overload badge'), { surface: STRIP });
          await badge.click();
          await expect(badge).toHaveAttribute('aria-expanded', 'true');
          await book.check(at('overload tip open'), { surface: STRIP, walk: false, dismiss: false, strip: false });
          await page.keyboard.press('Escape');
          await expect(badge).toHaveAttribute('aria-expanded', 'false');

          // The dock beside a guide: docked (with the overload block), then folded.
          const dock = await toGuides(page, locale);
          await expect(dock).toHaveAttribute('data-sdr-dock-shape', 'docked');
          await book.check(at('guide, dock docked'), { surface: DOCK });
          await dock.getByRole('button', { name: m('SdrDock', 'toggle'), expanded: true }).click();
          await expect(dock).toHaveAttribute('data-sdr-dock-shape', 'rail');
          await book.check(at('guide, dock folded to its rail'), { surface: DOCK });
          await dock.getByRole('button', { name: m('SdrDock', 'toggle'), expanded: false }).click();
          await expect(dock).toHaveAttribute('data-sdr-dock-shape', 'docked');

          // ⌘K on the guide: the dock's tuner and its two actions.
          const { dialog, field } = await openPalette(page);
          await book.check(at('⌘K on a guide'), { surface: 'dialog[open]', walk: false });
          await field.fill(locale === 'en' ? '145.5' : '145,5');
          await book.check(at('⌘K on a guide, a frequency typed'), { surface: 'dialog[open]', walk: false, dismiss: false });
          await page.keyboard.press('Escape');
          await expect(dialog).toBeHidden();

          // Back to the receiver page; Stations → Aviation, EPWA.
          await dock.locator('[data-sdr-dock-open]').click();
          await expect(page.getByTestId('sdr-workspace')).toBeVisible();
          await openSidePanel(page);
          await page.getByTestId('sdr-side-panel').getByRole('tab').nth(1).click();
          await stationsSource(page, locale, 'aviation').click();
          const epwa = await findAirport(page, locale, 'EPWA');
          await book.check(at('Aviation, EPWA'), { surface: PANEL });
          await epwa.getByRole('button', { name: `${m('SdrAviation', 'monitor.label')} EPWA` }).click();
          await book.check(at('Aviation, Monitor menu open'), { surface: PANEL, axeInclude: '[data-airport="EPWA"] [data-motion]', walk: false, dismiss: false });
          await page.keyboard.press('Escape');

          // EPWA's tower: the capture moves to the airband, the spectrum
          // labels the airport's channels, the band plan lists them.
          await epwa.locator('button[aria-label*=" TWR"]').first().click();
          const airports = page.getByTestId('sdr-airport-frequencies');
          await expect(airports).toBeVisible({ timeout: 15_000 });
          await book.check(at('spectrum with airport labels, Output with the airport rows'), { surface: '[data-testid="sdr-output-bar"]' });

          // Spots → PSK: the prompt, then a locator in use.
          await openPsk(page, locale);
          await book.check(at('Spots → PSK, prompt'), { surface: PANEL });
          await openPsk(page, locale, 'JO91');
          await book.check(at('Spots → PSK, JO91'), { surface: PANEL });

          // Lost on a guide: the dock stays with its alert.
          const dock2 = await toGuides(page, locale);
          await rtlsdr.set({ lostAfterMs: 300 });
          await expect(dock2.locator('[data-sdr-dock-lost]')).toBeVisible({ timeout: 10_000 });
          await book.check(at('guide, dock lost'), { surface: DOCK });

          await book.verdict();
        });
      }
    }
  });
}

// ---------------------------------------------------------------------------
// The file session on a desktop (uxSweep.mjs's filePass), at
// 1280 × 800, 1440 × 900 and 1920 × 1080, in en, pl, de and it (dark), and
// in en (light): the connect card with "Open an IQ file", the open dialog
// (a WAV without a centre, a raw file, invalid entries), a refusal, the
// transport bar playing / paused / 2× / ended, the rail's Source file rows,
// the chip menu and File info, Events in file time, the dock docked beside
// a guide with the file (Play/Pause) and the file lost there, the receiver
// page's lost banner, and an IQ capture's Recordings row "Open … as source".

const KNOWN_FILE = [
];

for (const scheme of ['dark', 'light']) {
  test.describe(`RTL-SDR acceptance: a file session (${scheme})`, () => {
    test.use({ colorScheme: scheme, actionTimeout: 10_000 });
    // A 10 s workbench file: its NFM bursts start after the detector's 5 s
    // warm-up (a 4 s file, looped, never gets there: every wrap restarts it).
    test.beforeAll(() => { workbenchWav({ seconds: 10 }); });
    for (const locale of scheme === 'dark' ? LOCALES : ['en']) {
      test(`${locale}: connect card, open dialog, transport bar, Source rows, chip menu, File info, Events, dock, lost, Recordings`, async ({ page, rtlsdr, axe }, testInfo) => {
        test.setTimeout(900_000);
        const names = namesFor(locale);
        const f = fileNamesFor(locale);
        const book = ledger(page, axe, testInfo, { dismissName: names.dismiss, known: KNOWN_FILE });
        const each = async (label, options = {}, { isOpen, open } = {}) => {
          for (const size of SIZES) {
            await page.setViewportSize(size);
            if (isOpen && !(await isOpen())) await open();
            await book.check(`file ${scheme} ${locale} ${size.width}×${size.height} ${label}`, options);
          }
          await page.setViewportSize(SIZES[1]);
        };
        await installIqFolder(page);
        await page.setViewportSize(SIZES[1]);
        const strip = page.getByTestId('sdr-status-bar');
        const chip = strip.getByRole('button', { name: new RegExp(`^${escapeRe(f.chipMenu)}`) });
        const outTabs = page.getByTestId('sdr-output-bar').getByRole('tab');
        await filePass(page, {
          book, locale, each, rtlsdr, workbench: workbenchWav({ seconds: 10 }),
          hooks: {
            sourceSurface: RAIL,
            sourceOpen: () => page.locator('#sdr-sec-source').isVisible(),
            openSource: () => openSection(page, 'source'),
            closeSource: async () => {},
            chipMenuOpen: async () => (await chip.getAttribute('aria-expanded')) === 'true',
            openChipMenu: async () => {
              if ((await chip.getAttribute('aria-expanded')) !== 'true') await chip.click();
              await expect(chip).toHaveAttribute('aria-expanded', 'true');
            },
            fileInfo: async () => {
              if ((await chip.getAttribute('aria-expanded')) !== 'true') await chip.click();
              await strip.getByRole('button', { name: f.fileInfo, exact: true }).click();
            },
            outputOpen: async () => true,
            openOutput: async index => {
              await outTabs.nth(index).click();
              await expect(outTabs.nth(index)).toHaveAttribute('aria-selected', 'true');
            },
            dockCheck: async (dock, label, { playing }) => {
              if (playing) await book.note(`file ${scheme} ${locale} ${label}`, await dockPlaybackProblems(page, dock, locale));
              await each(label, { surface: DOCK });
            },
            waitDockLost: dock => expect(dock.locator('[data-sdr-dock-lost]')).toBeVisible({ timeout: 15_000 }),
            backToReceiver: async dock => {
              await dock.locator('[data-sdr-dock-open]').first().click();
              await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
            },
          },
        });
        await book.verdict();
      });
    }
  });
}
