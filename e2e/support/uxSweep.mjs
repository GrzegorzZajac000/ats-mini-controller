import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect } from './test.mjs';
import { expectKnownDefect, layoutProblems } from './sdr.mjs';
import { payload, wavBytes } from '../../tests/unit/helpers/iqFileFixtures.js';

// App code (not a port).
// The UX acceptance sweep's machinery, shared by
// e2e/specs/sdr/ux-acceptance.spec.mjs, e2e/specs/sdr-tablet/ux-fit.spec.mjs
// and e2e/specs/sdr-phone/ux-fit.spec.mjs. It is the ledger of
// e2e/specs/sdr-phone/fit.spec.mjs (fit, axe, focus walk per surface), lifted
// into one module so the three specs judge by the same rules, plus one
// more rule: no SDR surface scrolls sideways inside itself either,
// the spectrum's own pan excepted.
//
// For each surface the ledger runs:
//  - fit (WCAG 1.4.10): no sideways scroll of the page, nothing on screen
//    reaching past the window's edge, no text cut by its box other than by an
//    ellipsis, no inner sideways scroller with more inside than it shows, and
//    the status strip's own rules (`layoutProblems`). The page check alone is
//    blind: base.css clips the body sideways (`overflow-x: clip`), so content
//    wider than the window is cut, never scrolled. Widths are the size the
//    test set (`page.viewportSize()`), never innerWidth (mobile emulation
//    zooms out and innerWidth grows with an overflowing page).
//  - axe finds nothing on the surface.
//  - focus is never obscured (2.4.11): Tab through the surface; after each
//    move the topmost element at the visible centre of the focused control
//    is the control or a part of it.
// Findings are collected, not thrown at the first one, so a run reports
// every defect; a known defect is pinned by its text in the spec's KNOWN
// list and asserted through expectKnownDefect.

export const SHOTS = '/tmp/ats-mini-shots';
mkdirSync(SHOTS, { recursive: true });

export const LOCALES = ['en', 'pl', 'de', 'it'];

// The Output bar's Recordings tab: after Signals, Events, RDS and Decoders
// (the e2e build carries the probe decoders, so that tab is there).
const RECORDINGS_TAB = 4;

// The names the checks reach, straight from the message files, so a reworded
// string moves with the app instead of breaking the sweep.
const MESSAGES = new URL('../../src/i18n/messages/', import.meta.url);
const cache = new Map();
export function message(locale, ns, path) {
  const key = `${locale}/${ns}`;
  if (!cache.has(key)) cache.set(key, JSON.parse(readFileSync(new URL(`${key}.json`, MESSAGES), 'utf8')));
  return path.split('.').reduce((node, part) => node?.[part], cache.get(key));
}
export const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The names a sweep presses, per locale. */
export function namesFor(locale) {
  const m = (ns, path) => message(locale, ns, path);
  return {
    // The connect card shows exactly one of the two.
    pair: new RegExp(`^(${escapeRe(m('SdrConnect', 'chooseReceiver'))}|${escapeRe(m('SdrConnect', 'pairAnother'))})$`),
    start: m('SdrScanner', 'start'),
    stop: m('SdrScanner', 'stop'),
    holding: new RegExp(`${escapeRe(m('SdrScanner', 'status.holding').split('{freq}')[0])}0?98\\.800`),
    stationsTile: m('SdrWorkspace', 'more.stations'),
    dismiss: m('Toast', 'dismiss'),
  };
}

// pairedKey of the fake's default Blog V4: vendor 0x0bda, product 0x2838, serial 00000001.
export const STICK_KEY = '3034:10296:00000001';
export const LONG_NAME = 'Regional broadcaster, northern relay, morning programme on 98.8';

/**
 * A stored profile: VFO A on the fake's RDS station (98.8 MHz, WFM, under a
 * bookmark of a long name), `vfos` VFOs in all (1 to 6, inside the capture,
 * alternating WFM and NFM after A), squelch in dB, and a scanner plan
 * that holds on 98.800 (the station never goes quiet).
 */
export function profile({ vfos = 3 } = {}) {
  const FREQS = [98_800_000, 99_600_000, 98_400_000, 99_200_000, 98_000_000, 99_900_000];
  const list = FREQS.slice(0, vfos).map((freqHz, i) => {
    const wfm = i % 2 === 0;
    return {
      freqHz,
      mode: wfm ? 'wfm' : 'nfm',
      bandwidth: wfm ? 200_000 : 12_500,
      stepHz: wfm ? 100_000 : 12_500,
      squelchEnabled: false,
      squelchDbfs: -60,
      squelchSnrDb: 10,
      ...(i === 0 ? { rdsRegion: 'europe' } : {}),
    };
  });
  return JSON.stringify({
    sticks: {
      [STICK_KEY]: {
        frameRate: 10, // layout checks need no 30 fps canvas
        vfos: list,
        activeVfoId: 'A',
        scanner: { source: 'range', fromHz: 98_700_000, toHz: 98_900_000, stepHz: 100_000, onSignal: 'stay', threshold: 'auto' },
      },
    },
    bookmarks: [
      { id: 'bm-long', name: LONG_NAME, freqHz: 98_800_000, mode: 'wfm', showOnSpectrum: false },
      { id: 'bm-aprs', name: 'APRS', freqHz: 144_800_000, mode: 'nfm', group: 'Favourites', showOnSpectrum: false },
    ],
  });
}

/** Two frames, so a resize's layout has settled. */
export const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** Finite animations done (a sliding sheet scanned mid-move gives axe nonsense). */
export const animationsDone = page => page.waitForFunction(() => document.getAnimations().every(
  a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity,
), null, { timeout: 5_000 }).catch(() => {});

/**
 * What does not fit under `root` (a selector; the whole document by
 * default) at the window width the test set: an element on screen past the
 * window's edge, text cut by its box, or a sideways scroller holding
 * more than it shows. Not on screen: no box, a visually hidden name (1 px),
 * display none, visibility hidden. One finding per outermost offender.
 */
export function fitProblems(page, root) {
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
    // The spectrum's own pan is not scroll: its overlay and rows are
    // windows onto the frequency axis by design.
    const inSpectrumWindow = el => !!el.closest('[data-testid="sdr-spectrum-overlay"], [data-testid="sdr-waterfall-row"], [data-testid="sdr-freq-axis"]');
    const insideScroller = el => {
      for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if (ox === 'auto' || ox === 'scroll') return true;
      }
      return false;
    };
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
      const style = getComputedStyle(el);
      const ox = style.overflowX;
      const scroller = ox === 'auto' || ox === 'scroll';
      // An SDR scroller with more inside than it shows scrolls sideways.
      if (scroller && !inSpectrumWindow(el) && el.closest('[data-testid^="sdr-"], [role="dialog"], dialog') && el.scrollWidth > el.clientWidth + 1) {
        problems.push(`${describe(el)} scrolls sideways: ${el.scrollWidth} > ${el.clientWidth}`);
        reported.push(el);
        continue;
      }
      if (insideScroller(el)) continue;
      // What of it is on screen: its box cut by every ancestor that clips.
      let left = box.left;
      let right = box.right;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const pox = getComputedStyle(p).overflowX;
        if (pox === 'visible') continue;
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
      if (el.dataset.testid === 'sdr-spectrum-overlay') continue;
      if (!scroller && ox !== 'visible' && style.textOverflow !== 'ellipsis' && el.clientWidth > 1 && el.scrollWidth > el.clientWidth + 1 && el.innerText.trim() !== '') {
        // innerText leaves out text set `visibility: hidden` (a band-plan
        // label its segment cannot hold is hidden that way).
        problems.push(`${describe(el)} cut: ${el.scrollWidth} > ${el.clientWidth}`);
        reported.push(el);
        continue;
      }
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
 * visible centre of its own box (WCAG 2.4.11), is off screen, or focus is
 * on <body>. Ends when focus leaves `within`, comes back to where it
 * started, or after `max` presses. Resolves to { problems, stops, ended }.
 */
export async function focusWalk(page, within, { max = 160 } = {}) {
  const problems = [];
  const seen = new Set();
  let stops = 0;
  let ended = 'max presses';
  let last = 'nothing';
  if (within) {
    await page.evaluate(sel => {
      const root = document.querySelector(sel);
      const first = [...root.querySelectorAll('button, [href], input, select, textarea, [tabindex]')]
        .find(n => n.tabIndex >= 0 && !n.disabled && n.checkVisibility());
      (first ?? root).focus();
      // A Tab press scrolls its target into view; focus() from a script may
      // not (measured: an Output tab 240 px under a 960 px window stayed there).
      (first ?? root).scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, within);
  } else {
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      const first = [...document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')]
        .find(n => n.tabIndex >= 0 && !n.disabled && n.checkVisibility() && !n.closest('[inert]'));
      first?.focus();
    });
  }
  const probe = sel => page.evaluate(sel => {
      const el = document.activeElement;
      if (!el || el === document.body) return { body: true };
      if (sel && !document.querySelector(sel)?.contains(el)) return { left: true };
      const key = el.getAttribute('data-k2-stop') ?? String(Math.random()).slice(2);
      el.setAttribute('data-k2-stop', key);
      const label = (el.getAttribute('aria-label') ?? el.labels?.[0]?.textContent ?? el.textContent ?? el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
      const name = `${el.tagName.toLowerCase()}${el.getAttribute('role') ? `[role=${el.getAttribute('role')}]` : ''} "${label}"`;
      let shown = el;
      let box = el.getBoundingClientRect();
      if (box.width <= 2 || box.height <= 2) {
        shown = el.closest('label') ?? el.labels?.[0] ?? el.parentElement;
        box = shown.getBoundingClientRect();
      }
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
      // A toast is a transient notice the user can dismiss (the fake stick's
      // main-thread load raises the drop toast at random).
      if (hit.closest('[data-inert-exempt]')?.querySelector('[role="status"]')) return { key, name, toast: true };
      // An open tip covers what is near its trigger by design: it
      // closes on Escape, blur and pointer-leave (1.4.13).
      if (hit.closest('[data-infotip-open]')) return { key, name, tip: true };
      const cover = hit.closest('[data-testid]')?.getAttribute('data-testid')
        ?? hit.closest('nav, header, footer, [role="dialog"], [role="status"], [role="alert"]')?.tagName.toLowerCase()
        ?? hit.tagName.toLowerCase();
      return { key, name, problem: `covered by ${cover} (${hit.tagName.toLowerCase()}.${String(hit.className).split(' ')[0].replace(/^.*__/, '')})` };
    }, sel);
  for (let i = 0; i < max; i++) {
    let where = await probe(within);
    // A smooth scroll (base.css) may still be bringing the control into
    // view: judge it again once the scroll has had time to land.
    if (where.problem) {
      await page.waitForTimeout(600);
      where = await probe(within);
    }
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
export async function settled(fn, ms = 2_500) {
  const end = Date.now() + ms;
  let last = await fn();
  while (last.length && Date.now() < end) {
    await new Promise(resolve => setTimeout(resolve, 150));
    last = await fn();
  }
  return last;
}

export const slug = text => text.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();

export async function dismissToasts(page, name) {
  const buttons = page.getByRole('button', { name });
  for (let n = await buttons.count(); n > 0; n -= 1) await buttons.first().click({ timeout: 1_000 }).catch(() => {});
}

/**
 * The sweep's ledger: `check` runs the three checks for one surface at the
 * current size and files what it finds under its label; `note` files a
 * spec's own findings; `verdict` asserts the ledger, each `known` pin
 * through expectKnownDefect (`{ where, problem, defect }`, the defect's text
 * describing it) and everything else as a plain expectation.
 */
export function ledger(page, axe, testInfo, { dismissName, known = [] } = {}) {
  const found = [];
  const labels = [];
  let checks = 0;
  const file = (label, problems, path, width) => {
    for (const problem of problems) found.push({ label, problem, path, width });
    appendFileSync(`${SHOTS}/findings-${slug(`${testInfo.project.name} ${testInfo.title}`).slice(0, 80)}.txt`, problems.map(p => `${label}: ${p}  [${path}]\n`).join(''));
  };
  return {
    async check(label, { surface = null, axeInclude = surface, walk = true, strip = true, dismiss = true } = {}) {
      checks += 1;
      labels.push(label);
      if (dismiss && dismissName) await dismissToasts(page, dismissName);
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
      const shot = await page.screenshot().catch(() => null);
      if (!surface) await page.evaluate(() => window.scrollTo(0, 0));
      else {
        await page.evaluate(sel => {
          const root = document.querySelector(sel);
          if (!root) return;
          for (const el of [root, ...root.querySelectorAll('*')]) if (el.scrollTop) el.scrollTop = 0;
          for (let el = root.parentElement; el && el !== document.body; el = el.parentElement) if (el.scrollTop) el.scrollTop = 0;
          // The page as a user would have it to use the surface: its top in
          // view, clear of the sticky chrome (scroll-padding-top). Left where
          // the last walk put it, a surface's buttons sat under the strip and
          // axe counted them as obscured targets.
          root.scrollIntoView({ block: 'nearest' });
          // A surface taller than the window that 'nearest' leaves alone can
          // keep its top under the sticky header and strip (the
          // connect card's file button at 834 px, 13 px of it showing, read
          // as an obscured target). In flow, its top goes to the top, below
          // the chrome (scroll-padding-top); fixed and dialog surfaces stay.
          const fixed = el => { for (let n = el; n && n !== document.body; n = n.parentElement) if (['fixed', 'sticky'].includes(getComputedStyle(n).position) || n.tagName === 'DIALOG') return true; return false; };
          // The sticky chrome's bottom: bars stuck at the window's top.
          const chrome = Math.max(0, ...[...document.querySelectorAll('body *')].filter(n => {
            const pos = getComputedStyle(n).position;
            if (pos !== 'sticky' && pos !== 'fixed') return false;
            const r = n.getBoundingClientRect();
            return r.top < 140 && r.bottom > 0 && r.height < 160 && r.width > window.innerWidth / 2;
          }).map(n => n.getBoundingClientRect().bottom));
          if (!fixed(root) && root.getBoundingClientRect().top < chrome - 0.5) root.scrollIntoView({ block: 'start' });
        }, surface);
      }
      const violations = await axe.scan(axeInclude ? { include: axeInclude } : {});
      if (violations.length) {
        let builder = new AxeBuilder({ page }).withRules(violations.map(v => v.id));
        if (axeInclude) builder = builder.include(axeInclude);
        const detail = await builder.analyze().catch(() => ({ violations: [] }));
        for (const v of detail.violations) {
          for (const node of v.nodes) problems.push(`axe: ${v.id} (${v.impact}) ${node.target.join(' ')}: ${(node.failureSummary ?? '').replace(/\s+/g, ' ').slice(0, 220)}`);
        }
        if (!detail.violations.length) problems.push(...violations.map(v => `axe: ${v.id} (${v.impact}) ${v.targets.join(' | ')}`));
      }
      if (walk) {
        const { problems: hidden, stops } = await focusWalk(page, surface);
        problems.push(...hidden.map(p => `focus: ${p}`));
        if (stops === 0) problems.push('focus: the walk reached no control');
      }
      if (problems.length) {
        const path = `${SHOTS}/${slug(`${testInfo.project.name} ${label}`)}.png`;
        if (shot) writeFileSync(path, shot);
        file(label, problems, path, width);
      }
    },
    async note(label, problems) {
      labels.push(label);
      if (!problems.length) return;
      const path = `${SHOTS}/${slug(`${testInfo.project.name} ${label}`)}.png`;
      await page.screenshot({ path }).catch(() => {});
      file(label, problems, path, page.viewportSize().width);
    },
    async verdict() {
      expect(checks + labels.length, 'the sweep checked nothing').toBeGreaterThan(0);
      testInfo.annotations.push({ type: 'checks', description: `${checks} surface checks, ${found.length} findings` });
      for (const pin of known.filter(k => labels.some(label => k.where.test(label)))) {
        const hits = found.filter(f => pin.where.test(f.label) && pin.problem.test(f.problem));
        for (const hit of hits) hit.pinned = true;
        await expectKnownDefect(pin.defect, new RegExp(escapeRe(pin.defect)), async () => {
          expect(hits.map(h => `${h.label}: ${h.problem}`), pin.defect).toEqual([]);
        });
      }
      const open = found.filter(f => !f.pinned).map(f => `${f.label}: ${f.problem}  [${f.path}]`);
      expect(open, 'layout, axe and focus findings').toEqual([]);
    },
  };
}

// ---------------------------------------------------------------------------
// More surfaces (the SDR dock on content pages, ⌘K
// there, Stations → Aviation, Spots → PSK, the overload badge, airport
// labels and the band plan's airport rows), shared by the three sweeps.

/**
 * A stored stick profile at a fixed manual 19.7 dB (the default manual
 * gain), so the fake's `hot` scenario keeps the converter clipping: in Auto
 * the app's own IF loop would clear the overload before a check.
 */
export function hotProfile() {
  return JSON.stringify({ sticks: { [STICK_KEY]: { frameRate: 10, gainMode: 'manual', gain: 19.7 } } });
}

/** The BottomBar ("Sections") item `index`: Radio · Tune · Bookmarks · Scanner · More in every locale. */
export const bottomBarItem = (page, index) => page.locator('nav').filter({ has: page.locator('ul > li') }).last().locator('ul > li').nth(index).locator('button, a').first();

/**
 * From the receiver page with a streaming stick, a client-side trip to
 * /<locale>/guides by its href (the footer's link; on phones the More
 * sheet's), in any locale; resolves to the dock once its lazy chunk is in.
 */
export async function toGuides(page, locale) {
  const href = `/${locale}/guides`;
  if (page.viewportSize().width < 640) {
    await bottomBarItem(page, 4).click();
    await page.locator(`dialog[open] a[href="${href}"]`).first().click();
  } else {
    await page.getByRole('contentinfo').locator(`a[href="${href}"]`).first().click();
  }
  await expect(page).toHaveURL(new RegExp(`${escapeRe(href)}$`));
  const dock = page.getByTestId('sdr-dock');
  await expect(dock).toBeVisible({ timeout: 15_000 });
  return dock;
}

const CHORD = process.platform === 'darwin' ? 'Meta+K' : 'Control+K';

/** ⌘K / Ctrl+K until the palette's field has focus (a press before hydration opens nothing); resolves to the palette's dialog. */
export async function openPalette(page) {
  const field = page.locator('input[role="combobox"]').filter({ visible: true }).first();
  await expect(async () => {
    if (!(await field.isVisible())) await page.keyboard.press(CHORD);
    await expect(field).toBeFocused({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  return { dialog: page.locator('dialog[open], [role="dialog"]').filter({ has: field }).first(), field };
}

/** The Stations tab's source segment (EiBi · Spots · Aviation), by its name in `locale`. */
export function stationsSource(page, locale, key) {
  return page.locator('#sdr-side-panel-stations [role="radiogroup"]').first()
    .getByRole('radio', { name: message(locale, 'SdrStations', `source.${key}`) });
}

/** Aviation: type `code`, press Find, wait for its airport block. */
export async function findAirport(page, locale, code) {
  const body = page.getByTestId('sdr-aviation');
  await expect(body.getByText(message(locale, 'SdrAviation', 'notice'))).toBeVisible();
  await body.getByRole('searchbox').fill(code);
  await body.getByRole('button', { name: message(locale, 'SdrAviation', 'search.submit') }).click();
  const airport = body.locator(`[data-airport="${code}"]`);
  await expect(airport).toBeVisible({ timeout: 15_000 });
  return airport;
}

/** Spots → PSK, then (with `grid`) a locator typed and used; resolves to the PSK body. */
export async function openPsk(page, locale, grid = null) {
  const m = path => message(locale, 'SdrStations', path);
  await stationsSource(page, locale, 'spots').click();
  await page.getByRole('radiogroup', { name: m('spots.source') })
    .getByRole('radio', { name: message(locale, 'Controller', 'stations.source.psk') }).click();
  const body = page.getByTestId('sdr-spots-psk');
  await expect(body.getByText(m('spots.psk.prompt'))).toBeVisible();
  if (grid) {
    await body.getByRole('textbox', { name: m('spots.psk.locator') }).fill(grid);
    await body.getByRole('button', { name: m('spots.psk.use') }).click();
    await expect(body.getByText(m('spots.psk.grid').replace('{grid}', grid))).toBeVisible();
  }
  return body;
}

// ---------------------------------------------------------------------------
// The file session (an IQ recording as the source), shared by
// the three sweeps. `filePass` walks one locale through its
// surfaces, each through the ledger at every size the spec gives:
//  - the connect card with its "Open an IQ file" button (a real entry,
//    no longer a pending one), the open dialog for a WAV that does not name
//    its centre (metadata: the rate) and for a raw file that names nothing
//    (rate and sample type asked), both with invalid entries, and a refusal;
//  - the workbench WAV playing (looped), its Source panel file rows, the
//    strip's chip menu and File info, Events in file time, paused, 2× (the
//    audio note), ended;
//  - the SDR dock on a guide with the file (Play/Pause), then the file made
//    unreadable there (the dock's lost state) and the receiver page's lost
//    banner;
//  - an IQ capture made on the fake stick, its Recordings row "Open … as
//    source", which opens it with no dialog.
// The presentation's own ways in come from `hooks` (desktop rail and chip,
// tablet overlay and strip, phone sheets and More).

/** An in-memory folder for showDirectoryPicker (an IQ capture needs one): just what the engine calls. */
export function installIqFolder(page) {
  return page.addInitScript(() => {
    const files = new Map();
    window.__iqFolder = files;
    const bytesOf = async data => {
      if (typeof data === 'string') return new TextEncoder().encode(data);
      if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
      if (data instanceof ArrayBuffer) return new Uint8Array(data);
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    };
    const handle = name => ({
      kind: 'file',
      name,
      async getFile() { return new File([files.get(name) ?? new Uint8Array(0)], name); },
      async createWritable() {
        let data = new Uint8Array(0);
        let size = 0;
        let pos = 0;
        const writeAt = (bytes, at) => {
          if (at + bytes.length > data.length) {
            const next = new Uint8Array(Math.max(at + bytes.length, data.length * 2));
            next.set(data);
            data = next;
          }
          data.set(bytes, at);
          size = Math.max(size, at + bytes.length);
          pos = at + bytes.length;
        };
        return {
          async write(arg) {
            if (arg && typeof arg === 'object' && 'type' in arg && !ArrayBuffer.isView(arg)) {
              if (arg.type === 'write') writeAt(await bytesOf(arg.data), arg.position ?? pos);
              else if (arg.type === 'seek') pos = arg.position;
              else if (arg.type === 'truncate') size = arg.size;
              return;
            }
            writeAt(await bytesOf(arg), pos);
          },
          async seek(position) { pos = position; },
          async truncate(n) { size = n; },
          async close() { files.set(name, data.slice(0, size)); },
          async abort() {},
        };
      },
    });
    const folder = {
      kind: 'directory',
      name: 'workbench',
      async getFileHandle(name, { create = false } = {}) {
        if (!files.has(name)) {
          if (!create) throw new DOMException(`${name} not found`, 'NotFoundError');
          files.set(name, new Uint8Array(0));
        }
        return handle(name);
      },
      async removeEntry(name) { files.delete(name); },
      async queryPermission() { return 'granted'; },
      async requestPermission() { return 'granted'; },
    };
    window.showDirectoryPicker = async () => folder;
  });
}

/** From now on every read of a file's bytes is refused (a drive pulled, a file changed on disk), until restoreFilesReadable. */
export function makeFilesUnreadable(page) {
  return page.evaluate(() => {
    const slice = Blob.prototype.slice;
    window.__readableSlice ??= slice;
    Blob.prototype.slice = function sliced(...args) {
      const part = slice.apply(this, args);
      Object.defineProperty(part, 'arrayBuffer', {
        value: () => Promise.reject(new DOMException('The file could not be read.', 'NotReadableError')),
      });
      return part;
    };
  });
}

/** Reads work again (the drive is back). */
export function restoreFilesReadable(page) {
  return page.evaluate(() => {
    if (window.__readableSlice) Blob.prototype.slice = window.__readableSlice;
    delete window.__readableSlice;
  });
}

const asFile = (name, mimeType, bytes) => ({ name, mimeType, buffer: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) });
/** A quarter second of cu8 in a plain WAV: the rate in its `fmt `, no centre anywhere (the dialog asks). */
export const plainWav = () => asFile('capture.wav', 'audio/wav', wavBytes({ format: 'cu8', rate: 1_024_000, frames: 256_000 }));
/** A quarter second of headerless cu8 whose name says nothing: rate, centre and sample type asked. */
export const rawBin = () => asFile('capture.bin', 'application/octet-stream', payload('cu8', { frames: 256_000, rate: 1_024_000 }));
/** Not an IQ recording. */
export const notIq = () => ({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not an IQ recording at all, just words') });

/** The names the file pass reaches, per locale, from the message files. */
export function fileNamesFor(locale) {
  const m = (ns, path) => message(locale, ns, path);
  const head = (ns, path) => m(ns, path).split('{')[0];
  return {
    open: m('SdrIqFile', 'open'),
    openHint: m('SdrIqFile', 'openHint'),
    title: m('SdrIqFile', 'title'),
    centre: m('SdrIqFile', 'centre'),
    rate: m('SdrIqFile', 'rateField'),
    datatype: m('SdrIqFile', 'datatype'),
    play: m('SdrIqFile', 'play'),
    cancel: m('SdrIqFile', 'cancel'),
    chooseAgain: m('SdrIqFile', 'refused.chooseAgain'),
    centreRequired: m('SdrIqFile', 'errors.centreRequired'),
    rateRequired: m('SdrIqFile', 'errors.rateRequired'),
    openAnother: m('SdrIqFile', 'lost.openAnother'),
    lostClose: m('SdrIqFile', 'lost.close'),
    lostTitle: m('SdrIqFile', 'lost.title'),
    playbackPlay: m('SdrPlayback', 'play'),
    playbackPause: m('SdrPlayback', 'pause'),
    audioNote: m('SdrPlayback', 'speed.audioNote'),
    chipMenu: m('SdrStatus', 'chip.menu'),
    fileInfo: m('SdrStatus', 'chip.fileInfo'),
    toolsFileInfo: m('SdrStatus', 'tools.fileInfo'),
    closeFile: m('SdrStatus', 'chip.closeFile'),
    ended: m('SdrStatus', 'stream.ended'),
    timeFile: m('SdrOutput', 'events.col.timeFile'),
    openAsSource: file => m('SdrOutput', 'recordings.openAsSource').replace('{file}', file),
    recordSettings: m('SdrTune', 'recordSettings.label'),
    iqMode: m('SdrRecording', 'mode.iq'),
    iqFormat: m('SdrRecording', 'iq.label'),
    sigmf: m('SdrRecording', 'iq.sigmf'),
    chooseFolder: m('SdrRecording', 'folder.choose'),
    saving: m('SdrRecording', 'folder.saving').replace('{name}', 'workbench'),
    recStarted: head('SdrStatus', 'rec.started'),
    recSaved: head('SdrStatus', 'rec.saved'),
    dockLostFile: m('SdrDock', 'rail.lostFile').split('.')[0],
  };
}

/** Open `files` through the visible button named `name` (its file chooser takes several, a SigMF pair). */
export async function chooseIqFiles(page, button, files) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.click()]);
  expect(chooser.isMultiple(), 'the IQ picker takes several files').toBe(true);
  await chooser.setFiles(files);
}

/** Record ~1.5 s of SigMF IQ on the paired stick into the in-memory folder; resolves to the saved data file's name. */
export async function recordIqCapture(page, locale) {
  const f = fileNamesFor(locale);
  await page.getByTestId('sdr-workspace').getByRole('button', { name: f.recordSettings, exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: f.recordSettings });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('radio', { name: f.iqMode, exact: true }).click();
  await dialog.getByRole('combobox', { name: f.iqFormat }).selectOption({ label: f.sigmf });
  await dialog.getByRole('button', { name: f.chooseFolder }).click();
  await expect(dialog.getByText(f.saving)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  const announcer = page.getByTestId('sdr-status-bar').getByRole('status').filter({ hasText: /\S/ });
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('r');
  await expect(page.getByTestId('sdr-status-bar').getByRole('status').filter({ hasText: f.recStarted })).toHaveCount(1);
  await page.waitForTimeout(1_500);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('r');
  const saved = page.getByTestId('sdr-status-bar').getByRole('status').filter({ hasText: f.recSaved });
  await expect(saved).toHaveCount(1, { timeout: 10_000 });
  void announcer;
  return (await saved.textContent()).slice(f.recSaved.length).split(', ')[0].trim();
}

/**
 * The dock's Play/Pause inside `scope` (its panel or sheet): there,
 * named Pause while the file plays; a press pauses it and a second plays it
 * again. Resolves to the findings.
 */
export async function dockPlaybackProblems(page, scope, locale) {
  const f = fileNamesFor(locale);
  const box = scope.locator('[data-sdr-dock-playback]').first();
  if (!(await box.isVisible())) return ['no Play/Pause in the dock'];
  const toggle = box.getByRole('button').first();
  const out = [];
  try {
    await expect(toggle).toHaveAccessibleName(f.playbackPause, { timeout: 3_000 });
    await toggle.click();
    await expect(toggle).toHaveAccessibleName(f.playbackPlay, { timeout: 3_000 });
    await toggle.click();
    await expect(toggle).toHaveAccessibleName(f.playbackPause, { timeout: 3_000 });
  } catch {
    out.push(`the dock's Play/Pause did not toggle (now "${await toggle.getAttribute('aria-label')}")`);
  }
  return out;
}

const bodyFocused = page => page.evaluate(() => document.activeElement === document.body || document.activeElement === null);

/**
 * The file pass for one locale. `hooks` (all async, page-level):
 *  - openSource(): the Source surface shown and on its section; `sourceSurface` its selector; closeSource()
 *  - openChipMenu(): the strip's chip menu open (null: no chip, the phone); fileInfo(): the File info dialog open
 *  - openOutput(index): the Output bar on tab `index` (0 Signals, 1 Events, 2 RDS, 3 Decoders (the
 *    e2e build carries the probe decoders), 4 Recordings) shown
 *  - dockCheck(dock, label, { playing }): check the dock in its shapes on the guide (the
 *    ledger's check, per size); with `playing`, its Play/Pause too (dockPlaybackProblems)
 *  - waitDockLost(dock): the dock shows the lost file
 * `each(label, options, reopen)` checks at every size (the spec's loop).
 */
export async function filePass(page, { book, locale, each, rtlsdr, hooks, workbench }) {
  const f = fileNamesFor(locale);
  const names = namesFor(locale);
  const card = page.getByTestId('sdr-connect');
  const dialog = page.getByRole('dialog', { name: f.title });
  const label = what => `file: ${what}`;

  // The connect card: a working "Open an IQ file", described by its hint.
  await page.goto(`/${locale}`);
  await expect(card).toBeVisible({ timeout: 15_000 });
  const opener = card.getByRole('button', { name: f.open, exact: true });
  await expect(opener).toBeVisible();
  const cardNotes = [];
  if ((await opener.getAttribute('aria-disabled')) === 'true') cardNotes.push('connect card: "Open an IQ file" is aria-disabled with no connect running');
  const described = await opener.evaluate(el => (el.getAttribute('aria-describedby') ?? '').split(/\s+/).map(id => document.getElementById(id)?.textContent?.trim()).join(' '));
  if (!described.includes(f.openHint)) cardNotes.push(`connect card: the button is not described by its hint ("${described}")`);
  await book.note(label('connect card, the file button'), cardNotes);
  await each(label('connect card with the file button'), { surface: '[data-testid="sdr-connect"]' });

  // The dialog for a WAV that names no centre: the rate is the file's.
  await chooseIqFiles(page, opener, plainWav());
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: f.centre })).toBeVisible();
  await each(label('open dialog, WAV without a centre'), { surface: 'dialog[open]', dismiss: false });
  await dialog.getByRole('button', { name: f.play, exact: true }).click();
  await expect(dialog.getByText(f.centreRequired)).toBeVisible();
  await each(label('open dialog, WAV, centre missing'), { surface: 'dialog[open]', dismiss: false });
  await dialog.getByRole('button', { name: f.cancel, exact: true }).click();
  await expect(dialog).toBeHidden();
  if (await bodyFocused(page)) await book.note(label('open dialog, cancelled'), ['focus on <body> after Cancel']);

  // A raw file that names nothing: rate and sample type asked too.
  await chooseIqFiles(page, opener, rawBin());
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: f.rate })).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: f.datatype })).toBeVisible();
  await each(label('open dialog, raw file'), { surface: 'dialog[open]', dismiss: false });
  await dialog.getByRole('textbox', { name: f.centre }).fill('abc');
  await dialog.getByRole('textbox', { name: f.rate }).fill('');
  await dialog.getByRole('button', { name: f.play, exact: true }).click();
  await expect(dialog.getByText(f.rateRequired)).toBeVisible();
  await each(label('open dialog, raw file, invalid entries'), { surface: 'dialog[open]', dismiss: false });
  await dialog.getByRole('button', { name: f.cancel, exact: true }).click();
  await expect(dialog).toBeHidden();

  // A refusal: one alert on the card, with Choose again.
  await chooseIqFiles(page, opener, notIq());
  await expect(card.getByRole('alert')).toHaveCount(1);
  await each(label('connect card, a refused file'), { surface: '[data-testid="sdr-connect"]' });

  // The workbench file, looped: playing.
  await chooseIqFiles(page, card.getByRole('button', { name: f.chooseAgain, exact: true }), workbench);
  const bar = page.getByTestId('sdr-playback-bar');
  await expect(bar).toBeVisible({ timeout: 20_000 });
  if (await bodyFocused(page)) await book.note(label('opened'), ['focus on <body> after the file opened']);
  const toggle = bar.locator('[data-sdr-playback-toggle]');
  const loop = bar.locator('[data-sdr-playback-loop]');
  await loop.click();
  await expect(loop).toHaveAttribute('aria-pressed', 'true');
  await each(label('transport bar, playing'), { surface: '[data-testid="sdr-playback-bar"]' });
  await each(label('workspace, a file playing'));

  await hooks.openSource();
  await each(label('Source panel, file rows'), { surface: hooks.sourceSurface, dismiss: false }, { isOpen: hooks.sourceOpen, open: hooks.openSource });
  await hooks.closeSource();

  if (hooks.openChipMenu) {
    await hooks.openChipMenu();
    await each(label('chip menu'), { surface: '[data-testid="sdr-status-bar"]', walk: false, dismiss: false, strip: false }, { isOpen: hooks.chipMenuOpen, open: hooks.openChipMenu });
    await page.keyboard.press('Escape');
  }
  await hooks.fileInfo();
  // Titled by the file's name.
  const info = page.getByRole('dialog', { name: workbench.name });
  await expect(info).toBeVisible();
  // strip: false: on a phone the dialog sits inside the strip's markup
  // (Radio tools owns it), and the strip's item rules would read it as an item.
  await each(label('File info dialog'), { surface: 'dialog[open]', dismiss: false, strip: false });
  await page.keyboard.press('Escape');
  await expect(info).toHaveCount(0);
  await page.waitForTimeout(300);
  if (await bodyFocused(page)) await book.note(label('File info closed'), ['focus on <body> after File info closed']);

  // Events in the file's time (a burst after the detector's warm-up).
  await hooks.openOutput(1);
  const grid = page.getByTestId('sdr-output-bar').getByRole('grid');
  await expect(grid.getByRole('columnheader').first()).toHaveText(f.timeFile);
  await expect(grid.locator('tr[data-mark-id]').first()).toContainText(/\d:\d\d · \d\d:\d\d:\d\d/, { timeout: 30_000 });
  await each(label('Output on Events, time in file'), { surface: '[data-testid="sdr-output-bar"]' }, { isOpen: hooks.outputOpen, open: () => hooks.openOutput(1) });
  await hooks.closeOutput?.();

  // Paused.
  await toggle.click();
  await expect(toggle).toHaveAccessibleName(f.playbackPlay);
  await each(label('transport bar, paused'), { surface: '[data-testid="sdr-playback-bar"]' });

  // 2× (the audio note), playing.
  const speed = bar.getByRole('button', { name: new RegExp(`^${escapeRe(message(locale, 'SdrPlayback', 'speed.label').split('{')[0])}`) });
  await speed.click();
  await page.getByRole('button', { name: /^2\s?×/ }).filter({ visible: true }).first().click();
  await expect(bar.getByText(f.audioNote)).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAccessibleName(f.playbackPause);
  await each(label('transport bar, 2×'), { surface: '[data-testid="sdr-playback-bar"]' });

  // Ended: the loop off, the rest of the file at 2×.
  await loop.click();
  // The strip's word (visually hidden on a phone while all is well).
  await expect(page.getByTestId('sdr-status-bar').locator('[data-stream]')).toContainText(f.ended, { timeout: 20_000 });
  await expect(toggle).toHaveAccessibleName(f.playbackPlay);
  await each(label('transport bar, ended'), { surface: '[data-testid="sdr-playback-bar"]' });

  // The dock on a guide with the file playing (Play from the end starts it over), then unreadable.
  await speed.click();
  await page.getByRole('button', { name: /^1\s?×/ }).filter({ visible: true }).first().click();
  await toggle.click();
  await expect(toggle).toHaveAccessibleName(f.playbackPause);
  await loop.click();
  const dock = await toGuides(page, locale);
  await hooks.dockCheck(dock, label('guide, dock with a file'), { playing: true });
  await makeFilesUnreadable(page);
  await hooks.waitDockLost(dock, f);
  await hooks.dockCheck(dock, label('guide, dock, the file lost'), { playing: false });

  // Back on the receiver page: the lost banner, then Close.
  await hooks.backToReceiver(dock);
  const banner = page.getByTestId('sdr-lost-banner');
  await expect(banner).toBeVisible({ timeout: 15_000 });
  await expect(banner.getByRole('alert')).toContainText(f.lostTitle);
  await each(label('lost banner, the file'));
  await banner.getByRole('button', { name: f.lostClose, exact: true }).click();
  await expect(card).toBeVisible({ timeout: 10_000 });
  await restoreFilesReadable(page);

  // An IQ capture of the stick, opened from its Recordings row.
  await card.getByRole('button', { name: names.pair }).first().click();
  await expect(page.locator('[data-sdr-freq]').first()).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);
  const saved = await recordIqCapture(page, locale);
  await hooks.openOutput(RECORDINGS_TAB);
  const openAs = page.getByRole('button', { name: f.openAsSource(saved), exact: true });
  await expect(openAs).toBeVisible();
  await each(label('Recordings, an IQ row with Open as source'), { surface: '[data-testid="sdr-output-bar"]' }, { isOpen: hooks.outputOpen, open: () => hooks.openOutput(RECORDINGS_TAB) });
  if (!(await openAs.isVisible())) await hooks.openOutput(RECORDINGS_TAB);
  await openAs.click();
  await expect(page.getByTestId('sdr-playback-bar')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('dialog', { name: f.title })).toHaveCount(0);
  await page.waitForTimeout(300);
  if (await bodyFocused(page)) await book.note(label('opened from Recordings'), ['focus on <body> after Open as source']);
}
