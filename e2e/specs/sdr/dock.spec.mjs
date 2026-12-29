import { expect, test } from '../../support/test.mjs';
import { dockShape, openDock, openRailSection, pair, typeFrequency, vfoFrequencyHz } from '../../support/sdr.mjs';

// The SDR dock on content pages: paired on the receiver page, a
// client-side trip to a guide keeps the stick streaming (SdrService is a
// module singleton) and the guide shows the receiver panel at its start
// edge. The fake stick (e2e/support/fakeRtlsdr.mjs) stands in for the USB.

// A transition cancelled while a panel opens (a control's state transition
// replaced as focus lands) rejects `finished` with AbortError; that is not
// a failure, so wait for the rest.
const settled = locator => locator.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {}))));
const chord = process.platform === 'darwin' ? 'Meta+K' : 'Control+K';

test.describe('RTL-SDR dock on content pages (desktop)', () => {
  test('docked beside a guide while the stick streams; it tunes, folds, and a reload ends the session', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(60_000);
    // The lazy chunks a content page fetches once the stick streams (Step 7).
    const chunks = new Map();
    page.on('response', async response => {
      const url = response.url();
      if (!url.includes('/_next/static/chunks/')) return;
      try { chunks.set(url, (await response.body()).length); } catch { /* aborted */ }
    });
    await page.goto('/en');
    await pair(page, { rtlsdr });
    const connects = (await rtlsdr.counters()).pickerCalls;
    const vfoBefore = await vfoFrequencyHz(page);
    chunks.clear();
    const dock = await openDock(page);
    const fetched = new Map(chunks);
    await expect(dock).toHaveAttribute('data-sdr-dock-shape', 'docked');
    expect(await dockShape(page)).toBe('docked');
    const [dockBox, mainBox] = await Promise.all([dock.boundingBox(), page.getByRole('main').boundingBox()]);
    expect(dockBox.x).toBe(0);
    expect(Math.round(dockBox.width)).toBe(400);
    expect(mainBox.x).toBeGreaterThanOrEqual(dockBox.width - 1);

    // Still streaming after the navigation.
    const bytes = (await rtlsdr.counters()).bulk.bytes;
    await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 5_000 }).toBeGreaterThan(bytes);

    await settled(dock);
    expect(await axe.scan({ include: '#radio-dock' })).toEqual([]);

    // Tune by typing in the dock's field.
    await typeFrequency(page, '145.625M');
    await expect.poll(() => vfoFrequencyHz(page)).toBe(145_625_000);

    // Fold to the rail (the ATS key), focus on the rail's toggle.
    await dock.getByRole('button', { name: 'Receiver panel', expanded: true }).click();
    expect(await dockShape(page)).toBe('rail');
    expect(await page.evaluate(() => localStorage.getItem('ats-mini-radio-dock'))).toBe('collapsed');
    await expect(dock.getByRole('button', { name: 'Receiver panel', expanded: false })).toBeFocused();
    await expect(dock.getByTestId('sdr-dock-rail')).toContainText('145.625');
    await dock.getByRole('button', { name: 'Receiver panel', expanded: false }).click();
    await expect(dock.getByRole('button', { name: 'Receiver panel', expanded: true })).toBeFocused();

    // Back on the receiver page: the same VFO, no second connect.
    await dock.getByRole('link', { name: 'Open the receiver' }).click();
    await expect(page).toHaveURL(/\/en$/);
    await expect(page.getByTestId('sdr-workspace')).toBeVisible();
    await expect(page.getByTestId('sdr-dock')).toHaveCount(0);
    expect(await vfoFrequencyHz(page)).toBe(145_625_000);
    expect(vfoBefore).not.toBe(145_625_000);
    expect((await rtlsdr.counters()).pickerCalls).toBe(connects);

    // A reload ends the session: a guide then has no dock.
    await page.goto('/en/guides');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByTestId('sdr-dock')).toHaveCount(0);
    // Measured, not asserted (the log records it): the JS the guide fetched.
    console.log(`dock: lazy JS fetched on the guide ${[...fetched.values()].reduce((a, b) => a + b, 0)} B in ${fetched.size} chunks: ${[...fetched.keys()].map(u => u.split('/').pop()).join(' ')}`);
  });

  test('the skip link leads into the dock', async ({ page, rtlsdr }) => {
    test.setTimeout(45_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await openDock(page);
    await page.getByRole('link', { name: 'Skip to content' }).focus();
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to radio controls' });
    await expect(skip).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#radio-dock')).toBeFocused();
  });

  test('no dock on the firmware installer', async ({ page, rtlsdr }) => {
    test.setTimeout(45_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await openDock(page);
    await page.getByRole('contentinfo').getByRole('link', { name: 'Firmware installer' }).click();
    await expect(page).toHaveURL(/\/en\/firmware$/);
    await expect(page.getByTestId('sdr-dock')).toHaveCount(0);
    await expect(page.locator('html')).not.toHaveAttribute('data-radio-dock');
  });
});

test.describe('RTL-SDR dock: the stick drops out on a guide', () => {
  test.use({ rtlsdrScenario: 'lost', rtlsdrConfig: { lostAfterMs: 8_000 } });

  test('the dock stays, alerts once, and Reconnect brings the stream back in place', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    const dock = await openDock(page);
    const field = dock.locator('[data-sdr-freq]');
    await field.focus();
    await expect.poll(async () => (await rtlsdr.snapshot()).plugged, { timeout: 15_000 }).toBe(false);

    const alert = dock.getByRole('alert');
    await expect(alert).toContainText('Receiver disconnected', { timeout: 10_000 });
    await expect(alert).toContainText(/\d{2}:\d{2}:\d{2} UTC/);
    await expect(dock.getByRole('button', { name: 'Reconnect' })).toBeFocused();
    const stamp = await alert.evaluate(node => { node.dataset.stamp = 'same'; return node.dataset.stamp; });
    await page.waitForTimeout(1_200);
    await expect(alert).toHaveAttribute('data-stamp', stamp);
    await settled(dock);
    expect(await axe.scan({ include: '#radio-dock' })).toEqual([]);

    await dock.getByRole('button', { name: 'Reconnect' }).click();
    await expect(dock.getByRole('status')).toHaveText('Plug the receiver back in, then press Reconnect.');
    await rtlsdr.plugIn();
    await dock.getByRole('button', { name: 'Reconnect' }).click();
    await expect(dock.getByRole('alert')).toHaveCount(0, { timeout: 15_000 });
    await expect(dock.locator('[data-sdr-freq]')).toBeFocused();
    expect((await rtlsdr.snapshot()).streaming).toBe(true);
    expect((await rtlsdr.counters()).pickerCalls).toBe(1);
  });

  test('Close panel hides the dock and focus goes to the page', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    const dock = await openDock(page);
    await expect(dock.getByRole('alert')).toContainText('Receiver disconnected', { timeout: 20_000 });
    await dock.getByRole('button', { name: 'Close panel' }).click();
    await expect(page.getByTestId('sdr-dock')).toHaveCount(0);
    await expect(page.locator('#main-content')).toBeFocused();
  });
});

// With the dock, a guide's ⌘K tunes with the SDR syntax and
// offers the receiver page; Help → Keyboard shortcuts lists the SDR keys
// with a note that they work on the receiver page; the keys do nothing here.
test.describe('RTL-SDR dock: search and shortcuts on a guide', () => {
  test('⌘K "145,625 am" tunes VFO A; no workspace tools; the SDR shortcuts list with its note; R does nothing', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    const dock = await openDock(page);
    const field = dock.locator('[data-sdr-freq]');
    expect(await vfoFrequencyHz(page)).not.toBe(145_625_000);

    await page.keyboard.press(chord);
    const dialog = page.getByRole('dialog', { name: 'Search' });
    const search = dialog.getByRole('combobox', { name: 'Search pages and stations' });
    await expect(search).toBeFocused();
    await search.fill('145,625 am');
    await expect(dialog.getByRole('group', { name: 'Frequency' }).getByRole('option')).toHaveText(/^Tune VFO A to 145\.625 MHz, AM/);
    await settled(dialog);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(field).toHaveAttribute('aria-valuenow', '145625000');
    await expect(dock.getByRole('combobox', { name: 'Mode' })).toHaveValue('am');
    // A typed ⌘K tune is remembered for the keypad's recent list.
    const recent = () => page.evaluate(() => JSON.parse(localStorage.getItem('ats-mini-sdr-settings') ?? '{}').recentTunes ?? []);
    await expect.poll(async () => (await recent())[0]).toEqual(expect.objectContaining({ freqHz: 145_625_000, mode: 'am' }));
    // A tune that landed says nothing.
    await expect(page.locator('[data-toast-stack] [role="status"], [data-toast-stack] [role="alert"]').filter({ hasText: /\S/ })).toHaveCount(0);

    // The receiver page and the shortcuts are offered; the workspace's tools are not.
    await page.keyboard.press(chord);
    await search.fill('receiver');
    await expect(dialog.getByRole('option', { name: /^Open the receiver/ })).toBeVisible();
    await expect(dialog.getByRole('option', { name: /^Receiver settings/ })).toHaveCount(0);
    await search.fill('scanner');
    // The workspace's Scanner tool is an action; a guide titled "Scanner, …" is not one.
    await expect(dialog.getByRole('group', { name: 'Actions' }).getByRole('option', { name: /^Scanner/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // Help → Keyboard shortcuts: the SDR list, with the note; Escape returns to Help.
    const help = page.getByRole('banner').getByRole('button', { name: 'Help' });
    await help.click();
    await page.getByRole('banner').getByRole('button', { name: 'Keyboard shortcuts' }).click();
    const list = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await expect(list).toBeVisible();
    await expect(list).toHaveAccessibleDescription('These keys work on the receiver page.');
    await expect(list).toContainText('Record / stop');
    await settled(list);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    await expect(help).toBeFocused();

    // No SDR key handler on a content page (2.1.4): R and M change nothing.
    await page.locator('#main-content').focus();
    await page.keyboard.press('r');
    await page.keyboard.press('m');
    await page.waitForTimeout(500);
    await expect(dock.getByRole('button', { name: /^Record/ })).toHaveAttribute('aria-pressed', 'false');
    await expect(dock.locator('[data-sdr-dock-rec]')).toHaveCount(0);
  });
});

test.describe('RTL-SDR dock: shortcuts from the phone More sheet', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('a guide with the dock: More → Keyboard shortcuts opens the SDR list with its note', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await openDock(page);
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'More' }).click();
    await page.getByRole('dialog', { name: 'More' }).getByRole('button', { name: 'Keyboard shortcuts' }).click();
    const list = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await expect(list).toBeVisible();
    await expect(list).toHaveAccessibleDescription('These keys work on the receiver page.');
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  });
});

// The overload in the dock, against the fake's `hot` scenario
// (a +3 dBFS carrier inside the capture at the manual 19.7 dB).
test.describe('RTL-SDR dock: overload on a guide', () => {
  test.use({ rtlsdrScenario: 'hot' });

  test('the panel says "Overload" with what to do and links to the receiver settings; the rail marks it', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    // A fixed gain, so the Auto loop does not clear it first (overload.spec's rule).
    await openRailSection(page, 'Source');
    await page.getByTestId('sdr-workspace').getByRole('radio', { name: 'Manual' }).click();
    await expect(page.getByTestId('sdr-status-bar').getByRole('button', { name: /^Overload/ })).toBeVisible({ timeout: 6_000 });
    // Leave Radio as the open section, so landing on Source proves the request.
    await openRailSection(page, 'Radio');
    await expect(page.locator('[data-sdr-rail-trigger="source"]')).toHaveAttribute('aria-expanded', 'false');

    const dock = await openDock(page);
    const block = dock.getByTestId('sdr-dock-overload');
    await expect(block).toBeVisible({ timeout: 6_000 });
    await expect(block).toContainText('Overload');
    await expect(block).toContainText('The input is overloaded: lower the gain');
    // Found on the receiver page already: not said again here, not even late
    // (held past three health polls, 1.5 s).
    const news = page.locator('[data-sdr-dock-overload-news]');
    await expect(news).toHaveText('');
    await page.waitForTimeout(1_800);
    await expect(news).toHaveText('');
    await settled(dock);
    expect(await axe.scan({ include: '#radio-dock' })).toEqual([]);

    // Folded: the rail's mark, and its name says it.
    await dock.getByRole('button', { name: 'Receiver panel', expanded: true }).click();
    const rail = dock.getByTestId('sdr-dock-rail');
    await expect(rail.locator('[data-sdr-dock-overload-mark]')).toBeVisible();
    await expect(rail).toContainText(/MHz, \w+, input overloaded/);
    await dock.getByRole('button', { name: 'Receiver panel', expanded: false }).click();

    // The link lands on the receiver page with Source open,
    // even after another section was the one open last.
    await block.getByRole('link', { name: 'Open the receiver settings' }).click();
    await expect(page).toHaveURL(/\/en$/);
    await expect(page.getByTestId('sdr-workspace')).toBeVisible();
    const settingsRail = page.getByTestId('sdr-settings-rail');
    await expect(settingsRail).toBeVisible();
    await expect(settingsRail.locator('[data-sdr-rail-trigger="source"]')).toHaveAttribute('aria-expanded', 'true');
    await expect(settingsRail.getByRole('slider', { name: 'Gain' })).toBeVisible();
  });
});
