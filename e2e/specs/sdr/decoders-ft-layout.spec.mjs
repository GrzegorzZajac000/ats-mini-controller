// App code (not a port).
// An FT8 or FT4 card holds still (2026-11-08): the values that change by
// themselves (the card's figures, its status word, a new table row) never
// move anything else. In one synchronous sweep over card widths from a phone's
// to a wide desktop's: the changing texts are set to a short and to a long
// value and every other element's box must come out the same.
import { expect, test } from '../../support/test.mjs';
import { injectDecoderView, openOutputTab, pair, startDecoder, switchLocale, tuneVfoTo, watchDecoderWorkers } from '../../support/sdr.mjs';

test.use({ rtlsdrScenario: 'decoders' });

const slotMs = Math.floor(Date.now() / 15_000) * 15_000;
const column = (key, kind, ch) => ({ key, labelKey: `SdrDecoderFt8.columns.${key}`, kind, ...(ch ? { ch } : {}) });
const VIEW = {
  list: { rows: [{ key: 'ft1-1', atMs: slotMs, freqHz: 14_075_500, text: 'CQ SP9FTX KO01' }], dropped: 0 },
  table: {
    columns: [column('time', 'time', 8), column('score', 'num', 4), column('dt', 'num', 4), column('audioHz', 'audioHz', 7), column('message', 'text')],
    rows: [
      { key: 'ft1-1', cells: { time: slotMs, score: 12.5, dt: 0.1, audioHz: 1500, message: 'CQ SP9FTX KO01' }, spotIndex: 0 },
      { key: 'ft1-2', cells: { time: slotMs, score: 8, dt: 0.2, audioHz: 800, message: 'SP9FTX SP5ABC KO02' } },
    ],
  },
  spots: [{ call: 'SP9FTX', freqHz: 14_075_500, mode: 'FT8', atMs: slotMs, grid: 'KO01' }],
};

// In the page, with no await: a tick of the app cannot land inside a sweep.
function sweep({ part, from, to, step }) {
  const card = document.querySelector('[data-decoder-id="ft8"]');
  const box = el => {
    const c = card.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    // A title's box takes what the status leaves: where its text starts and how many lines it has count.
    return [r.left - c.left, r.top - c.top, el.tagName === 'H3' ? 0 : r.width, r.height].map(n => Math.round(n)).join(',');
  };
  const say = (el, text) => {
    el.firstChild.nodeValue = text;
  };
  const dds = [...card.querySelectorAll('dl dd')];
  const status = card.querySelector('header span[data-status]');
  const rows = [...card.querySelectorAll('table tbody tr')];
  const keep = new Map();
  const remember = el => keep.set(el, el.firstChild.nodeValue);
  const parts = {
    stats: {
      changing: dds.slice(1, 4),
      short: ['0', '0', '0.0%'],
      long: ['123.4', '99,999', '100.0%'],
      still: () => [card.querySelector('dl'), ...card.querySelectorAll('dl > div')],
    },
    head: {
      changing: [status],
      short: ['Listening'],
      long: ['Outside the capture'],
      still: () => [card.querySelector('header'), ...card.querySelectorAll('header h3, header button')],
    },
    table: {
      changing: rows.length ? [rows[1].cells[1], rows[1].cells[2], rows[1].cells[3], rows[1].cells[4]] : [],
      short: ['8', '0', '800 Hz', '73'],
      long: ['33.4', '-0.4', '2950 Hz', 'CQ DX SP5ABC/P KO02'],
      still: () => [rows[0], ...rows[0].cells, ...card.querySelectorAll('table thead th')],
    },
  };
  const { changing, short, long, still } = parts[part];
  changing.forEach(remember);
  const before = card.style.width;
  const moved = [];
  for (let width = from; width <= to; width += step) {
    card.style.width = `${width}px`;
    changing.forEach((el, i) => say(el, short[i]));
    const a = still().map(box);
    changing.forEach((el, i) => say(el, long[i]));
    const b = still().map(box);
    const at = a.findIndex((v, i) => v !== b[i]);
    if (at >= 0) moved.push(`${width}px: #${at} ${a[at]} -> ${b[at]}`);
  }
  card.style.width = before;
  for (const [el, text] of keep) el.firstChild.nodeValue = text;
  return moved;
}

test.describe('FT8 on the map', () => {
  test('stations appear by locator, the table names them, nothing breaks', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(120_000);
    await watchDecoderWorkers(page);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '14.074', 'usb');
    const card = await startDecoder(page, 'ft8');
    await expect(card).toHaveAttribute('data-status', 'listening', { timeout: 20_000 });
    await expect(card.getByText('VFO passband widened to 3 kHz')).toBeVisible();
    const point = (label, grid, lat, lon) => ({ key: label, label, grid, lat, lon, atMs: slotMs });
    const map = { points: [point('SP9FTX', 'KO01', 51.5, 21), point('W1AW', 'FN31', 41.5, -73), point('VK3ABC', 'QF22', 42.5 - 80, 145)], tracks: [], ringsKm: [1000, 5000, 10000], fit: 'points' };
    expect(await injectDecoderView(page, { ...VIEW, map })).toBeGreaterThan(0);
    await card.locator('[aria-pressed]').nth(2).click();
    const twin = card.getByRole('table', { name: 'Positions on the map' });
    await expect(twin.getByRole('cell', { name: 'FN31' })).toBeVisible({ timeout: 10_000 });
    await expect(twin.getByRole('columnheader', { name: /Latitude/ })).toHaveCount(0);
    await expect(card.getByRole('group', { name: 'Map of decoded positions' }).locator('canvas')).toBeVisible();
    await page.waitForTimeout(400);
    // All three stations, across the world, are inside the drawn frame (each dot in the accent colour shows).
    await card.screenshot({ path: test.info().outputPath('ft8-map.png') });
    expect(await axe.scan({ include: '[data-decoder-id="ft8"]' })).toEqual([]);
  });
});

test.describe('an FT8 card holds still', () => {
  for (const locale of ['en', 'pl']) {
    test(`figures, status and new rows move nothing else (${locale})`, async ({ page, rtlsdr }) => {
      test.setTimeout(120_000);
      await watchDecoderWorkers(page);
      await page.goto('/en');
      await pair(page, { rtlsdr });
      await tuneVfoTo(page, 'A', '14.074', 'usb');
      const card = await startDecoder(page, 'ft8');
      await expect(card).toHaveAttribute('data-status', 'listening', { timeout: 20_000 });
      expect(await injectDecoderView(page, VIEW)).toBeGreaterThan(0);
      await expect(card.getByText('CQ SP9FTX KO01').first()).toBeVisible({ timeout: 10_000 });
      if (locale !== 'en') {
        await switchLocale(page);
        await openOutputTab(page, 'Dekodery');
      }
      await card.locator('[aria-pressed]').nth(1).click();
      await expect(card.locator('table tbody tr')).toHaveCount(2, { timeout: 10_000 });
      const moved = {};
      for (const part of ['stats', 'head', 'table']) moved[part] = await page.evaluate(sweep, { part, from: 300, to: 1200, step: 10 });
      expect(moved).toEqual({ stats: [], head: [], table: [] });
    });
  }
});
