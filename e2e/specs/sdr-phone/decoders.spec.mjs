// App code (not a port).
import { expect, test } from '../../support/test.mjs';
import { clippedTexts, expectFits, expectFocusNotOnBody, pair, sections, startProbeDecoder } from '../../support/sdr.mjs';

// The decoders on a phone (project sdr-mobile, Pixel 7 at 390 × 844): More → Decoders opens the
// Output bar on the tab, the probe decoder (e2e build only)
// starts from "Add decoder", its card fits 390 and 320 px with nothing cut,
// and Stop hands focus to "Add decoder".

test.use({ rtlsdrScenario: 'decoders' });

test('More → Decoders, add the probe, the card fits 390 px, Stop', async ({ page, rtlsdr, axe }) => {
  test.setTimeout(90_000);
  await page.goto('/en');
  await pair(page, { rtlsdr });

  await sections(page).getByRole('button', { name: 'More' }).click();
  const moreSheet = page.getByRole('dialog', { name: 'More' });
  await expect(moreSheet).toBeVisible();
  await moreSheet.getByRole('region', { name: 'Radio tools' }).getByRole('button', { name: /^Decoders/ }).click();
  await expect(moreSheet).toBeHidden();
  const tab = page.getByTestId('sdr-output-bar').getByRole('tab', { name: /^Decoders/ });
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expectFocusNotOnBody(page, 'More → Decoders');

  const card = await startProbeDecoder(page, 'probe');
  await card.scrollIntoViewIfNeeded();
  const box = await card.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390 + 0.5);
  await expectFits(page, 390, 'page', 'the decoder card');
  expect(await clippedTexts(page, '[data-decoder-id="probe"]')).toEqual([]);
  expect(await axe.scan({ include: '[data-decoder-id="probe"]' })).toEqual([]);
  // The narrowest phone too (1.4.10).
  await expectFits(page, 320, 'page', 'the decoder card');
  expect(await clippedTexts(page, '[data-decoder-id="probe"]')).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });

  await card.getByRole('button', { name: 'Stop Test decoder' }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId('sdr-output-bar').getByRole('button', { name: /^Add decoder/ })).toBeFocused();
});
