import { expect, test } from '../../support/test.mjs';
import { pair, presentation } from '../../support/sdr.mjs';
import { boxOf, longPress, pinch, tap } from '../../support/touch.mjs';

// The phone harness: the project's viewport, the fake stick and the touch helpers,
// with no app behaviour asserted (the other specs do that).

/** Record the overlay's pointer events (type, pointerType, id, time) in window.__pe. */
async function recordPointers(page) {
  await page.evaluate(() => {
    window.__pe = [];
    const overlay = document.querySelector('[data-testid="sdr-spectrum-overlay"]');
    for (const type of ['pointerdown', 'pointerup', 'pointercancel']) {
      overlay.addEventListener(type, e => window.__pe.push({ type, pointerType: e.pointerType, id: e.pointerId, t: performance.now() }));
    }
  });
}
const events = page => page.evaluate(() => window.__pe);

test.describe('phone harness', () => {
  test('pairs the fake stick and shows the workspace', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await expect(page.getByTestId('sdr-workspace')).toBeVisible();
    expect((await rtlsdr.counters()).pickerCalls).toBe(1);
    expect(presentation(page)).toBe('phone');
  });

  test('touch helpers arrive as touch pointer events and the phone reports a mobile user agent', async ({ page, rtlsdr }) => {
    void rtlsdr; // the fixture installs the fake stick before the first load
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const overlay = page.getByTestId('sdr-spectrum-overlay');
    await overlay.scrollIntoViewIfNeeded();
    await recordPointers(page);
    const box = await boxOf(overlay);

    await tap(page, box.x, box.y);
    let seen = await events(page);
    expect(seen.map(e => e.type)).toEqual(['pointerdown', 'pointerup']);
    expect(seen.every(e => e.pointerType === 'touch')).toBe(true);

    await page.evaluate(() => { window.__pe.length = 0; });
    await pinch(page, box, 120, 40);
    seen = await events(page);
    const downs = seen.filter(e => e.type === 'pointerdown');
    expect(downs).toHaveLength(2);
    expect(new Set(downs.map(e => e.id)).size).toBe(2);
    expect(downs.every(e => e.pointerType === 'touch')).toBe(true);

    await page.evaluate(() => { window.__pe.length = 0; });
    await longPress(page, box.x, box.y);
    seen = await events(page);
    const down = seen.find(e => e.type === 'pointerdown');
    const end = seen.find(e => e.type === 'pointerup' || e.type === 'pointercancel');
    expect(down && end).toBeTruthy();
    expect(end.t - down.t).toBeGreaterThanOrEqual(600);

    // What useUaMobile() reads to keep Share off a phone.
    expect(await page.evaluate(() => navigator.userAgentData?.mobile)).toBe(true);
  });
});
