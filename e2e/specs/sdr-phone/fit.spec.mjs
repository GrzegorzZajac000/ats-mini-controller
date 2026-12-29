import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '../../support/test.mjs';
import { HOT_STUCK, expectKnownDefect, layoutProblems, overloadSweep } from '../../support/sdr.mjs';

// App code (not a port).
// The responsive acceptance sweep on a phone
// (project sdr-mobile: Pixel 7, touch, isMobile, a mobile UA-CH). Every
// surface the RTL-SDR mode has on a phone, at 320 × 568, 360 × 740 and
// 390 × 844, in en, pl, de and it, and the same receiver turned to 844 × 390
// (a phone in landscape gets the tablet presentation). For each surface,
// three checks:
//
//  - it fits (WCAG 1.4.10): no sideways scroll of the page, nothing on screen
//    reaching past the window's edge, no text cut by its box other than by an
//    ellipsis, and the status strip's own rules (`layoutProblems`). The page
//    check alone is blind here: base.css clips the body sideways
//    (`overflow-x: clip`), so content wider than the window is cut, never
//    scrolled, and the window's scrollWidth stays at its width.
//  - axe finds nothing on the open surface (the sheet, the menu, the page).
//  - focus is never obscured (2.4.11): Tab through the surface; after each
//    move the topmost element at the visible centre of the focused control
//    is the control or a part of it (the sticky header and strip and the
//    fixed BottomBar are the usual culprits).
//
// One paired page per locale: the states follow one another on it, and each
// is checked at every portrait size before the next opens (a resize keeps a
// sheet open). The findings are collected, not thrown at the first one, so a
// run reports every defect; a known defect is pinned by its text in KNOWN.

const SHOTS = '/tmp/ats-mini-shots';
mkdirSync(SHOTS, { recursive: true });

const PORTRAIT = [
  { width: 320, height: 568 },
  { width: 360, height: 740 },
  { width: 390, height: 844 },
];
const LANDSCAPE = { width: 844, height: 390 };
const LOCALES = ['en', 'pl', 'de', 'it'];

// The names the checks reach, straight from the message files, so a reworded
// string moves with the app instead of breaking the sweep.
const MESSAGES = new URL('../../../src/i18n/messages/', import.meta.url);
const read = (locale, ns, path) => path.split('.').reduce((node, key) => node[key], JSON.parse(readFileSync(new URL(`${locale}/${ns}.json`, MESSAGES), 'utf8')));
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const namesFor = locale => ({
  // The connect card's way to the USB picker: "Choose your
  // receiver" with no stick granted, "Pair another receiver" beside a list.
  pair: new RegExp(`^(${escape(read(locale, 'SdrConnect', 'chooseReceiver'))}|${escape(read(locale, 'SdrConnect', 'pairAnother'))})$`),
  start: read(locale, 'SdrScanner', 'start'),
  stop: read(locale, 'SdrScanner', 'stop'),
  // "Holding on {freq} · {db} dBFS": the words before the frequency.
  holding: new RegExp(`${escape(read(locale, 'SdrScanner', 'status.holding').split('{freq}')[0])}0?98\\.800`),
  stationsTile: read(locale, 'SdrWorkspace', 'more.stations'),
  dismiss: read(locale, 'Toast', 'dismiss'),
});

// pairedKey of the fake's default Blog V4: vendor 0x0bda, product 0x2838, serial 00000001.
const STICK_KEY = '3034:10296:00000001';
const LONG_NAME = 'Regional broadcaster, northern relay, morning programme on 98.8';
// VFO A on the fake's RDS station (98.8 MHz, WFM) with a bookmark of a long
// name, B and C beside it (three VFOs: the tablist shows); the scanner's plan
// is 98.7–98.9 MHz in 100 kHz steps, "Stop until I skip", so a scan holds on
// 98.800 (the station never goes quiet) and stays there.
const PROFILE = JSON.stringify({
  sticks: {
    [STICK_KEY]: {
      frameRate: 10, // layout checks need no 30 fps canvas
      vfos: [
        { freqHz: 98_800_000, mode: 'wfm', bandwidth: 200_000, stepHz: 100_000, squelch: 0, rdsRegion: 'europe' },
        { freqHz: 99_600_000, mode: 'wfm', bandwidth: 200_000, stepHz: 100_000, squelch: 0 },
        { freqHz: 98_400_000, mode: 'nfm', bandwidth: 12_500, stepHz: 12_500, squelch: 0 },
      ],
      activeVfoId: 'A',
      scanner: { source: 'range', fromHz: 98_700_000, toHz: 98_900_000, stepHz: 100_000, onSignal: 'stay', threshold: 'auto' },
    },
  },
  bookmarks: [
    { id: 'bm-long', name: LONG_NAME, freqHz: 98_800_000, mode: 'wfm', showOnSpectrum: false },
    { id: 'bm-aprs', name: 'APRS', freqHz: 144_800_000, mode: 'nfm', group: 'Favourites', showOnSpectrum: false },
  ],
});

/**
 * Known defects, pinned: `where` matches the finding's label
 * ("pl 320×568 More sheet"), `problem` its text; `defect` is what the report
 * calls it. When the fix lands the
 * entry goes and the plain check covers it again.
 */
const KNOWN = [
];

/** Two frames, so a resize's layout has settled. */
const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** Finite animations done (a sliding sheet scanned mid-move gives axe nonsense). */
const animationsDone = page => page.waitForFunction(() => document.getAnimations().every(
  a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity,
), null, { timeout: 5_000 }).catch(() => {});

/**
 * What does not fit under `root` (a selector; the whole document by
 * default) at the window width the test set, `width`: an element on screen
 * past the window's edge, or text cut by its box. Inside a sideways scroller
 * (overflow-x auto or scroll, a tab row that scrolls on purpose) only the
 * scroller itself counts. Not on screen: no box, a visually hidden name
 * (1 px), display none, visibility hidden. One finding per outermost
 * offender (its children are not listed again).
 */
function fitProblems(page, root) {
  const width = page.viewportSize().width;
  return page.evaluate(([sel, viewWidth]) => {
    const problems = [];
    const top = sel ? document.querySelector(sel) : document.body;
    if (!top) return [`${sel} not found`];
    const describe = el => {
      const id = el.getAttribute('data-testid');
      const label = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
      const cls = String(el.className?.baseVal ?? el.className ?? '').split(' ')[0].replace(/^.*__/, '').replace(/_+[A-Za-z0-9-]{5}$/, '');
      return `${el.tagName.toLowerCase()}${id ? `[${id}]` : ''}${cls ? `.${cls}` : ''} "${label}"`;
    };
    const reported = [];
    const inReported = el => reported.some(r => r.contains(el));
    const insideScroller = el => {
      for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if (ox === 'auto' || ox === 'scroll') return true;
      }
      return false;
    };
    // The page scrolls sideways (something escaped the body's clip): name
    // the outermost elements that reach past the window, clipped or not.
    if (!sel && document.documentElement.scrollWidth > viewWidth) {
      const wide = [...document.body.querySelectorAll('*')].filter(el => el.getBoundingClientRect().right > viewWidth + 0.5);
      for (const el of wide.filter(el => !wide.some(other => other !== el && other.contains(el))).slice(0, 4)) {
        const r = el.getBoundingClientRect();
        problems.push(`${describe(el)} reaches ${Math.round(r.right)} of ${viewWidth} (page scrolls sideways)`);
      }
    }
    for (const el of [top, ...top.querySelectorAll('*')]) {
      if (el === document.body) continue; // it clips sideways by design (base.css)
      if (!el.checkVisibility({ visibilityProperty: true })) continue;
      if (el.closest('[aria-hidden="true"]') && el.tagName === 'svg') continue;
      const box = el.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1) continue;
      if (inReported(el)) continue;
      if (insideScroller(el)) continue;
      const style = getComputedStyle(el);
      // What of it is on screen: its box cut by every ancestor that clips
      // (a label outside the spectrum's view is hidden by the overlay, not
      // past the window). Wholly clipped away, it is not on screen.
      let left = box.left;
      let right = box.right;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if (ox === 'visible') continue;
        const r = p.getBoundingClientRect();
        left = Math.max(left, r.left);
        right = Math.min(right, r.right);
      }
      if (right - left < 1) continue;
      if (right > viewWidth + 0.5 || left < -0.5) {
        problems.push(`${describe(el)} past the window: ${Math.round(left)}–${Math.round(right)} of ${viewWidth}`);
        reported.push(el);
        continue;
      }
      // The spectrum's overlay is a window onto the frequency axis: a VFO's
      // label or a marker outside the view sits outside its box and is cut
      // by design (the "off-screen" edge buttons stand for them).
      if (el.dataset.testid === 'sdr-spectrum-overlay') continue;
      const ox = style.overflowX;
      const scroller = ox === 'auto' || ox === 'scroll';
      // Cut by its own box: hidden or clipped overflow, wider content, no ellipsis.
      if (!scroller && ox !== 'visible' && style.textOverflow !== 'ellipsis' && el.clientWidth > 1 && el.scrollWidth > el.clientWidth + 1 && el.textContent.trim() !== '') {
        problems.push(`${describe(el)} cut: ${el.scrollWidth} > ${el.clientWidth}`);
        reported.push(el);
        continue;
      }
      // A scroller wider than the window is the page's problem too.
      if (scroller && box.right > viewWidth + 0.5) {
        problems.push(`${describe(el)} scroller past the window`);
        reported.push(el);
      }
    }
    return problems;
  }, [root ?? null, width]);
}

/**
 * Tab through `within` (a selector; the whole page when null) and report
 * every stop where the focused control is not the topmost thing at the
 * visible centre of its own box (WCAG 2.4.11), or is off screen, or focus is
 * on <body>. The walk ends when focus leaves `within`, comes back to where
 * it started, or after `max` presses. Resolves to { problems, stops }.
 */
async function focusWalk(page, within, { max = 160 } = {}) {
  const problems = [];
  const seen = new Set();
  let stops = 0;
  let ended = 'max presses';
  let last = 'nothing';
  if (within) {
    // Start on the surface's first control (a sheet puts focus on itself or
    // on its first control when it opens; a walk from the top is the same).
    await page.evaluate(sel => {
      const root = document.querySelector(sel);
      const first = [...root.querySelectorAll('button, [href], input, select, textarea, [tabindex]')]
        .find(n => n.tabIndex >= 0 && !n.disabled && n.checkVisibility());
      (first ?? root).focus();
    }, within);
  } else {
    // The page's first stop (the skip link), focused directly: after a blur
    // Tab would start from the last focus position, mid-page.
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      const first = [...document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')]
        .find(n => n.tabIndex >= 0 && !n.disabled && n.checkVisibility() && !n.closest('[inert]'));
      first?.focus();
    });
  }
  for (let i = 0; i < max; i++) {
    const where = await page.evaluate(sel => {
      const el = document.activeElement;
      if (!el || el === document.body) return { body: true };
      if (sel && !document.querySelector(sel)?.contains(el)) return { left: true };
      const key = el.getAttribute('data-k2-stop') ?? String(Math.random()).slice(2);
      el.setAttribute('data-k2-stop', key);
      const label = (el.getAttribute('aria-label') ?? el.labels?.[0]?.textContent ?? el.textContent ?? el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
      const name = `${el.tagName.toLowerCase()}${el.getAttribute('role') ? `[role=${el.getAttribute('role')}]` : ''} "${label}"`;
      // A control hidden visually (a radio under its label) is judged by its label.
      let shown = el;
      let box = el.getBoundingClientRect();
      if (box.width <= 2 || box.height <= 2) {
        shown = el.closest('label') ?? el.labels?.[0] ?? el.parentElement;
        box = shown.getBoundingClientRect();
      }
      // The part of it its scroll boxes and the window show.
      let left = box.left;
      let right = box.right;
      let topY = box.top;
      let bottom = box.bottom;
      for (let p = shown.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
        const style = getComputedStyle(p);
        if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
        const r = p.getBoundingClientRect();
        left = Math.max(left, r.left);
        right = Math.min(right, r.right);
        topY = Math.max(topY, r.top);
        bottom = Math.min(bottom, r.bottom);
      }
      left = Math.max(left, 0);
      topY = Math.max(topY, 0);
      right = Math.min(right, document.documentElement.clientWidth);
      bottom = Math.min(bottom, window.innerHeight);
      if (right - left < 1 || bottom - topY < 1) return { key, name, problem: 'off screen' };
      const hit = document.elementFromPoint((left + right) / 2, (topY + bottom) / 2);
      if (!hit) return { key, name, problem: 'nothing at its centre' };
      if (hit === shown || shown.contains(hit) || hit.contains(shown) || el.contains(hit) || hit.closest('label')?.contains(el)) return { key, name };
      // A toast is a transient notice the user can dismiss, and on this
      // page the fake stick's main-thread load raises the drop toast at
      // random: dismissed before each check, a new one is not a finding.
      if (hit.closest('[data-inert-exempt]')?.querySelector('[role="status"]')) return { key, name, toast: true };
      const cover = hit.closest('[data-testid]')?.getAttribute('data-testid')
        ?? hit.closest('nav, header, footer, [role="dialog"], [role="status"], [role="alert"]')?.tagName.toLowerCase()
        ?? hit.tagName.toLowerCase();
      return { key, name, problem: `covered by ${cover} (${hit.tagName.toLowerCase()}.${String(hit.className).split(' ')[0].replace(/^.*__/, '')})` };
    }, within);
    // Past a modal sheet's last control Tab leaves the document (the page
    // under it is inert): the walk is over, focus did not fall on <body>.
    if (where.body) { ended = `<body> after ${last}`; break; }
    if (where.left) { ended = `left the surface after ${last}`; break; }
    if (seen.has(where.key)) { ended = `back on ${where.name}`; break; }
    last = where.name;
    seen.add(where.key);
    stops += 1;
    if (where.problem) problems.push(`${where.name} ${where.problem}`);
    await page.keyboard.press('Tab');
  }
  await page.evaluate(() => document.querySelectorAll('[data-k2-stop]').forEach(n => n.removeAttribute('data-k2-stop')));
  return { problems, stops, ended };
}

/** Poll `fn` until it reports nothing or `ms` passed; resolves to the last report. */
async function settled(fn, ms = 2_500) {
  const end = Date.now() + ms;
  let last = await fn();
  while (last.length && Date.now() < end) {
    await new Promise(resolve => setTimeout(resolve, 150));
    last = await fn();
  }
  return last;
}

function slug(text) {
  return text.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
}

/**
 * The sweep's ledger: `check` runs the three checks for one surface at the
 * current size and files what it finds under its label; `verdict` turns the
 * ledger into assertions at the end, the KNOWN pins through
 * expectKnownDefect and everything else as a plain expectation.
 */
function ledger(page, axe, testInfo, dismissName) {
  const found = [];
  const labels = [];
  let checks = 0;
  return {
    async check(label, { surface = null, axeInclude = surface, walk = true, strip = true, dismiss = true } = {}) {
      checks += 1;
      labels.push(label);
      // Not on a non-modal overlay: a press on a toast is focus leaving it,
      // which closes it. Those surfaces dismiss before they open.
      if (dismiss) await dismissToasts(page, dismissName);
      await frames(page);
      await animationsDone(page);
      const problems = [];
      const width = page.viewportSize().width;
      const layout = await settled(async () => {
        const lp = await layoutProblems(page);
        const fit = await fitProblems(page, null);
        return [...lp.page, ...(strip && !lp.strip.includes('strip not found') ? lp.strip.map(p => `strip: ${p}`) : []), ...fit];
      });
      problems.push(...layout.map(p => `fit: ${p}`));
      // The picture of the surface as the checks found it (the walk may close it).
      const shot = await page.screenshot().catch(() => null);
      // A page surface is scanned from the top: under the fixed BottomBar
      // axe counts whatever it covers at the moment as an obscured target,
      // which made the verdict depend on where the last walk left the page.
      if (!surface) await page.evaluate(() => window.scrollTo(0, 0));
      // The same for a sheet: the previous size's focus walk leaves it
      // scrolled, and a target that happens to sit under its sticky tab bar
      // read as obscured (the Italian Calibrate link, 5 px showing).
      else {
        await page.evaluate(sel => {
          const root = document.querySelector(sel);
          if (!root) return;
          for (const el of [root, ...root.querySelectorAll('*')]) if (el.scrollTop) el.scrollTop = 0;
          // Its own scroll boxes only: never the page (a menu placed at a
          // press would leave the window with it).
          for (let el = root.parentElement; el && el !== document.body; el = el.parentElement) if (el.scrollTop) el.scrollTop = 0;
        }, surface);
      }
      const violations = await axe.scan(axeInclude ? { include: axeInclude } : {});
      if (violations.length) {
        // The fixture's summary names the nodes; the report needs why.
        let builder = new AxeBuilder({ page }).withRules(violations.map(v => v.id));
        if (axeInclude) builder = builder.include(axeInclude);
        const detail = await builder.analyze().catch(() => ({ violations: [] }));
        for (const v of detail.violations) {
          for (const node of v.nodes) problems.push(`axe: ${v.id} (${v.impact}) ${node.target.join(' ')}: ${(node.failureSummary ?? '').replace(/\s+/g, ' ').slice(0, 220)}`);
        }
        if (!detail.violations.length) problems.push(...violations.map(v => `axe: ${v.id} (${v.impact}) ${v.targets.join(' | ')}`));
      }
      if (walk) {
        const { problems: hidden, stops, ended } = await focusWalk(page, surface);
        problems.push(...hidden.map(p => `focus: ${p}`));
        if (stops === 0) problems.push('focus: the walk reached no control');
      }
      if (problems.length) {
        const path = `${SHOTS}/${slug(`${testInfo.project.name} ${label}`)}.png`;
        if (shot) writeFileSync(path, shot);
        for (const problem of problems) found.push({ label, problem, path, width });
        appendFileSync(`${SHOTS}/findings-${slug(testInfo.title).slice(0, 40)}.txt`, problems.map(p => `${label}: ${p}  [${path}]\n`).join(''));
      }
    },
    /** Files problems a spec found with a check of its own. */
    async note(label, problems) {
      labels.push(label);
      const path = `${SHOTS}/${slug(`${testInfo.project.name} ${label}`)}.png`;
      await page.screenshot({ path }).catch(() => {});
      for (const problem of problems) found.push({ label, problem, path, width: page.viewportSize().width });
      appendFileSync(`${SHOTS}/findings-${slug(testInfo.title).slice(0, 40)}.txt`, problems.map(p => `${label}: ${p}  [${path}]\n`).join(''));
    },
    /** Asserts the ledger: each KNOWN pin through expectKnownDefect, then nothing else may be left. */
    async verdict() {
      expect(checks, 'the sweep checked nothing').toBeGreaterThan(0);
      testInfo.annotations.push({ type: 'checks', description: `${checks} surface checks, ${found.length} findings` });
      // A pin is judged only in a test that looked where it points.
      for (const pin of KNOWN.filter(known => labels.some(label => known.where.test(label)))) {
        const hits = found.filter(f => pin.where.test(f.label) && pin.problem.test(f.problem));
        for (const hit of hits) hit.pinned = true;
        await expectKnownDefect(pin.defect, new RegExp(escape(pin.defect)), async () => {
          expect(hits.map(h => `${h.label}: ${h.problem}`), pin.defect).toEqual([]);
        });
      }
      const open = found.filter(f => !f.pinned).map(f => `${f.label}: ${f.problem}  [${f.path}]`);
      expect(open, 'layout, axe and focus findings').toEqual([]);
    },
  };
}

async function dismissToasts(page, name) {
  const buttons = page.getByRole('button', { name });
  for (let n = await buttons.count(); n > 0; n -= 1) await buttons.first().click().catch(() => {});
}

/** The BottomBar ("Sections"): Radio · Tune · Bookmarks · Scanner · More, in that order in every locale. */
const barItem = (page, index) => page.locator('nav').filter({ has: page.locator('ul > li') }).last().locator('ul > li').nth(index).locator('button, a').first();
// A phone sheet (MobileSheet: role dialog, aria-modal) or the shell's More
// sheet (a native modal <dialog>).
const SHEET = 'dialog[open], [role="dialog"][aria-modal="true"]';
const sheet = page => page.locator(SHEET);

async function pairPhone(page, rtlsdr, names) {
  await page.getByTestId('sdr-connect').getByRole('button', { name: names.pair }).first().click();
  await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-sdr-freq]').first()).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { message: 'the stick never streamed', timeout: 15_000 }).toBeGreaterThan(0);
}

async function closeSheet(page) {
  // Escape is the sheet's own listener: focus has to be in it (a walk may
  // have left it on the browser's chrome, past the inert page).
  await sheet(page).evaluate(dialog => (dialog.querySelector('button') ?? dialog).focus());
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
}

/** Each portrait size in turn, `open` re-run when the surface is gone (a menu closes on a resize). */
async function atEachSize(page, book, label, options, { isOpen, open } = {}) {
  for (const size of PORTRAIT) {
    await page.setViewportSize(size);
    if (isOpen && !(await isOpen())) await open();
    await book.check(`${label} ${size.width}×${size.height}`, options);
  }
}

/**
 * The short-height strip: at heights of 480 px and less its section
 * buttons hide their words (the name stays) and are 44 px or more.
 */
function shortStripProblems(page) {
  return page.evaluate(sel => {
    const problems = [];
    const buttons = document.querySelectorAll(`${sel} button`);
    // The toggle and three sections (Display and Recording left the rail).
    if (buttons.length !== 4) problems.push(`the strip has ${buttons.length} buttons, not the toggle and three sections`);
    for (const button of buttons) {
      const box = button.getBoundingClientRect();
      const name = button.getAttribute('aria-label') ?? button.textContent.trim();
      if (!name) problems.push('a strip button has no name');
      if (box.width < 44 || box.height < 44) problems.push(`"${name}" is ${Math.round(box.width)} × ${Math.round(box.height)} px`);
      const words = [...button.querySelectorAll('span')].filter(span => span.textContent.trim() && span.checkVisibility() && span.getBoundingClientRect().width > 1);
      if (words.length) problems.push(`"${name}" shows its words at a short height`);
    }
    return problems;
  }, '[data-testid="sdr-settings-strip"]');
}

test.describe('RTL-SDR on a phone: the responsive sweep', () => {
  test.use({ rtlsdrScenario: 'rds' });

  for (const locale of LOCALES) {
    test(`portrait 320, 360, 390 px (${locale}): every surface fits, axe finds nothing, focus is never hidden`, async ({ page, rtlsdr, storage, axe }, testInfo) => {
      test.setTimeout(600_000);
      const names = namesFor(locale);
      const book = ledger(page, axe, testInfo, names.dismiss);
      await storage.seed({ 'ats-mini-sdr-settings': PROFILE });
      await page.setViewportSize(PORTRAIT[0]);
      await page.goto(`/${locale}`);
      await expect(page.getByTestId('sdr-connect')).toBeVisible();
      await atEachSize(page, book, `${locale} connect card`, {});

      await page.setViewportSize(PORTRAIT[2]);
      await pairPhone(page, rtlsdr, names);
      const tune = page.getByTestId('sdr-tune-section');
      await expect(tune.getByRole('tab')).toHaveCount(3);
      await expect(tune.getByText(LONG_NAME, { exact: true })).toBeVisible();
      await expect(tune.getByText(/^RADIO 98/)).toBeVisible({ timeout: 15_000 });
      await atEachSize(page, book, `${locale} Radio view, three VFOs, RDS and a bookmark name`, {});

      // The sheets from the BottomBar, from More and from the Radio view.
      await barItem(page, 1).click();
      await expect(sheet(page)).toBeVisible();
      await atEachSize(page, book, `${locale} Tune sheet`, { surface: SHEET });
      await closeSheet(page);

      await barItem(page, 2).click();
      await expect(sheet(page)).toBeVisible();
      await expect(sheet(page).getByText(LONG_NAME, { exact: true })).toBeVisible();
      await atEachSize(page, book, `${locale} Bookmarks sheet`, { surface: SHEET });
      await closeSheet(page);

      await barItem(page, 3).click();
      await expect(sheet(page)).toBeVisible();
      await sheet(page).getByRole('button', { name: names.start }).click();
      await expect(sheet(page).getByText(names.holding).first()).toBeVisible({ timeout: 15_000 });
      await atEachSize(page, book, `${locale} Scanner sheet, holding`, { surface: SHEET });
      await sheet(page).getByRole('button', { name: names.stop, exact: true }).click();
      await closeSheet(page);

      await barItem(page, 4).click();
      await expect(sheet(page)).toBeVisible();
      await atEachSize(page, book, `${locale} More sheet`, { surface: SHEET });
      await sheet(page).getByRole('button', { name: names.stationsTile, exact: true }).click();
      await expect(sheet(page)).toBeVisible();
      await expect(page).toHaveURL(/#stations$/);
      await atEachSize(page, book, `${locale} Stations sheet`, { surface: SHEET });
      // Escape from Stations goes back to More; a second one closes More.
      await sheet(page).evaluate(dialog => (dialog.querySelector('button') ?? dialog).focus());
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      if (await sheet(page).count()) await closeSheet(page);

      await page.locator('[data-sdr-open-settings]').click();
      await expect(sheet(page)).toBeVisible();
      const tabs = sheet(page).getByRole('tab');
      // Three since Display and Recording left the rail.
      await expect(tabs).toHaveCount(3);
      for (let i = 0; i < 3; i++) {
        await tabs.nth(i).click();
        await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true');
        const tabName = (await tabs.nth(i).textContent()).trim();
        await atEachSize(page, book, `${locale} Receiver settings on ${tabName}`, { surface: SHEET });
      }
      await closeSheet(page);

      // The spectrum's actions menu, from the keyboard (the long press is the spec).
      const overlay = page.getByTestId('sdr-spectrum-overlay');
      const actions = page.getByTestId('sdr-spectrum-actions');
      const openActions = async () => {
        await overlay.focus();
        await page.keyboard.press('Shift+F10');
        await expect(actions).toBeVisible();
      };
      await openActions();
      await atEachSize(page, book, `${locale} spectrum actions menu`, { surface: '[data-testid="sdr-spectrum-actions"]' }, { isOpen: () => actions.isVisible(), open: openActions });
      if (await actions.isVisible()) await page.keyboard.press('Escape');

      // One VFO: B and C removed (Delete on a focused tab). The tab row stays:
      // one tab, with Add and Remove beside it on
      // its line.
      await page.setViewportSize(PORTRAIT[2]);
      for (const index of [2, 1]) await tune.getByRole('tab').nth(index).press('Delete');
      await expect(tune.getByRole('tab')).toHaveCount(1);
      const rowButtons = tune.locator('[class*="vfoButtons"] button');
      await expect(rowButtons).toHaveCount(2);
      const tabBox = await tune.getByRole('tab').boundingBox();
      for (const button of await rowButtons.all()) {
        const box = await button.boundingBox();
        expect(Math.abs((box.y + box.height / 2) - (tabBox.y + tabBox.height / 2)), 'Add / Remove are not on the tab\'s line').toBeLessThanOrEqual(12);
      }
      await dismissToasts(page, names.dismiss);
      await atEachSize(page, book, `${locale} Radio view, one VFO`, {});

      // The lost banner.
      await rtlsdr.set({ lostAfterMs: 300 });
      await expect(page.getByTestId('sdr-lost-banner')).toBeVisible({ timeout: 10_000 });
      await atEachSize(page, book, `${locale} lost banner`, {});

      await book.verdict();
    });

    test(`landscape 844 × 390 (${locale}): the tablet presentation fits, axe finds nothing, focus is never hidden`, async ({ page, rtlsdr, storage, axe }, testInfo) => {
      test.setTimeout(600_000);
      const names = namesFor(locale);
      const book = ledger(page, axe, testInfo, names.dismiss);
      const at = label => `${locale} ${label} 844×390`;
      await storage.seed({ 'ats-mini-sdr-settings': PROFILE });
      await page.setViewportSize(LANDSCAPE);
      await page.goto(`/${locale}`);
      await expect(page.getByTestId('sdr-connect')).toBeVisible();
      await book.check(at('connect card'));
      await pairPhone(page, rtlsdr, names);
      await expect(page.getByTestId('sdr-status-bar')).toHaveAttribute('data-presentation', 'tablet');
      await book.check(at('workspace, short-height strip'));
      const short = await settled(() => shortStripProblems(page));
      if (short.length) await book.note(at('short-height strip'), short.map(p => `strip: ${p}`));

      const rail = page.getByTestId('sdr-settings-rail');
      // Display and Recording left the rail.
      for (const section of ['source', 'radio', 'audio']) {
        const open = async () => {
          await page.locator(`[data-testid="sdr-settings-strip"] [data-sdr-rail-section="${section}"]`).click();
          await expect(rail).toBeVisible();
          await expect(rail.locator(`[data-sdr-rail-trigger="${section}"]`)).toHaveAttribute('aria-expanded', 'true');
        };
        await dismissToasts(page, names.dismiss);
        await open();
        await book.check(at(`settings overlay on ${section}`), { surface: '[data-testid="sdr-settings-rail"]', dismiss: false });
        if (await rail.isVisible()) await page.keyboard.press('Escape');
        await expect(rail).toBeHidden();
      }

      const panel = page.getByTestId('sdr-side-panel');
      for (let index = 0; index < 3; index++) {
        await dismissToasts(page, names.dismiss);
        if (!(await panel.isVisible())) await page.getByTestId('sdr-side-toggle').click();
        await expect(panel).toBeVisible();
        const tab = panel.getByRole('tab').nth(index);
        await tab.click();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        const tabName = (await tab.textContent()).trim();
        await book.check(at(`drawer on ${tabName}`), { surface: '[data-testid="sdr-side-panel"]', dismiss: false });
      }
      if (await panel.isVisible()) await page.keyboard.press('Escape');

      await rtlsdr.set({ lostAfterMs: 300 });
      await expect(page.getByTestId('sdr-lost-banner')).toBeVisible({ timeout: 10_000 });
      await book.check(at('lost banner'));

      await book.verdict();
    });
  }

  test('rotation: Bookmarks sheet ↔ the drawer on Bookmarks, the settings sheet on Audio ↔ the overlay on Audio; no sideways scroll after each turn', async ({ page, rtlsdr, storage }) => {
    test.setTimeout(120_000);
    const names = namesFor('en');
    await storage.seed({ 'ats-mini-sdr-settings': PROFILE });
    await page.setViewportSize(PORTRAIT[2]);
    await page.goto('/en');
    await pairPhone(page, rtlsdr, names);
    const noSideways = async label => {
      await frames(page);
      expect(await settled(async () => [...(await layoutProblems(page)).page, ...await fitProblems(page, null)]), label).toEqual([]);
    };
    const panel = page.getByTestId('sdr-side-panel');
    const rail = page.getByTestId('sdr-settings-rail');

    await barItem(page, 2).click();
    await expect(page.getByRole('dialog', { name: 'Bookmarks' })).toBeVisible();
    await noSideways('the Bookmarks sheet at 390 × 844');
    await page.setViewportSize(LANDSCAPE);
    await frames(page);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute('data-presentation', 'drawer');
    await expect(panel.getByRole('tab', { name: /^Bookmarks/ })).toHaveAttribute('aria-selected', 'true');
    await noSideways('the drawer on Bookmarks at 844 × 390');
    await page.setViewportSize(PORTRAIT[2]);
    await frames(page);
    await expect(page.getByRole('dialog', { name: 'Bookmarks' })).toBeVisible();
    await expect(panel).toHaveAttribute('data-presentation', 'sheet');
    await noSideways('the Bookmarks sheet again at 390 × 844');
    await closeSheet(page);

    await page.locator('[data-sdr-open-settings]').click();
    const settings = page.getByRole('dialog', { name: 'Receiver settings' });
    await expect(settings).toBeVisible();
    await settings.getByRole('tab', { name: /^Audio/ }).click();
    await expect(settings.getByRole('tab', { name: /^Audio/ })).toHaveAttribute('aria-selected', 'true');
    await page.setViewportSize(LANDSCAPE);
    await frames(page);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(rail).toBeVisible();
    await expect(rail).toHaveAttribute('data-presentation', 'overlay');
    await expect(rail.locator('[data-sdr-rail-trigger="audio"]')).toHaveAttribute('aria-expanded', 'true');
    await noSideways('the settings overlay on Audio at 844 × 390');
    await page.setViewportSize(PORTRAIT[2]);
    await frames(page);
    await expect(settings).toBeVisible();
    await expect(settings.getByRole('tab', { name: /^Audio/ })).toHaveAttribute('aria-selected', 'true');
    await noSideways('the settings sheet on Audio again at 390 × 844');
  });
});

// The ADC overload badge: with REC and while samples
// drop, in English, Polish and German, the strip and the page fit, the badge
// sits inside the window and its panel, opened, does too.
test.describe('RTL-SDR on a phone: the overload badge fits', () => {
  test.describe('overloaded', () => {
    test.use({ rtlsdrScenario: 'hot', rtlsdrConfig: HOT_STUCK });
    test('320 to 639 px, en, pl and de with and without REC', async ({ page, rtlsdr }) => {
      test.setTimeout(240_000);
      const findings = await overloadSweep(page, rtlsdr, {
        widths: [320, 360, 390, 639],
        steps: [{ locale: 'en' }, { locale: 'en', rec: true }, { locale: 'pl', rec: true }, { locale: 'de', rec: true }],
      });
      expect(findings).toEqual([]);
    });
  });
  test.describe('overloaded while samples drop', () => {
    test.use({ rtlsdrScenario: 'hot', rtlsdrConfig: { ...HOT_STUCK, throughput: 0.5 } });
    test('320 to 639 px, pl and de, then with REC', async ({ page, rtlsdr }) => {
      test.setTimeout(240_000);
      const findings = await overloadSweep(page, rtlsdr, {
        widths: [320, 360, 390, 639],
        steps: [{ locale: 'pl' }, { locale: 'pl', rec: true }, { locale: 'de', rec: true }],
        dropping: true,
      });
      expect(findings).toEqual([]);
    });
  });
});
