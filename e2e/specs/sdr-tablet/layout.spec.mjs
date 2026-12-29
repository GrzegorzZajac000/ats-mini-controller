import { expect, test } from '../../support/test.mjs';
import { pair } from '../../support/sdr.mjs';

// The tablet workspace, project sdr-tablet
// (834 × 1194, touch): the 56 px settings strip beside the centre column; its
// buttons open the receiver settings as a non-modal overlay at a section; the
// side panel is a non-modal drawer from the end edge. Both close on Escape,
// an outside press and focus leaving them, never trap focus and never cover
// the control that has it.

const RAIL = '[data-testid="sdr-settings-rail"]';
const PANEL = '[data-testid="sdr-side-panel"]';
const STRIP = '[data-testid="sdr-settings-strip"]';

// The connect card's way to the USB picker with no stick granted.
const PAIR = { en: 'Choose your receiver', pl: 'Wybierz odbiornik', de: 'Wähle deinen Empfänger', it: 'Scegli il ricevitore' };

const hash = page => page.evaluate(() => window.location.hash);
/** The surface's entry transition (it slides in) is over: boxes are final. */
const settled = locator => locator.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
const activeInfo = page => page.evaluate(() => {
  const el = document.activeElement;
  return el && el !== document.body ? { body: false, testid: el.getAttribute('data-testid'), name: el.getAttribute('aria-label') ?? el.textContent.trim() } : { body: true };
});

/**
 * Whether the focused element is the topmost thing at its own centre (or a
 * part of it, or the box that holds a visually hidden control): nothing else
 * (the sticky header, the status strip, the drawer) covers it (WCAG 2.4.11).
 */
const focusCovered = page => page.evaluate(() => {
  const el = document.activeElement;
  if (!el || el === document.body) return 'focus on <body>';
  const box = el.getBoundingClientRect();
  const x = Math.min(Math.max(box.left + box.width / 2, 0), window.innerWidth - 1);
  const y = Math.min(Math.max(box.top + box.height / 2, 0), window.innerHeight - 1);
  if (box.bottom < 0 || box.top > window.innerHeight) return `off screen: ${el.outerHTML.slice(0, 80)}`;
  const hit = document.elementFromPoint(x, y);
  if (!hit || hit === el || el.contains(hit) || hit.contains(el)) return null;
  return `covered by ${hit.outerHTML.slice(0, 80)}: ${el.outerHTML.slice(0, 80)}`;
});

test.describe('RTL-SDR on a tablet: the strip, the settings overlay and the side drawer', () => {
  test.beforeEach(async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
  });

  test('the centre column starts 56 + 16 px after the content edge; no sideways scroll; the strip buttons are 44 px or more', async ({ page }) => {
    const boxes = await page.evaluate(sel => {
      const grid = document.querySelector('[data-testid="sdr-workspace"]').getBoundingClientRect();
      const strip = document.querySelector(sel).getBoundingClientRect();
      const centre = document.querySelector('[data-testid="sdr-spectrum-section"]').getBoundingClientRect();
      const buttons = [...document.querySelectorAll(`${sel} button`)].map(b => b.getBoundingClientRect()).map(r => ({ w: r.width, h: r.height }));
      return { grid: grid.left, strip: { left: strip.left, width: strip.width }, centre: centre.left, buttons, scroll: document.documentElement.scrollWidth, inner: window.innerWidth };
    }, STRIP);
    expect(boxes.strip.left).toBeCloseTo(boxes.grid, 0);
    expect(boxes.strip.width).toBeCloseTo(56, 0);
    expect(boxes.centre - boxes.grid).toBeCloseTo(56 + 16, 0);
    expect(boxes.scroll).toBeLessThanOrEqual(boxes.inner);
    // The toggle and three sections (Display and Recording left the rail).
    expect(boxes.buttons).toHaveLength(4);
    for (const b of boxes.buttons) {
      expect(b.w).toBeGreaterThanOrEqual(44);
      expect(b.h).toBeGreaterThanOrEqual(44);
    }
    // Closed, the overlay and the drawer are mounted and hidden.
    await expect(page.locator(RAIL)).toBeHidden();
    await expect(page.locator(RAIL)).toHaveAttribute('data-presentation', 'overlay');
    await expect(page.locator(PANEL)).toBeHidden();
    await expect(page.locator(PANEL)).toHaveAttribute('data-presentation', 'drawer');
  });

  test('a section button opens the overlay at that section; Escape closes it and focus is back on that button', async ({ page }) => {
    const radio = page.locator(`${STRIP} [data-sdr-rail-section="radio"]`);
    await radio.click();
    const rail = page.locator(RAIL);
    await expect(rail).toBeVisible();
    expect(await hash(page)).toBe('#settings');
    const trigger = rail.locator('[data-sdr-rail-trigger="radio"]');
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(trigger).toBeFocused();
    await expect(rail).not.toHaveAttribute('aria-modal');
    expect(await page.locator('[inert]').count()).toBe(0);
    // Beside the strip, over the page, inside the window.
    await settled(rail);
    const placed = await page.evaluate(([railSel, stripSel]) => {
      const r = document.querySelector(railSel).getBoundingClientRect();
      const s = document.querySelector(stripSel).getBoundingClientRect();
      const bar = document.querySelector('[data-testid="sdr-status-bar"]').getBoundingClientRect();
      return { gap: r.left - s.right, width: r.width, top: r.top, barBottom: bar.bottom, bottom: r.bottom, inner: window.innerHeight };
    }, [RAIL, STRIP]);
    expect(placed.gap).toBeCloseTo(16, 0);
    expect(placed.width).toBeCloseTo(320, 0);
    expect(placed.top).toBeGreaterThanOrEqual(placed.barBottom);
    expect(placed.bottom).toBeLessThanOrEqual(placed.inner);

    await page.keyboard.press('Escape');
    await expect(rail).toBeHidden();
    expect(await hash(page)).toBe('');
    await expect(radio).toBeFocused();
  });

  test('a press on the spectrum closes the overlay; focus goes where the press put it', async ({ page }) => {
    await page.locator(`${STRIP} [data-sdr-rail-section="audio"]`).click();
    await expect(page.locator(RAIL)).toBeVisible();
    const overlay = page.getByTestId('sdr-spectrum-overlay');
    const box = await overlay.boundingBox();
    // The spectrum's end, clear of the overlay.
    await page.mouse.click(box.x + box.width - 40, box.y + box.height / 2);
    await expect(page.locator(RAIL)).toBeHidden();
    expect(await hash(page)).toBe('');
    expect((await activeInfo(page)).body).toBe(false);
  });

  test('Tab through the open overlay: focus is never covered, and Tab past its end closes it', async ({ page }) => {
    await page.locator(`${STRIP} [data-sdr-rail-section="source"]`).click();
    const rail = page.locator(RAIL);
    await expect(rail.locator('[data-sdr-rail-trigger="source"]')).toBeFocused();
    let left = false;
    for (let i = 0; i < 120; i++) {
      await page.keyboard.press('Tab');
      const inside = await page.evaluate(sel => document.querySelector(sel).contains(document.activeElement), RAIL);
      if (!inside) {
        left = true;
        break;
      }
      expect(await focusCovered(page), `Tab ${i + 1}`).toBeNull();
    }
    expect(left, 'Tab never left the overlay (a trap)').toBe(true);
    await expect(rail).toBeHidden();
    expect(await hash(page)).toBe('');
    expect((await activeInfo(page)).body).toBe(false);
    expect(await focusCovered(page)).toBeNull();
  });

  test('Shift+Tab onto the strip closes the overlay too (focus left it)', async ({ page }) => {
    await page.locator(`${STRIP} [data-sdr-rail-section="source"]`).click();
    const rail = page.locator(RAIL);
    await expect(rail.locator('[data-sdr-rail-trigger="source"]')).toBeFocused();
    // The trigger → the header's collapse button → the strip's last button.
    await page.keyboard.press('Shift+Tab');
    await expect(rail.locator('[data-sdr-rail-collapse]')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator(`${STRIP} [data-sdr-rail-section="audio"]`)).toBeFocused();
    await expect(rail).toBeHidden();
  });

  test('Radio tools → Scanner opens the drawer on Scanner (replacing the overlay); Back closes it', async ({ page }) => {
    await page.locator(`${STRIP} [data-sdr-rail-section="audio"]`).click();
    await expect(page.locator(RAIL)).toBeVisible();
    const tools = page.getByTestId('sdr-status-bar').getByRole('button', { name: 'Radio tools' });
    await tools.click();
    await page.getByRole('button', { name: /^Scanner/ }).click();
    const panel = page.locator(PANEL);
    await expect(panel).toBeVisible();
    await expect(page.locator(RAIL)).toBeHidden();
    expect(await hash(page)).toBe('#scanner');
    const tab = panel.getByRole('tab', { name: /^Scanner/ });
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(tab).toBeFocused();
    await expect(panel).not.toHaveAttribute('aria-modal');
    expect(await page.locator('[inert]').count()).toBe(0);
    // From the end edge, under the status strip, to the bottom of the window.
    await settled(panel);
    const placed = await page.evaluate(sel => {
      const r = document.querySelector(sel).getBoundingClientRect();
      const bar = document.querySelector('[data-testid="sdr-status-bar"]').getBoundingClientRect();
      return { right: r.right, width: r.width, top: r.top, bottom: r.bottom, barBottom: bar.bottom, w: window.innerWidth, h: window.innerHeight };
    }, PANEL);
    expect(placed.right).toBeCloseTo(placed.w, 0);
    expect(placed.width).toBeCloseTo(340, 0);
    expect(Math.abs(placed.top - placed.barBottom)).toBeLessThanOrEqual(1);
    expect(placed.bottom).toBeCloseTo(placed.h, 0);

    await page.evaluate(() => window.history.back());
    await expect(panel).toBeHidden();
    await expect.poll(() => hash(page)).toBe('');
    // Focus left the hidden drawer for a control that is there.
    expect((await activeInfo(page)).body).toBe(false);
    expect(await focusCovered(page)).toBeNull();
  });

  test('a short screen (844 × 390, a phone held sideways): the strip is icons only, 44 px buttons, names kept; the overlay fits the window', async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    const strip = page.locator(STRIP);
    const shortcut = strip.locator('[data-sdr-rail-section="audio"]');
    await expect(shortcut).toHaveAccessibleName('Audio');
    const sizes = await page.evaluate(sel => [...document.querySelectorAll(`${sel} button`)].map(b => {
      const r = b.getBoundingClientRect();
      const label = b.querySelector('span');
      return { w: r.width, h: r.height, label: label ? label.getBoundingClientRect().width : null };
    }), STRIP);
    for (const s of sizes) {
      expect(s.w).toBeGreaterThanOrEqual(44);
      expect(s.h).toBeGreaterThanOrEqual(44);
      if (s.label !== null) expect(s.label).toBeLessThanOrEqual(1);
    }
    // Every strip button can be reached and seen: the strip is taller than the
    // room under the sticky header here, so it scrolls itself.
    await strip.locator('[data-sdr-rail-expand]').focus();
    expect(await focusCovered(page)).toBeNull();
    for (const id of ['source', 'radio', 'audio']) {
      await page.keyboard.press('Tab');
      await expect(strip.locator(`[data-sdr-rail-section="${id}"]`)).toBeFocused();
      expect(await focusCovered(page), id).toBeNull();
    }
    await shortcut.click();
    const rail = page.locator(RAIL);
    await expect(rail).toBeVisible();
    await settled(rail);
    const box = await rail.boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual(390);
    await expect(rail.locator('[data-sdr-rail-trigger="audio"]')).toBeFocused();
    expect(await focusCovered(page)).toBeNull();
  });

  test('Back while the filter-measure dialog is open: the dialog stays, and closing it puts focus on the strip button, never <body>', async ({ page }) => {
    const source = page.locator(`${STRIP} [data-sdr-rail-section="source"]`);
    await source.click();
    const rail = page.locator(RAIL);
    await rail.getByRole('button', { name: 'Measure tuner filter…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Measure tuner filter' });
    await expect(dialog).toBeVisible();
    await page.evaluate(() => window.history.back());
    await expect.poll(() => hash(page)).toBe('');
    await expect(rail).toHaveAttribute('hidden', '');
    // Still drawn and holding focus: a modal dialog under a hidden surface
    // would otherwise be invisible and still block the page.
    await expect(dialog).toBeVisible();
    expect(await page.evaluate(() => !!document.activeElement?.closest('dialog[open]'))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(source).toBeFocused();
    expect(await focusCovered(page)).toBeNull();
  });

  test('Escape in an inline field reverts it and keeps the overlay; the next Escape closes it', async ({ page }) => {
    // An inline number field of the rail (Radio has none in NFM since
    // the bandwidth moved to the VFO bar).
    const display = page.locator(`${STRIP} [data-sdr-rail-section="audio"]`);
    await display.click();
    const rail = page.locator(RAIL);
    const bw = rail.getByRole('textbox', { name: 'Bass' });
    const before = await bw.inputValue();
    await bw.fill('9');
    await page.keyboard.press('Escape');
    await expect(bw).toHaveValue(before);
    await expect(rail).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(rail).toBeHidden();
    await expect(display).toBeFocused();
  });

  test('axe is clean on the open overlay and on the open drawer', async ({ page, axe }) => {
    await page.locator(`${STRIP} [data-sdr-rail-section="radio"]`).click();
    await expect(page.locator(RAIL)).toBeVisible();
    expect(await axe.scan({ include: [RAIL, STRIP] })).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(page.locator(RAIL)).toBeHidden();
    await page.getByTestId('sdr-status-bar').getByRole('button', { name: 'Radio tools' }).click();
    await page.getByRole('button', { name: /^Scanner/ }).click();
    await expect(page.locator(PANEL)).toBeVisible();
    expect(await axe.scan({ include: PANEL })).toEqual([]);
  });
});

// The strip's words at the strip's type, in every language (sized against
// Polish, German and Italian): each fits its 54 px button.
test.describe('RTL-SDR on a tablet: the strip in every language', () => {
  for (const locale of ['en', 'pl', 'de', 'it']) {
    test(`every strip label fits its button (${locale})`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      test.setTimeout(60_000);
      await page.goto(`/${locale}`);
      await page.getByTestId('sdr-connect').getByRole('button', { name: PAIR[locale] }).click();
      await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
      const problems = await page.evaluate(sel => [...document.querySelectorAll(`${sel} [data-sdr-rail-section]`)].flatMap(button => {
        const label = button.querySelector('span');
        const b = button.getBoundingClientRect();
        const l = label.getBoundingClientRect();
        return l.left < b.left - 0.5 || l.right > b.right + 0.5 ? [`"${label.textContent}" is ${Math.round(l.width)} px in a ${Math.round(b.width)} px button`] : [];
      }), STRIP);
      expect(problems).toEqual([]);
    });
  }
});

// With the page scrolled, the overlay and the drawer stay under the sticky
// chrome (header and status strip), as tall as the window allows, and Tab
// through them never puts the focused control under the strip (2.4.11).
// The colour map's tiles take their hidden radio with them.
test.describe('RTL-SDR on a tablet: the overlays on a scrolled page', () => {
  /** The surface's box against the status strip's bottom and the window. */
  const placement = (page, sel) => page.evaluate(selector => {
    const r = document.querySelector(selector).getBoundingClientRect();
    const bar = document.querySelector('[data-testid="sdr-status-bar"]').getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), barBottom: Math.round(bar.bottom), inner: window.innerHeight };
  }, sel);

  for (const size of [{ width: 1024, height: 768 }, { width: 844, height: 390 }]) {
    test(`${size.width}×${size.height}, scrolled: the settings overlay and the drawer stay under the strip; Tab through every section is never covered`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      test.setTimeout(90_000);
      await page.setViewportSize(size);
      await page.goto('/en');
      await pair(page);
      for (const section of ['source', 'radio', 'audio']) {
        await page.evaluate(() => window.scrollTo(0, 400));
        await page.locator(`${STRIP} [data-sdr-rail-section="${section}"]`).click();
        const rail = page.locator(RAIL);
        await expect(rail).toBeVisible();
        await settled(rail);
        const placed = await placement(page, RAIL);
        expect(placed.top, `${section}: the overlay's top`).toBeGreaterThanOrEqual(placed.barBottom);
        expect(placed.bottom, `${section}: the overlay's bottom`).toBeLessThanOrEqual(placed.inner);
        await expect(rail.locator(`[data-sdr-rail-trigger="${section}"]`)).toBeFocused();
        for (let i = 0; i < 120; i++) {
          await page.keyboard.press('Tab');
          const inside = await page.evaluate(sel => document.querySelector(sel).contains(document.activeElement), RAIL);
          if (!inside) break;
          expect(await focusCovered(page), `${section}, Tab ${i + 1}`).toBeNull();
        }
        await expect(rail).toBeHidden();
      }
      await page.evaluate(() => window.scrollTo(0, 400));
      await page.getByTestId('sdr-side-toggle').click();
      const panel = page.locator(PANEL);
      await expect(panel).toBeVisible();
      await settled(panel);
      const drawer = await placement(page, PANEL);
      expect(drawer.top, 'the drawer\'s top').toBeGreaterThanOrEqual(drawer.barBottom);
      expect(drawer.bottom, 'the drawer\'s bottom').toBeLessThanOrEqual(drawer.inner);
    });
  }
  // In the spectrum's "Display settings" dialog
  // (on a tablet under "More spectrum tools"): Tab to the
  // colour map's tile keeps the tile and its focus ring inside the dialog's
  // visible box and the window.
  test('1024×768: Tab to a colour map tile in Display settings keeps the tile and its focus ring on screen', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/en');
    await pair(page);
    await page.getByRole('button', { name: 'More spectrum tools' }).click();
    await page.getByRole('button', { name: 'Display settings…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Display settings' });
    await expect(dialog).toBeVisible();
    await settled(dialog);
    let found = null;
    for (let i = 0; i < 60 && !found; i++) {
      await page.keyboard.press('Tab');
      found = await page.evaluate(() => {
        const el = document.activeElement;
        if (el?.type !== 'radio' || !el.closest('label')?.textContent.includes('Ionosphere')) return null;
        const tile = el.closest('label').getBoundingClientRect();
        const box = el.closest('dialog').getBoundingClientRect();
        const ring = getComputedStyle(el.closest('label')).outlineStyle;
        return { top: Math.round(tile.top), bottom: Math.round(tile.bottom), boxTop: Math.round(box.top), boxBottom: Math.round(box.bottom), inner: window.innerHeight, ring };
      });
    }
    expect(found, 'Tab reached the Ionosphere tile').not.toBeNull();
    expect(found.top).toBeGreaterThanOrEqual(Math.max(found.boxTop, 0));
    expect(found.bottom).toBeLessThanOrEqual(Math.min(found.boxBottom, found.inner));
    expect(found.ring).toBe('solid');
  });

});
