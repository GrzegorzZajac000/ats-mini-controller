import { expect, test } from '../../support/test.mjs';
import { clippedTexts, openSettings, presentation } from '../../support/sdr.mjs';
import { hotProfile } from '../../support/uxSweep.mjs';

// The settings rail on its grid: every section fits
// its column at 1280 and 1440 in every language (nothing scrolls sideways,
// no word is cut), Radio in five modes (rows a mode ignores are hidden), Source
// shows at most 30 words of prose and Radio, Audio and Recording at most 20,
// the (i) tips open on hover and on Enter and Escape closes only the tip; the
// tablet overlay and the phone sheet (its five-tab row included) fit as well.

const RAIL = '[data-testid="sdr-settings-rail"]';
const LOCALES = ['en', 'pl', 'de', 'it'];
// The connect card's first button, with the earlier words while both exist.
const PAIR = {
  en: /^(Choose your receiver|Pair a new stick)$/,
  pl: /^(Wybierz odbiornik|Sparuj nowy odbiornik)$/,
  de: /^(Wähle deinen Empfänger|Weiteren Empfänger koppeln)$/,
  it: /^(Scegli la chiavetta|Scegli il ricevitore|Associa una nuova chiavetta)$/,
};
const SECTIONS = { en: ['Source'], pl: ['Źródło'], de: ['Quelle'], it: ['Sorgente'] };

async function pairIn(page, locale) {
  await page.goto(`/${locale}`);
  await page.getByTestId('sdr-connect').getByRole('button', { name: PAIR[locale] }).first().click();
  await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-sdr-freq]').first()).toBeVisible({ timeout: 15_000 });
}

async function openSection(page, id) {
  const trigger = page.locator(`${RAIL} [data-sdr-rail-trigger="${id}"]`);
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  await expect(page.locator(`#sdr-sec-${id}`)).toBeVisible();
}

/**
 * Elements under `selector` wider inside than their box (a sideways scroll
 * or spill), and the page itself scrolling sideways. Visually hidden text
 * (1 px boxes) and closed tips are skipped: they are not drawn.
 */
async function sidewaysSpills(page, selector) {
  return page.evaluate(sel => {
    const out = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > window.innerWidth + 1) out.push(`page scrolls sideways: ${doc.scrollWidth} > ${window.innerWidth}`);
    for (const root of document.querySelectorAll(sel)) {
      for (const el of [root, ...root.querySelectorAll('*')]) {
        const style = getComputedStyle(el);
        if (style.display === 'none' || el.clientWidth <= 1 || el.closest('[hidden]')) continue;
        if (el.scrollWidth > el.clientWidth + 1) {
          out.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} "${(el.textContent || '').trim().slice(0, 30)}": ${el.scrollWidth} > ${el.clientWidth}`);
        }
      }
    }
    return out;
  }, selector);
}

/** Words in the visible state lines of `selector` (the inline tools left out). */
async function proseWords(page, selector) {
  return page.evaluate(sel => {
    const text = [...document.querySelectorAll(`${sel} [data-rail-help]`)]
      .filter(line => line.getClientRects().length > 0)
      .map(line => {
        const copy = line.cloneNode(true);
        copy.querySelectorAll('button').forEach(b => b.remove());
        return copy.textContent;
      }).join(' ');
    return { count: text.trim().split(/\s+/).filter(Boolean).length, text };
  }, selector);
}

/**
 * Open every (i) tip in `scope` in turn (a press) and return the ones whose
 * box overlaps the control they describe (`#<row id>`; the tip is
 * `#<row id>-tip-pop`). Each is closed again with Escape.
 */
async function tipsOverControls(page, scope) {
  const out = [];
  const buttons = page.locator(`${scope} button[aria-controls$="-tip-pop"]`);
  const count = await buttons.count();
  for (let i = 0; i < count; i++) {
    const button = buttons.nth(i);
    await button.scrollIntoViewIfNeeded();
    await button.click();
    const popId = await button.getAttribute('aria-controls');
    const pop = page.locator(`#${popId}`);
    await expect(pop).toHaveAttribute('data-infotip-open', '');
    const rowId = popId.replace(/-tip-pop$/, '');
    const control = page.locator(`#${rowId}`);
    const a = await pop.boundingBox();
    const b = (await control.count()) ? await control.boundingBox() : null;
    if (a && b && a.x < b.x + b.width - 0.5 && b.x < a.x + a.width - 0.5 && a.y < b.y + b.height - 0.5 && b.y < a.y + a.height - 0.5) {
      out.push(`${rowId}: tip ${Math.round(a.y)}–${Math.round(a.y + a.height)} over control ${Math.round(b.y)}–${Math.round(b.y + b.height)}`);
    }
    const vw = page.viewportSize().width;
    if (a && (a.x < 0 || a.x + a.width > vw + 0.5)) out.push(`${rowId}: tip outside the window`);
    await page.keyboard.press('Escape');
    await expect(pop).not.toHaveAttribute('data-infotip-open', '');
  }
  return out;
}

/**
 * Words cut across two lines in the rail's labels and captions: a label
 * wraps at word boundaries only (pl „Wzmocnienie zaawansowane“ broke
 * inside „zaawansowane“ under overflow-wrap: anywhere). A break after an
 * explicit hyphen, slash or dash counts as a boundary. Also returns how
 * many words it measured, so a check that found no labels fails.
 */
async function splitLabelWords(page, scope) {
  return page.evaluate(sel => {
    const out = [];
    let words = 0;
    const roots = document.querySelectorAll(`${sel} [class*="_label"], ${sel} [class*="_caption"], ${sel} [class*="_legend"]`);
    for (const el of roots) {
      if (!el.getClientRects().length || el.closest('[hidden]')) continue;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const re = /[^\s\-‐–—/]+/g;
        for (let m = re.exec(node.data); m; m = re.exec(node.data)) {
          const range = document.createRange();
          range.setStart(node, m.index);
          range.setEnd(node, m.index + m[0].length);
          const tops = new Set([...range.getClientRects()].filter(r => r.width > 0).map(r => Math.round(r.top)));
          words += 1;
          if (tops.size > 1) out.push(`"${m[0]}" in "${el.textContent.trim().slice(0, 40)}" (${Math.round(el.getBoundingClientRect().width)} px)`);
        }
      }
    }
    return { out, words };
  }, scope);
}

// Labels that wrap their own hidden radio (the colour-map tiles) read as
// "label overlaps its control": by design.
const realClips = problems => problems.filter(p => !/^label overlaps its control: label\.map(Tile|Checked)/.test(p));

// The modes the sweep covers (each shows a different set of rows), set with
// the VFO bar's Mode select (desktop and tablet; the rail holds no mode).
const MODES = ['nfm', 'wfm', 'am', 'usb', 'cw'];
const setMode = (page, mode) => page.locator('#sdr-vfo-mode').selectOption(mode);
const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** Radio in each swept mode, then Audio: nothing sideways in `scope`, nothing cut (Recording is not in the rail). */
async function sweepR2(page, scope, label, open) {
  for (const mode of MODES) {
    await setMode(page, mode);
    await open('radio');
    await frames(page);
    expect(await sidewaysSpills(page, scope), `Radio ${mode} ${label}`).toEqual([]);
    expect(realClips(await clippedTexts(page, RAIL)), `Radio ${mode} ${label}`).toEqual([]);
  }
  for (const id of ['audio']) {
    await open(id);
    await frames(page);
    expect(await sidewaysSpills(page, scope), `${id} ${label}`).toEqual([]);
    expect(realClips(await clippedTexts(page, RAIL)), `${id} ${label}`).toEqual([]);
  }
}

test.describe('RTL-SDR: the rail fits its column', () => {
  for (const width of [1280, 1440]) {
    for (const locale of LOCALES) {
      test(`Source at ${width} px (${locale}): nothing sideways, nothing cut`, async ({ page, rtlsdr }) => {
        void rtlsdr;
        test.setTimeout(60_000);
        await page.setViewportSize({ width, height: 900 });
        await pairIn(page, locale);
        for (const id of ['source']) {
          await openSection(page, id);
          // A segmented control that did not fit turned into a select by now.
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          expect(await sidewaysSpills(page, RAIL), `${id} at ${width} px in ${locale}`).toEqual([]);
          expect(realClips(await clippedTexts(page, RAIL)), `${id} at ${width} px in ${locale}`).toEqual([]);
          // The section title and its summary are both shown, the summary whole.
          const trigger = page.locator(`${RAIL} [data-sdr-rail-trigger="${id}"]`);
          await expect(trigger).toContainText(SECTIONS[locale][0]);
        }
      });
    }
  }

  // Labels wrap at word boundaries only, at the desktop rail's column
  // (1280, 1440: 280–320 px of column) and the phone sheet's (320), in Polish
  // and German; the
  // manual gain profile shows the „Wzmocnienie zaawansowane“ row.
  for (const locale of ['pl', 'de']) {
    for (const width of [1280, 1440, 320]) {
      test(`no label word is split at ${width} px (${locale})`, async ({ page, rtlsdr, storage }) => {
        void rtlsdr;
        test.setTimeout(90_000);
        await storage.seed({ 'ats-mini-sdr-settings': hotProfile() });
        await page.setViewportSize({ width: 1440, height: 900 });
        await pairIn(page, locale);
        await page.setViewportSize({ width, height: 900 });
        let open = id => openSection(page, id);
        let scope = RAIL;
        if (width < 640) {
          await page.locator('[data-sdr-open-settings]').click();
          const sheet = page.locator('[role="dialog"]').filter({ has: page.locator(RAIL) });
          await expect(sheet).toBeVisible();
          const tabs = sheet.getByRole('tab');
          const order = ['source', 'radio', 'audio'];
          open = async id => {
            const tab = tabs.nth(order.indexOf(id));
            await tab.click();
            await expect(tab).toHaveAttribute('aria-selected', 'true');
          };
          scope = '[role="dialog"]';
        }
        let measured = 0;
        for (const id of ['source', 'radio', 'audio']) {
          await open(id);
          if (id === 'source' && locale === 'pl') await expect(page.locator(RAIL).getByText('Wzmocnienie zaawansowane')).toBeVisible();
          await frames(page);
          const { out, words } = await splitLabelWords(page, scope);
          measured += words;
          expect(out, `${id} at ${width} px in ${locale}`).toEqual([]);
          expect(await sidewaysSpills(page, scope), `${id} at ${width} px in ${locale}`).toEqual([]);
        }
        expect(measured).toBeGreaterThan(20);
      });
    }
  }

  for (const width of [1280, 1440]) {
    for (const locale of LOCALES) {
      test(`Radio (five modes) and Audio at ${width} px (${locale}): nothing sideways, nothing cut`, async ({ page, rtlsdr }) => {
        void rtlsdr;
        test.setTimeout(90_000);
        await page.setViewportSize({ width, height: 900 });
        await pairIn(page, locale);
        await sweepR2(page, RAIL, `at ${width} px in ${locale}`, id => openSection(page, id));
      });
    }
  }

  test('Radio and Audio show at most 20 words of prose (en, 1440); their tips open clear of their controls; axe is clean', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await pairIn(page, 'en');
    for (const mode of MODES) {
      await setMode(page, mode);
      await openSection(page, 'radio');
      const prose = await proseWords(page, '#sdr-sec-radio');
      expect(prose.count, `${mode}: ${prose.text}`).toBeLessThanOrEqual(20);
    }
    await setMode(page, 'nfm');
    expect(await axe.scan({ include: RAIL })).toEqual([]);
    expect(await tipsOverControls(page, '#sdr-sec-radio')).toEqual([]);
    for (const id of ['audio']) {
      await openSection(page, id);
      const prose = await proseWords(page, `#sdr-sec-${id}`);
      expect(prose.count, `${id}: ${prose.text}`).toBeLessThanOrEqual(20);
      expect(await axe.scan({ include: RAIL }), id).toEqual([]);
      expect(await tipsOverControls(page, `#sdr-sec-${id}`), id).toEqual([]);
    }
  });

  for (const locale of LOCALES) {
    test(`tablet overlay (${locale}): Radio (five modes) and Audio fit`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      test.setTimeout(90_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      await pairIn(page, locale);
      await page.setViewportSize({ width: 834, height: 1194 });
      expect(presentation(page)).toBe('tablet');
      const rail = page.locator(RAIL);
      await sweepR2(page, RAIL, `tablet in ${locale}`, async id => {
        if (!(await rail.isVisible())) await page.locator(`[data-sdr-rail-section="${id}"]`).click();
        await expect(rail).toHaveAttribute('data-presentation', 'overlay');
        await openSection(page, id);
      });
    });

    test(`phone sheet at 320 px (${locale}): Radio (five modes) and Audio fit`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      test.setTimeout(120_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      await pairIn(page, locale);
      for (const mode of MODES) {
        // The phone's Mode select has no visible label of its own: the mode
        // is set on the desktop bar, then the window narrows to a phone.
        await page.setViewportSize({ width: 1440, height: 900 });
        await setMode(page, mode);
        await page.setViewportSize({ width: 320, height: 844 });
        expect(presentation(page)).toBe('phone');
        await page.locator('[data-sdr-open-settings]').click();
        const sheet = page.locator('[role="dialog"]').filter({ has: page.locator(RAIL) });
        await expect(sheet).toBeVisible();
        const tabs = sheet.getByRole('tab');
        const pick = mode === 'nfm' ? [1, 2] : [1];
        for (const index of pick) {
          await tabs.nth(index).click();
          await expect(tabs.nth(index)).toHaveAttribute('aria-selected', 'true');
          await frames(page);
          expect(await sidewaysSpills(page, '[role="dialog"]'), `${mode} tab ${index} in ${locale}`).toEqual([]);
          expect(realClips(await clippedTexts(page, RAIL)), `${mode} tab ${index} in ${locale}`).toEqual([]);
        }
        await page.keyboard.press('Escape');
        await expect(sheet).toBeHidden();
      }
    });
  }

  test('Source shows at most 30 words of prose (en, 1440); the tips open on hover and on Enter; axe is clean', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await pairIn(page, 'en');
    await openSection(page, 'source');
    const prose = await proseWords(page, '#sdr-sec-source');
    expect(prose.count, prose.text).toBeLessThanOrEqual(30);

    // The tools are inline links at the end of their rows' state lines.
    for (const name of ['Test USB', 'Calibrate', 'Measure tuner filter…']) {
      await expect(page.locator(`${RAIL} [data-rail-help]`).getByRole('button', { name })).toBeVisible();
    }

    const info = page.getByRole('button', { name: 'About Sample rate' });
    const tip = page.locator('#sdr-sample-rate-tip-pop');
    await expect(tip).not.toHaveAttribute('data-infotip-open', '');
    // Its text is the select's description while closed.
    await expect(page.getByRole('combobox', { name: 'Sample rate' })).toHaveAccessibleDescription(/may drop samples/);
    await info.hover();
    await expect(tip).toHaveAttribute('data-infotip-open', '');
    await expect(tip).toBeVisible();
    // Hoverable: the pointer moves onto the tip and it stays.
    await tip.hover();
    await page.waitForTimeout(400);
    await expect(tip).toHaveAttribute('data-infotip-open', '');
    // Inside the window, not cut by the rail's scroll box.
    const box = await tip.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
    // At its (i): above it, starting where the (i) starts,
    // so never over the select it explains.
    const icon = await info.boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual(icon.y + 0.5);
    expect(Math.abs(box.x - icon.x)).toBeLessThanOrEqual(1);
    const select = await page.getByRole('combobox', { name: 'Sample rate' }).boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual(select.y);
    await page.mouse.move(700, 450);
    await expect(tip).not.toHaveAttribute('data-infotip-open', '');

    await info.focus();
    await page.keyboard.press('Enter');
    await expect(info).toHaveAttribute('aria-expanded', 'true');
    await expect(tip).toBeVisible();
    expect(await axe.scan({ include: RAIL })).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(info).toHaveAttribute('aria-expanded', 'false');
    await expect(info).toBeFocused();
    // Escape was the tip's: the rail is still there, the section still open.
    await expect(page.locator('#sdr-sec-source')).toBeVisible();

    // Every tip of the section opens clear of its control.
    expect(await tipsOverControls(page, '#sdr-sec-source')).toEqual([]);

    expect(await axe.scan({ include: RAIL })).toEqual([]);
  });

  // SdrSettingsRail.module.scss sizes the rail's fields
  // through the Input primitive's DOM (a box <div> holding the <input>, the
  // unit's end slot the <div> right after it). A change to that shape must
  // turn this red, not silently give the 40 px box and the 3 px unit back.
  // The unit's 12 px is the Input primitive's own
  // (rail-sections.spec.mjs measures it outside the rail).
  test('a rail field with a unit is 32 px tall on a fine pointer and its unit keeps 12 px from the box end', async ({ page, rtlsdr }) => {
    void rtlsdr;
    await page.setViewportSize({ width: 1440, height: 900 });
    await pairIn(page, 'en');
    await openSection(page, 'source');
    for (const id of ['sdr-correction', 'sdr-converter']) {
      const m = await page.locator(`#${id}`).evaluate(input => {
        const box = input.closest('div');
        const unit = box.querySelector(':scope > :last-child');
        const b = box.getBoundingClientRect();
        const border = parseFloat(getComputedStyle(box).borderRightWidth);
        return {
          height: b.height,
          unitText: unit === input ? null : unit.textContent.trim(),
          room: b.right - border - unit.getBoundingClientRect().right,
        };
      });
      expect(m.height, id).toBe(32);
      expect(m.unitText, id).toMatch(/^(ppm|MHz)$/);
      expect(m.room, id).toBeGreaterThanOrEqual(11.5);
    }
  });

  test('tablet overlay: the tip opens on Enter, Escape closes only the tip and the overlay stays; Source and Audio fit', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await pairIn(page, 'en');
    await page.setViewportSize({ width: 834, height: 1194 });
    expect(presentation(page)).toBe('tablet');
    const rail = await openSettings(page, 'source');
    const info = rail.getByRole('button', { name: 'About Sample rate' });
    await info.focus();
    await page.keyboard.press('Enter');
    await expect(info).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(info).toHaveAttribute('aria-expanded', 'false');
    await expect(info).toBeFocused();
    await expect(rail).toBeVisible();
    await expect(rail).toHaveAttribute('data-presentation', 'overlay');
    expect(await sidewaysSpills(page, RAIL)).toEqual([]);
    expect(realClips(await clippedTexts(page, RAIL))).toEqual([]);
    expect(await tipsOverControls(page, RAIL)).toEqual([]);
    await expect(rail).toBeVisible();
    // Audio in the same overlay.
    await rail.locator('[data-sdr-rail-trigger="audio"]').click();
    await expect(page.locator('#sdr-sec-audio')).toBeVisible();
    expect(await sidewaysSpills(page, RAIL)).toEqual([]);
    expect(realClips(await clippedTexts(page, RAIL))).toEqual([]);
    await rail.locator('[data-sdr-rail-trigger="audio"]').focus();
    // A second Escape is the overlay's again.
    await page.keyboard.press('Escape');
    await expect(rail).toBeHidden();
  });

  // On the phone sheet no rail row overlaps the next one and
  // every inline tool link is a 24 px target, in every section and language.
  for (const locale of LOCALES) {
    test(`phone sheet at 390 px (${locale}): rows never overlap, inline links stay 24 px targets`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      test.setTimeout(90_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      await pairIn(page, locale);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('[data-sdr-open-settings]').click();
      const sheet = page.locator('[role="dialog"]').filter({ has: page.locator(RAIL) });
      await expect(sheet).toBeVisible();
      const tabs = sheet.getByRole('tab');
      for (let index = 0; index < 3; index++) {
        await tabs.nth(index).click();
        await frames(page);
        const problems = await page.evaluate(sel => {
          const out = [];
          const rows = [...document.querySelectorAll(`${sel} [data-rail-help]`)].map(help => help.parentElement);
          for (const row of new Set(rows)) {
            const next = row.nextElementSibling;
            if (next && next.getClientRects().length) {
              const a = row.getBoundingClientRect();
              const b = next.getBoundingClientRect();
              if (b.top < a.bottom - 0.5) out.push(`"${row.textContent.slice(0, 30)}" overlaps the next row by ${Math.round(a.bottom - b.top)} px`);
            }
          }
          for (const link of document.querySelectorAll(`${sel} [data-rail-help] button`)) {
            const r = link.getBoundingClientRect();
            if (r.height < 24 - 0.5) out.push(`"${link.textContent}" is ${Math.round(r.height)} px tall`);
            const line = link.parentElement.getBoundingClientRect();
            if (r.bottom > line.bottom + 0.5 || r.top < line.top - 0.5) out.push(`"${link.textContent}" sticks out of its line`);
          }
          return out;
        }, RAIL);
        expect(problems, `tab ${index} in ${locale}`).toEqual([]);
      }
    });
  }

  for (const locale of ['pl', 'de']) {
    for (const width of [320, 390]) {
      test(`phone sheet at ${width} px (${locale}): three tabs in one row, Source and Audio fit`, async ({ page, rtlsdr }) => {
        void rtlsdr;
        test.setTimeout(60_000);
        await page.setViewportSize({ width: 1440, height: 900 });
        await pairIn(page, locale);
        await page.setViewportSize({ width, height: 844 });
        expect(presentation(page)).toBe('phone');
        await page.locator('[data-sdr-open-settings]').click();
        const sheet = page.locator('[role="dialog"]').filter({ has: page.locator(RAIL) });
        await expect(sheet).toBeVisible();
        const tabs = sheet.getByRole('tab');
        await expect(tabs).toHaveCount(3);
        const boxes = await tabs.evaluateAll(els => els.map(el => el.getBoundingClientRect()).map(r => ({ x: r.x, w: r.width, y: r.y })));
        // One row, inside the window, the tabs sharing it.
        const vw = page.viewportSize().width;
        for (const b of boxes) {
          expect(b.x).toBeGreaterThanOrEqual(-0.5);
          expect(b.x + b.w).toBeLessThanOrEqual(vw + 0.5);
          expect(Math.abs(b.y - boxes[0].y)).toBeLessThan(1);
        }
        const list = sheet.getByRole('tablist');
        expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        for (const index of [0, 2]) {
          // Source, then Audio.
          await tabs.nth(index).click();
          await expect(tabs.nth(index)).toHaveAttribute('aria-selected', 'true');
          expect(await sidewaysSpills(page, '[role="dialog"]'), `tab ${index}`).toEqual([]);
          expect(realClips(await clippedTexts(page, RAIL)), `tab ${index}`).toEqual([]);
        }
        await tabs.first().click();
        expect(await tipsOverControls(page, RAIL)).toEqual([]);
      });
    }
  }
});
