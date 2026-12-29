// App code (not a port). The file session's transport bar on a phone: two rows (the buttons,
// then the slider), 48 px targets, and no sideways scroll at 320 px in
// four locales (1.4.10). The language switch is the header's, so the file
// session outlives it (a page load would close the file).
import { expect, test } from '../../support/test.mjs';
import { workbenchWav } from '../../support/iqFiles.mjs';
import { switchLocale } from '../../support/sdr.mjs';

const bar = page => page.getByTestId('sdr-playback-bar');
const LANGUAGE_TRIGGER = /^(Language|Język|Sprache|Lingua): /;

async function openWorkbench(page) {
  await page.goto('/en');
  const card = page.getByTestId('sdr-connect');
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.getByTestId('sdr-iq-input').setInputFiles(workbenchWav());
  await expect(bar(page)).toBeVisible({ timeout: 20_000 });
}

/** What does not fit at this width: the page or the bar wider than the window, clipped text in the bar. */
function fitProblems(page) {
  const width = page.viewportSize().width;
  return page.locator('[data-testid="sdr-playback-bar"]').evaluate((el, viewWidth) => {
    const problems = [];
    if (document.documentElement.scrollWidth > viewWidth) problems.push(`page ${document.documentElement.scrollWidth} > ${viewWidth}`);
    for (const node of [el, ...el.querySelectorAll('*')]) {
      const box = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.position === 'absolute' || box.width === 0) continue;
      if (box.right > viewWidth + 0.5 || box.left < -0.5) problems.push(`${node.tagName}.${node.className} at ${Math.round(box.left)}–${Math.round(box.right)}`);
      if (style.textOverflow !== 'ellipsis' && node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1 && node.tagName !== 'INPUT') {
        problems.push(`clipped ${node.tagName}.${node.className}: ${node.scrollWidth} > ${node.clientWidth}`);
      }
    }
    return problems;
  }, width);
}

test.describe('RTL-SDR mode on a phone: the transport bar', () => {
  test('two rows, 48 px targets, fits at 320 px in en, pl, de and it', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    expect(rtlsdr).toBeTruthy(); // the fixture seeds the RTL-SDR family; no stick is paired
    await openWorkbench(page);
    // Paused, so the clock holds still while the layout is measured.
    await bar(page).locator('[data-sdr-playback-toggle]').click();
    await expect(bar(page).locator('[data-sdr-playback-toggle]')).toHaveAccessibleName('Play');

    // Two rows: the slider starts below the buttons.
    const toggleBox = await bar(page).locator('[data-sdr-playback-toggle]').boundingBox();
    const sliderBox = await bar(page).getByRole('slider').boundingBox();
    expect(sliderBox.y).toBeGreaterThanOrEqual(toggleBox.y + toggleBox.height - 1);
    // Two compact rows: the position row is as tall as its slider, not its 240 px basis.
    const barBox = await bar(page).boundingBox();
    expect(barBox.y + barBox.height).toBeLessThanOrEqual(sliderBox.y + sliderBox.height + 24);

    // 48 × 48 targets (touch): Play, Loop, Speed and the slider's −/+.
    const targets = [
      bar(page).locator('[data-sdr-playback-toggle]'),
      bar(page).getByRole('button', { name: 'Loop' }),
      bar(page).getByRole('button', { name: /^Speed / }),
      ...(await bar(page).locator('[data-sdr-playback-position]').locator('xpath=..').getByRole('button').all()),
    ];
    for (const target of targets) {
      const box = await target.boundingBox();
      expect(Math.round(box.height), await target.getAttribute('aria-label') ?? 'Speed').toBeGreaterThanOrEqual(48);
      expect(Math.round(box.width)).toBeGreaterThanOrEqual(48);
    }

    const locales = [
      { path: '/en', name: 'Playback' },
      { path: '/pl', label: 'Polski', name: 'Odtwarzanie' },
      { path: '/de', label: 'Deutsch', name: 'Wiedergabe' },
      { path: '/it', label: 'Italiano', name: 'Riproduzione' },
    ];
    for (const locale of locales) {
      if (locale.label) {
        await switchLocale(page, { from: LANGUAGE_TRIGGER, label: locale.label, path: locale.path });
      }
      await expect(bar(page)).toHaveAccessibleName(locale.name);
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 800 });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await expect.poll(() => fitProblems(page), { message: `${locale.path} at ${width} px`, timeout: 5_000 }).toEqual([]);
      }
    }
  });
});
