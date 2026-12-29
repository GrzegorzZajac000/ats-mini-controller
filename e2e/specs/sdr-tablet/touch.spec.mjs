import { expect, test } from '../../support/test.mjs';
import { pair } from '../../support/sdr.mjs';
import { boxOf, pinch, tap } from '../../support/touch.mjs';

// On the tablet layout (834 × 1194, touch): a tap tunes the
// active VFO to the frequency under it, a pinch zooms the view around the
// fingers, and neither moves the page. Real CDP touch input (the helpers).

// Where pairing leaves the capture.
const PAIRED_CENTRE_HZ = 144_900_000;
// The fake antenna's strongest 2 m carrier (e2e/support/fakeRtlsdr.mjs).
const CARRIER_HZ = 145_800_000;
const STEP_HZ = 12_500;

const scrollPos = page => page.evaluate(() => ({ top: window.visualViewport.pageTop, left: window.visualViewport.pageLeft }));
const freqOf = async spin => Number(await spin.getAttribute('aria-valuenow'));

async function zoomBar(page) {
  const bar = page.getByRole('scrollbar', { name: 'Visible spectrum window' });
  const [lo, hi, centre] = await Promise.all(['aria-valuemin', 'aria-valuemax', 'aria-valuenow'].map(a => bar.getAttribute(a)));
  return { lo: Number(lo), hi: Number(hi), centre: Number(centre) };
}

/** Scroll into view and wait for the smooth scroll to end. */
async function settledBox(locator) {
  await locator.scrollIntoViewIfNeeded();
  let last = null;
  await expect.poll(async () => {
    const box = await boxOf(locator);
    const still = last !== null && box.top === last.top && box.left === last.left;
    last = box;
    return still;
  }, { message: 'the page never stopped scrolling', intervals: [100] }).toBe(true);
  return last;
}

const onOverlay = (page, x, y) => page.evaluate(([px, py]) => {
  const el = document.elementFromPoint(px + window.visualViewport.offsetLeft, py + window.visualViewport.offsetTop);
  return el?.dataset.testid === 'sdr-spectrum-overlay';
}, [x, y]);

test('on a tablet a tap tunes and a pinch zooms, and the page stays put', async ({ page, rtlsdr }) => {
  test.setTimeout(60_000);
  await page.goto('/en');
  await pair(page);
  await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
  const spin = page.getByRole('spinbutton', { name: 'VFO A frequency' });
  await expect(spin).toHaveAttribute('aria-valuenow', '145500000');
  const section = page.getByTestId('sdr-spectrum-section');
  await expect(section).toContainText('2.4 MHz of 2.4 MHz');

  const overlay = page.getByTestId('sdr-spectrum-overlay');
  const box = await settledBox(overlay);
  // A touch screen is a coarse pointer: the group describes the gestures.
  await expect(page.getByRole('group', { name: 'Spectrum display' })).toHaveAccessibleDescription(/Touch: tap tunes, drag pans, pinch zooms/);
  const before = await scrollPos(page);

  const full = await zoomBar(page);
  const x = box.left + ((CARRIER_HZ - full.lo) / (full.hi - full.lo)) * box.width;
  expect(await onOverlay(page, x, box.y), 'the tap must land on the spectrum itself').toBe(true);
  await tap(page, x, box.y);
  await expect.poll(async () => Math.abs((await freqOf(spin)) - CARRIER_HZ), { message: 'the tap did not tune VFO A to the carrier' }).toBeLessThanOrEqual(STEP_HZ);
  const tuned = await freqOf(spin);

  await pinch(page, { x: box.x, y: box.y }, 100, 200);
  await expect(section).toContainText('1.2 MHz of 2.4 MHz');
  expect(Math.abs((await zoomBar(page)).centre - full.centre)).toBeLessThan(2 * STEP_HZ);
  expect(await freqOf(spin), 'a pinch tuned').toBe(tuned);

  expect(await scrollPos(page), 'a gesture on the spectrum moved the page').toEqual(before);
});

test('on a tablet a tap on another VFO\'s passband makes that VFO active and tunes nothing', async ({ page, rtlsdr }) => {
  test.setTimeout(60_000);
  await page.goto('/en');
  await pair(page);
  await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
  const tune = page.getByTestId('sdr-tune-section');
  await tune.getByRole('button', { name: 'Add VFO' }).click();
  await expect(tune.getByRole('tab', { name: /^VFO B,/ })).toHaveAttribute('aria-selected', 'true');
  const overlay = page.getByTestId('sdr-spectrum-overlay');
  let box = await settledBox(overlay);
  const full = await zoomBar(page);
  const xOf = (hz, b) => b.left + ((hz - full.lo) / (full.hi - full.lo)) * b.width;
  // B to 145.2 MHz with a tap (B is the active VFO).
  expect(await onOverlay(page, xOf(145_200_000, box), box.y)).toBe(true);
  await tap(page, xOf(145_200_000, box), box.y);
  const spinB = page.getByRole('spinbutton', { name: 'VFO B frequency' });
  await expect.poll(async () => Math.abs((await freqOf(spinB)) - 145_200_000)).toBeLessThanOrEqual(STEP_HZ);
  const bHz = await freqOf(spinB);
  // A active again, then a tap 6 px off B's centre (its passband is ~3 px
  // wide here; the touch reach is 24 px): B is active, nothing moved.
  await tune.getByRole('tab', { name: /^VFO A,/ }).click();
  const aHz = await freqOf(page.getByRole('spinbutton', { name: 'VFO A frequency' }));
  box = await settledBox(overlay);
  const target = { x: xOf(bHz, box) + 6, y: box.top + 0.6 * box.height };
  expect(await onOverlay(page, target.x, target.y)).toBe(true);
  await tap(page, target.x, target.y);
  await expect(tune.getByRole('tab', { name: /^VFO B,/ })).toHaveAttribute('aria-selected', 'true');
  expect(await freqOf(spinB), 'B moved').toBe(bHz);
  await tune.getByRole('tab', { name: /^VFO A,/ }).click();
  expect(await freqOf(page.getByRole('spinbutton', { name: 'VFO A frequency' })), 'A was tuned').toBe(aHz);
});

// The VFO flags on a tablet's narrow spectrum: three VFOs, the
// active one carrying a long bookmark name, a fourth off the view. Every
// flag, collapsed or whole, is a 24 × 24 target nothing lies over (its
// centre and its corners land on it), and axe's target-size finds nothing
// (the sweep in fit.spec found collapsed letters under the active flag).
const FLAG_PROFILE = JSON.stringify({
  sticks: {
    '3034:10296:00000001': {
      vfos: [
        { freqHz: 98_800_000, mode: 'wfm', bandwidth: 200_000, stepHz: 100_000, squelch: 0, rdsRegion: 'europe' },
        { freqHz: 99_600_000, mode: 'wfm', bandwidth: 200_000, stepHz: 100_000, squelch: 0 },
        { freqHz: 98_400_000, mode: 'nfm', bandwidth: 12_500, stepHz: 12_500, squelch: 0 },
      ],
      activeVfoId: 'A',
    },
  },
  bookmarks: [{ id: 'bm-long', name: 'Regional broadcaster, northern relay, morning programme on 98.8', freqHz: 98_800_000, mode: 'wfm', showOnSpectrum: false }],
});

test.describe('RTL-SDR on a tablet: the VFO flags', () => {
  test.use({ rtlsdrScenario: 'rds' });

  test('at 834 px every flag is a whole 24 × 24 target, never under another flag or an edge marker; axe target-size clean', async ({ page, rtlsdr, storage, axe }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await storage.seed({ 'ats-mini-sdr-settings': FLAG_PROFILE });
    await page.goto('/en');
    await pair(page);
    const flags = page.locator('[data-testid^="sdr-vfo-flag-"]');
    await expect(flags).toHaveCount(2);
    await expect(page.locator('[data-testid="sdr-vfo-flag-C"]')).toHaveAttribute('data-collapsed', '');
    const report = await flags.evaluateAll(els => els.map(el => {
      const b = el.getBoundingClientRect();
      const on = (x, y) => el === document.elementFromPoint(x, y) || el.contains(document.elementFromPoint(x, y));
      const points = [[b.left + b.width / 2, b.top + b.height / 2], [b.left + 2, b.top + 2], [b.right - 2, b.top + 2], [b.left + 2, b.bottom - 2], [b.right - 2, b.bottom - 2]];
      return { id: el.dataset.testid, width: b.width, height: b.height, covered: points.filter(([x, y]) => !on(x, y)).length };
    }));
    for (const flag of report) {
      expect(flag.width, `${flag.id} width`).toBeGreaterThanOrEqual(24);
      expect(flag.height, `${flag.id} height`).toBeGreaterThanOrEqual(24);
      expect(flag.covered, `${flag.id}: something lies over it`).toBe(0);
    }
    const scan = await axe.scan({ include: '[data-testid="sdr-spectrum-overlay"]' });
    expect(scan.filter(v => /target-size/.test(JSON.stringify(v)))).toEqual([]);
  });
});

// The spectrum toolbar on a tablet: one row at 834 × 1194,
// 1024 × 768 and 640 × 960 in every locale. A wrapped Full-screen button cost 44 px
// above the canvas; the tools that do not fit go into "More spectrum tools".
test.describe('RTL-SDR on a tablet: the spectrum toolbar', () => {
  for (const [locale, label] of [['en', null], ['pl', 'Polski'], ['de', 'Deutsch'], ['it', 'Italiano']]) {
    test(`${locale}: one row at 834 × 1194, 1024 × 768 and 640 × 960`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      test.setTimeout(60_000);
      await page.goto('/en');
      await pair(page);
      if (label) {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.getByRole('banner').getByRole('button', { name: 'Language: English' }).click();
        await page.getByRole('banner').getByRole('list', { name: 'Language' }).getByRole('link', { name: label }).click();
        await page.waitForURL(url => url.pathname === `/${locale}`);
      }
      for (const size of [{ width: 834, height: 1194 }, { width: 1024, height: 768 }, { width: 640, height: 960 }]) {
        await page.setViewportSize(size);
        await page.waitForTimeout(300);
        const rows = await page.locator('[data-sdr-spectrum] [role="toolbar"]').evaluate(bar => {
          const tops = new Set();
          for (const child of bar.children) {
            const box = child.getBoundingClientRect();
            if (box.width > 0 && box.height > 1) tops.add(Math.round(box.top + box.height / 2));
          }
          // Items share a row when their centres are within 8 px.
          const sorted = [...tops].sort((a, b) => a - b);
          return sorted.filter((y, i) => i === 0 || y - sorted[i - 1] > 8).length;
        });
        expect(rows, `${locale} ${size.width} × ${size.height}: the toolbar wraps`).toBe(1);
        // Full screen is still one press away: in the row, or in More.
        const inRow = await page.locator('[data-sdr-spectrum] [role="toolbar"]').getByRole('button', { name: /\(F\)$/ }).count();
        const more = page.locator('[data-sdr-spectrum] [role="toolbar"]').getByRole('button', { name: /More spectrum tools|Więcej narzędzi widma|Weitere Spektrum|Altri strumenti/ });
        expect(inRow + (await more.count())).toBeGreaterThan(0);
      }
    });
  }
});
