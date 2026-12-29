import fs from 'node:fs';
import { expect, test } from '../../support/test.mjs';
import { clippedTexts, overrunSince, pair, saveOverrunBase, typeFrequency } from '../../support/sdr.mjs';

// The Scanner tab end to end against the fake
// stick's `scanner` antenna (e2e/support/fakeRtlsdr.mjs): 144.800 MHz never
// goes quiet, 145.625 MHz transmits 2 s in every 6 (NFM, a 1 kHz tone),
// 145.350 MHz 1 s in 6, 147.000 MHz 3 s in 6 (outside a one-window plan:
// the hop case). Keying runs on the stream's own clock.

test.use({ rtlsdrScenario: 'scanner' });
// One test at a time: the fake stick makes its IQ on the page's main thread,
// and two scans in parallel workers starve each other (the hop case lost 3 %
// that way, 0 % on its own).
test.describe.configure({ mode: 'serial' });

const panel = page => page.getByTestId('sdr-side-panel');
// One window at 2.4 MS/s: 144.4–145.9 MHz (121 channels) is ±0.75 MHz around
// its middle, inside the usable ±0.9 MHz (0.75 of the rate, measured on the
// real stick). It holds 144.800, 145.350 and 145.625; the
// full 2 m band (144–146) takes two windows since then.
const ONE_WINDOW = { from: '144.4', to: '145.9' };
const ONE_WINDOW_SAID = 'Scanning 144.400–145.900 MHz, 121 channels.';

/** The header's language switch from any locale (its button ends with the current language's name). */
async function switchLocaleFrom(page, from, label, path) {
  await page.getByRole('banner').getByRole('button', { name: new RegExp(`: ${from}, [A-Z]{2}$`) }).click();
  await page.getByRole('banner').getByRole('link', { name: label }).click();
  await page.waitForURL(url => url.pathname === path);
  await expect(page.getByTestId('sdr-workspace')).toBeVisible();
}
const card = page => panel(page).getByTestId('sdr-scan-card');
const main = page => panel(page).locator('[data-scan-main]');

/**
 * Every text the scan's status region has said, in order: a transition can
 * be replaced by the next one before an assertion reads the region (a hold
 * on a steady carrier comes at once after the start).
 */
async function recordAnnouncements(page) {
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="sdr-scan-status"]');
    window.__scanSaid = [];
    new MutationObserver(() => window.__scanSaid.push(el.textContent.replace(/\u200b/g, ''))).observe(el, { childList: true, characterData: true, subtree: true });
  });
}
const said = page => page.evaluate(() => window.__scanSaid ?? []);

/** Pair, put VFO A at 145.1 MHz, and open the Scanner tab with S. */
async function openScanner(page, rtlsdr) {
  await page.goto('/en');
  await pair(page);
  const base = await saveOverrunBase(rtlsdr);
  await expect(await typeFrequency(page, '145.1M')).toHaveAttribute('aria-valuenow', '145100000');
  // S from the page, not from the frequency field.
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('s');
  const tab = panel(page).getByRole('tab', { name: /^Scanner/ });
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(tab).toBeFocused();
  await recordAnnouncements(page);
  return base;
}

/** The plan: a range in MHz, a step, threshold, on-signal and resume. */
async function plan(page, { from, to, step = '12500', threshold = 'auto', onSignal = 'listen', resume = '2000' }) {
  const p = panel(page);
  await p.getByRole('radio', { name: 'Range' }).click();
  for (const [name, value] of [['From', from], ['To', to]]) {
    const field = p.getByRole('textbox', { name });
    await field.fill(value);
    await field.press('Enter');
  }
  await p.getByRole('combobox', { name: 'Step' }).selectOption(step);
  await p.getByRole('combobox', { name: 'Threshold' }).selectOption(threshold);
  await p.getByRole('combobox', { name: 'On signal' }).selectOption(onSignal);
  await p.getByRole('combobox', { name: 'Resume after' }).selectOption(resume);
}

async function carrierOn(rtlsdr, hz) {
  const snapshot = await rtlsdr.snapshot();
  return snapshot.carriers?.find(c => c.hz === hz)?.on ?? false;
}

test.describe('RTL-SDR: the scanner', () => {
  test('S opens it; a one-window scan holds, locks out, holds again, resumes, exports and stops', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(90_000);
    await openScanner(page, rtlsdr);
    await plan(page, ONE_WINDOW);
    // One window: inside the capture as it is, or the capture moves there once at Start.
    await expect(panel(page).getByText(/^121 channels · (inside the capture|one window: )/)).toBeVisible();

    await main(page).click();
    await expect.poll(() => said(page)).toContain(ONE_WINDOW_SAID);
    // The channel that never goes quiet holds first.
    await expect(card(page)).toContainText('Holding on 144.800.000', { timeout: 10_000 });
    expect(await axe.scan({ include: '[data-testid="sdr-side-panel"]' })).toEqual([]);
    await panel(page).getByRole('button', { name: 'Lock out' }).click();
    await expect(panel(page).getByRole('button', { name: /Locked out · 1 frequency/ })).toBeVisible();

    // 145.625 transmits 2 s in 6: the scan holds there while it does, VFO A on it.
    await expect.poll(() => carrierOn(rtlsdr, 145_625_000), { timeout: 10_000, intervals: [100] }).toBe(true);
    await expect(card(page)).toContainText('Holding on 145.625.000', { timeout: 8_000 });
    await expect(page.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveAttribute('aria-valuenow', '145625000');
    // It goes off; 2 s of silence later the scan goes on.
    await expect.poll(() => carrierOn(rtlsdr, 145_625_000), { timeout: 6_000, intervals: [100] }).toBe(false);
    await expect.poll(() => said(page), { timeout: 2_500 + 1_000 }).toContain('Scanning again.');

    const hits = panel(page).getByRole('list', { name: 'Hits' });
    await expect(hits).toContainText('144.800.000');
    await expect(hits).toContainText('145.625.000');
    const download = page.waitForEvent('download');
    await panel(page).getByRole('button', { name: 'Export hits as CSV' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^scan-hits-.*\.csv$/);
    const lines = fs.readFileSync(await file.path(), 'utf8').trim().split(/\r?\n/);
    expect(lines[0]).toBe('time_utc,frequency_hz,frequency_mhz,level_dbfs,name');
    expect(lines.length - 1).toBeGreaterThanOrEqual(2);

    // Unlock all: the section goes, focus to the main button.
    await panel(page).getByRole('button', { name: /Locked out · 1 frequency/ }).click();
    await panel(page).getByRole('button', { name: 'Unlock all' }).click();
    await expect(panel(page).getByRole('button', { name: /Locked out/ })).toHaveCount(0);
    await expect(main(page)).toBeFocused();

    await panel(page).getByRole('button', { name: 'Stop' }).click();
    await expect(main(page)).toHaveAccessibleName('Start scan');
    await expect(main(page)).toBeFocused();
    // Stop puts the scan VFO back where the scan found it.
    await expect(page.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveAttribute('aria-valuenow', '145100000');
  });

  test('the hits are one tab stop: Tab enters once, ↓ moves, Enter saves, Tab leaves', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    await openScanner(page, rtlsdr);
    await plan(page, ONE_WINDOW);
    await main(page).click();
    await expect(card(page)).toContainText('Holding on 144.800.000', { timeout: 10_000 });
    await panel(page).getByRole('button', { name: 'Stop' }).click();
    // 144.800 never goes quiet and 145.625 keys on: after the stop there are hits, newest first.
    const hits = panel(page).getByRole('list', { name: 'Hits' });
    const saves = hits.getByRole('button', { name: /^Save .* as a bookmark$/ });
    await expect.poll(() => saves.count(), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
    if (await saves.count() < 2) {
      await main(page).click();
      await expect.poll(() => saves.count(), { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
      await panel(page).getByRole('button', { name: 'Stop' }).click();
    }
    const count = await saves.count();
    expect(await saves.evaluateAll(list => list.map(b => b.tabIndex))).toEqual(Array.from({ length: count }, (_, i) => (i === 0 ? 0 : -1)));
    // Tab from the control before the list lands on the first Save, once.
    await panel(page).getByRole('button', { name: 'Export hits as CSV' }).focus();
    await page.keyboard.press('Tab');
    await expect(saves.first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(saves.nth(1)).toBeFocused();
    await page.keyboard.press('Home');
    await expect(saves.first()).toBeFocused();
    await page.keyboard.press('End');
    await expect(saves.nth(count - 1)).toBeFocused();
    // Enter saves: the editor opens for that hit.
    const name = await saves.nth(count - 1).getAttribute('aria-label');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'New bookmark' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(saves.nth(count - 1)).toBeFocused();
    expect(name).toMatch(/^Save /);
    // Tab leaves the list: no other Save takes focus.
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.hasAttribute('data-hit-save'))).toBe(false);
  });

  test('Radio tools → Scanner opens the tab and puts focus on it', async ({ page, rtlsdr }) => {
    test.setTimeout(45_000);
    await page.goto('/en');
    await pair(page);
    // Collapsed by default: the tool opens the panel itself.
    await expect(panel(page)).toBeHidden();
    const strip = page.getByTestId('sdr-status-bar');
    await strip.getByRole('button', { name: 'Radio tools' }).click();
    await strip.getByRole('list').getByRole('button', { name: /^Scanner/ }).click();
    const tab = panel(page).getByRole('tab', { name: /^Scanner/ });
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(tab).toBeFocused();
  });

  test('Activity ranks what was on the air, Live in words, and Reset clears it', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(90_000);
    await openScanner(page, rtlsdr);
    await plan(page, { ...ONE_WINDOW, onSignal: 'log' });
    await main(page).click();
    await expect.poll(() => said(page)).toContain(ONE_WINDOW_SAID);
    await panel(page).getByRole('radio', { name: 'Activity' }).click();
    const rows = panel(page).getByRole('list', { name: 'Busiest frequencies' }).getByRole('listitem');
    // Until the three transmitters are ranked as the keying says (no fixed wait).
    const ranked = async () => {
      const texts = await rows.allTextContents().catch(() => []);
      const at = hz => texts.findIndex(text => text.includes(hz));
      return at('144.800.000') === 0 && texts[0].includes('Live')
        && at('145.625.000') > 0 && at('145.350.000') > at('145.625.000')
        && ['144.800.000', '145.625.000', '145.350.000'].every(hz => /· [1-9]\d* transmissions?/.test(texts[at(hz)] ?? ''));
    };
    await expect.poll(ranked, { timeout: 30_000, intervals: [500] }).toBe(true);
    expect(await axe.scan({ include: '[data-testid="sdr-side-panel"]' })).toEqual([]);
    // Stopped first: a reset on a running scan would start collecting again at once.
    await panel(page).getByRole('radio', { name: 'Scan' }).click();
    await panel(page).getByRole('button', { name: 'Stop' }).click();
    await panel(page).getByRole('radio', { name: 'Activity' }).click();
    await panel(page).getByRole('button', { name: 'Reset statistics' }).click();
    await expect(panel(page).getByText('Statistics reset.')).toBeVisible();
    await expect(panel(page).getByText('Start a scan to collect activity.')).toBeVisible();
  });

  test('a range past the capture hops: it holds on 147.000 and the stream stays whole', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    const base = await openScanner(page, rtlsdr);
    await plan(page, { from: '144', to: '148' });
    await expect(panel(page).getByText(/^321 channels · \d+ windows: the receiver retunes/)).toBeVisible();
    // Every other transmitter (144.800 never goes quiet, 145.625 and 145.350
    // come and go) is locked out when held, so the sweep reaches 147.000.
    await main(page).click();
    await expect.poll(async () => {
      const text = (await card(page).textContent()) ?? '';
      if (text.includes('Holding on 147.000.000')) return true;
      if (/Holding on (?!147\.000\.000)/.test(text)) await panel(page).getByRole('button', { name: 'Lock out' }).click();
      return false;
    }, { timeout: 30_000, intervals: [250] }).toBe(true);
    await expect(page.getByTestId('sdr-status-bar')).toContainText('Stream OK');
    await expect(page.getByText(/Dropping samples|losing samples/)).toHaveCount(0);
    const { lost, streamed } = await overrunSince(rtlsdr, base);
    test.info().annotations.push({ type: 'overrun', description: `${lost} of ${streamed} (${(100 * lost / Math.max(1, streamed)).toFixed(2)} %)` });
    expect(lost / Math.max(1, streamed)).toBeLessThan(0.01);
    await panel(page).getByRole('button', { name: 'Stop' }).click();
  });

  test('tuning the scan VFO stops the scan with a toast; the tab goes idle', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await openScanner(page, rtlsdr);
    await plan(page, ONE_WINDOW);
    await main(page).click();
    await expect(main(page)).toHaveAccessibleName('Pause');
    await typeFrequency(page, '145.2M');
    await expect(page.getByText('Scan stopped: you tuned VFO A.')).toBeVisible();
    await expect(main(page)).toHaveAccessibleName('Start scan');
  });

  test('a lost stick ends the scan without a scan toast; the banner says it; focus on Stop goes to Start', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await openScanner(page, rtlsdr);
    await plan(page, ONE_WINDOW);
    await main(page).click();
    // Running (sweeping, or already holding on the steady 144.800).
    await expect(main(page)).toHaveAccessibleName('Pause');
    // Stop goes away with the scan: focus must land on Start, never <body>.
    await panel(page).getByRole('button', { name: 'Stop' }).focus();
    await rtlsdr.set({ lostAfterMs: 300 });
    await expect(page.getByRole('alert').filter({ hasText: 'RTL-SDR disconnected' })).toBeVisible({ timeout: 10_000 });
    await expect(main(page)).toHaveAccessibleName('Start scan');
    await expect(main(page)).toBeFocused();
    await expect(page.getByText(/^Scan stopped/)).toHaveCount(0);
  });

  test('while holding, with hits and a lockout, the Scanner tab holds its text whole at 1280 px in en, pl, de and it', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    await openScanner(page, rtlsdr);
    await plan(page, { ...ONE_WINDOW, onSignal: 'stay' });
    await main(page).click();
    // Whichever transmitter it holds first (144.800 never goes quiet, 145.625
    // may be on at Start): lock it out, then hold the next one.
    await expect(card(page)).toContainText(/Holding on 14[45]\.\d{3}\.000/, { timeout: 10_000 });
    const first = (await card(page).textContent()).match(/Holding on (14[45]\.\d{3}\.000)/)[1];
    await panel(page).getByRole('button', { name: 'Lock out' }).click();
    await expect(card(page)).toContainText(new RegExp(`Holding on (?!${first.replace(/\./g, '\\.')})14[45]\\.\\d{3}\\.000`), { timeout: 15_000 });
    for (const locale of [null, ['English', 'Polski', '/pl'], ['Polski', 'Deutsch', '/de'], ['Deutsch', 'Italiano', '/it']]) {
      if (locale) {
        await page.setViewportSize({ width: 1440, height: 900 });
        await switchLocaleFrom(page, ...locale);
        await panel(page).getByRole('tab', { name: /^(Skaner|Scanner)/ }).click();
      }
      // The lockouts open, the hits listed, the card holding.
      await panel(page).getByRole('button', { name: /(Locked out|Wykluczone|Ausgeschlossen|Esclus)/ }).click();
      await page.setViewportSize({ width: 1280, height: 900 });
      await expect.poll(() => clippedTexts(page, '[data-testid="sdr-side-panel"]'), {
        message: `Scanner tab at 1280 px (${locale?.[2] ?? '/en'})`, timeout: 5_000,
      }).toEqual([]);
    }
  });
});
