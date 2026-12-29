import { expect, test } from '../../support/test.mjs';

// axe over the controller's surfaces:
// connected cards, the Memory & stations sidebar with its sponsor card, and
// the slot dialogs.

const settle = page => page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running'));

async function connect(page) {
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
  // The "Radio connected." toast floats over whatever is under it for six
  // seconds; axe would count that overlap against the targets below.
  await page.getByRole('button', { name: 'Dismiss notification' }).click();
}

test.describe('controller accessibility', () => {
  test('connected: cards, sidebar and sponsor card', async ({ page, axe }) => {
    await connect(page);
    if (page.viewportSize().width < 640) await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Memory' }).click();
    await expect(page.getByRole('list', { name: 'Memory slots' }).getByRole('listitem').first()).toBeVisible();
    await settle(page);
    expect(await axe.scan({ include: ['main', 'aside[aria-label="Memory and stations"]'] })).toEqual([]);
  });

  test('the firmware update notice', async ({ page, api, axe }) => {
    await api.mock('/api/firmware-releases', {
      json: [{ tag: 'v2.42', version: '2.42', publishedAt: '2026-09-29T10:00:00Z', url: 'https://github.com/esp32-si4732/ats-mini/releases/tag/v2.42', assets: [] }],
    });
    await connect(page);
    await expect(page.getByRole('status').filter({ hasText: 'Firmware 2.42 is available' })).toBeVisible();
    await settle(page);
    expect(await axe.scan({ include: '[role="status"]' })).toEqual([]);
  });

  test('slot edit and delete dialogs', async ({ page, axe }) => {
    await connect(page);
    if (page.viewportSize().width < 640) await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Memory' }).click();
    await page.getByRole('button', { name: 'Edit slot 7', exact: true }).click();
    const edit = page.getByRole('dialog', { name: 'Edit slot 07' });
    await expect(edit).toBeVisible();
    await settle(page);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await edit.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByRole('alertdialog', { name: 'Delete slot 07?' })).toBeVisible();
    await settle(page);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
  });

  test('stations panel with its filters open', async ({ page, axe }) => {
    await page.clock.setFixedTime(new Date('2026-09-28T12:30:00Z'));
    await connect(page);
    if (page.viewportSize().width < 640) await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Stations' }).click();
    else await page.getByRole('tab', { name: /^Stations/ }).click();
    await expect(page.getByRole('list', { name: 'EiBi stations' }).getByRole('listitem').first()).toBeVisible();
    await page.getByRole('button', { name: 'Filters' }).click();
    await settle(page);
    expect(await axe.scan({ include: 'aside[aria-label="Memory and stations"]' })).toEqual([]);
  });
});
