import { expect, test } from '../../support/test.mjs';
import { openRailSection, pair } from '../../support/sdr.mjs';

// App code (not a port).
// A toast must never be drawn under the spectrum, the
// waterfall or their layers (passbands, flags, the actions menu: z 1–7 in
// the card), on the page or in full screen (the stack moves
// into the card then). Every sampled point of the toast's box must hit the
// toast itself (elementFromPoint), with the toast placed over the card.

const TOAST = '[data-toast-stack] [role="status"] > *, [data-toast-stack] [role="alert"] > *';

async function bookmarkToast(page) {
  await page.getByTestId('sdr-spectrum-overlay').focus();
  await page.keyboard.press('Shift+F10');
  await page.getByTestId('sdr-spectrum-actions').getByRole('button', { name: /^Bookmark/ }).click();
  await expect(page.locator(TOAST).first()).toBeVisible();
}

/** Points of the toast covered by something else, and whether the toast lies over the spectrum card at all. */
function covered(page) {
  return page.evaluate(sel => {
    const toast = document.querySelector(sel).getBoundingClientRect();
    const card = document.querySelector('[data-sdr-spectrum]').getBoundingClientRect();
    const over = toast.left < card.right && toast.right > card.left && toast.top < card.bottom && toast.bottom > card.top;
    const hidden = [];
    for (const fx of [0.05, 0.3, 0.5, 0.7, 0.95]) for (const fy of [0.2, 0.5, 0.8]) {
      const x = toast.left + toast.width * fx;
      const y = toast.top + toast.height * fy;
      const inCard = x >= card.left && x <= card.right && y >= card.top && y <= card.bottom;
      const hit = document.elementFromPoint(x, y);
      if (inCard && !hit?.closest('[data-toast-stack]')) hidden.push(`${Math.round(x)},${Math.round(y)}: ${hit?.tagName}.${String(hit?.className).slice(0, 60)}`);
    }
    return { over, hidden };
  }, TOAST);
}

test.describe('RTL-SDR: toasts above the spectrum', () => {
  test('1280 × 720, the card under the toast: the toast is drawn over it, on the page and in full screen', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/en');
    await pair(page);
    // The card's bottom just inside the window: the bottom-end toast lies over it.
    await page.evaluate(() => {
      const card = document.querySelector('[data-sdr-spectrum]').getBoundingClientRect();
      window.scrollTo(0, Math.max(0, card.bottom + window.scrollY - window.innerHeight + 8));
    });
    await bookmarkToast(page);
    const onPage = await covered(page);
    expect(onPage.over, 'the toast lies over the spectrum card').toBe(true);
    expect(onPage.hidden, 'toast points drawn under the spectrum').toEqual([]);
    await page.locator(TOAST).first().getByRole('button', { name: 'Dismiss' }).click();

    await page.getByRole('button', { name: 'Full screen (F)' }).click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.hasAttribute('data-sdr-spectrum') === true)).toBe(true);
    await bookmarkToast(page);
    const full = await covered(page);
    expect(full.over).toBe(true);
    expect(full.hidden, 'toast points drawn under the full-screen spectrum').toEqual([]);
    await page.keyboard.press('Escape');
  });

  // A modal dialog draws over the page from the top layer
  // and makes the rest inert. A toast raised while the filter-measure dialog
  // is open (here the bus starts losing samples: the drop toast and its
  // "Use 1.8 MS/s") must be seen over the dialog and its action pressed.
  test('a toast raised with the filter-measure dialog open is drawn over it and its action works', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/en');
    await pair(page);
    await openRailSection(page, 'Source');
    await page.getByTestId('sdr-settings-rail').getByRole('button', { name: 'Measure tuner filter…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Measure tuner filter' });
    await expect(dialog).toBeVisible();
    await rtlsdr.set({ throughput: 0.5 });
    const use = page.getByRole('button', { name: 'Use 1.8 MS/s' });
    await expect(use).toBeVisible({ timeout: 15_000 });
    const hit = await page.evaluate(sel => {
      const toast = document.querySelector(sel).getBoundingClientRect();
      const out = [];
      for (const fx of [0.1, 0.5, 0.9]) for (const fy of [0.3, 0.7]) {
        const el = document.elementFromPoint(toast.left + toast.width * fx, toast.top + toast.height * fy);
        if (!el?.closest('[data-toast-stack]')) out.push(`${fx},${fy}: ${el?.tagName}.${String(el?.className).slice(0, 50)}`);
      }
      return { out, inDialog: !!document.querySelector('[data-toast-stack]').closest('dialog[open]'), toast: toast.width > 0 };
    }, TOAST);
    expect(hit.toast).toBe(true);
    expect(hit.out, 'toast points covered by the dialog').toEqual([]);
    // A real pointer click: Playwright clicks where the button is drawn and
    // fails if something else (the inert page, the dialog) would take it.
    await use.click({ timeout: 5_000 });
    await expect(page.getByTestId('sdr-status-bar')).toContainText('1.8 MS/s');
    // The action removed the toast under the focus it held;
    // focus is back in the dialog, never on <body>.
    const focus = () => page.evaluate(() => ({
      body: document.activeElement === document.body || document.activeElement === null,
      inDialog: !!document.activeElement?.closest('dialog[open]'),
    }));
    await expect.poll(focus).toEqual({ body: false, inDialog: true });
    // The bus still drops samples at 1.8 MS/s: the next drop toast, closed
    // with its Dismiss.
    const next = page.locator('[data-toast-stack] [data-toast-item]').filter({ hasText: 'losing samples at 1.8' });
    await expect(next).toBeVisible({ timeout: 15_000 });
    await next.getByRole('button', { name: 'Dismiss notification' }).click();
    await expect(next).toHaveCount(0);
    await expect.poll(focus).toEqual({ body: false, inDialog: true });
    // The dialog is still open, and closing it brings the stack back out.
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect.poll(() => page.evaluate(() => !!document.querySelector('[data-toast-stack]')?.closest('dialog'))).toBe(false);
  });
});
