import { expect, test } from '../../support/test.mjs';
import { clippedTexts, openRailSection, pair } from '../../support/sdr.mjs';

// The settings rail: no cut labels in any section, any language; the Radio
// section shows only what the mode uses; Volume has -/+. The grid's own sweep (Source and
// Display: nothing sideways, the tips, the phone sheet) is rail-fit.spec.mjs.

const RAIL = '[data-testid="sdr-settings-rail"]';
// The connect card's first button, with the earlier words while both exist.
const PAIR = {
  en: /^(Choose your receiver|Pair a new stick)$/,
  pl: /^(Wybierz odbiornik|Sparuj nowy odbiornik)$/,
  de: /^(Wähle deinen Empfänger|Weiteren Empfänger koppeln)$/,
  it: /^(Scegli la chiavetta|Scegli il ricevitore|Associa una nuova chiavetta)$/,
};

async function pairIn(page, locale) {
  await page.goto(`/${locale}`);
  await page.getByTestId('sdr-connect').getByRole('button', { name: PAIR[locale] }).first().click();
  await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
}

test.describe('RTL-SDR: settings rail', () => {
  for (const width of [1280, 1440]) {
    for (const locale of ['en', 'pl', 'de', 'it']) {
      test(`no label is cut in any section at ${width} px (${locale})`, async ({ page, rtlsdr }) => {
        void rtlsdr;
        test.setTimeout(60_000);
        await page.setViewportSize({ width, height: 900 });
        await pairIn(page, locale);
        // Display and Recording left the rail.
        for (const id of ['source', 'radio', 'audio']) {
          const trigger = page.locator(`${RAIL} button[aria-controls="sdr-sec-${id}"]`);
          if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
          await expect(page.locator(`#sdr-sec-${id}`)).toBeVisible();
          // The map tiles are labels that WRAP their own hidden radio, which
          // clippedTexts reads as "label overlaps its control": by design.
          const problems = (await clippedTexts(page, RAIL)).filter(p => !/^label overlaps its control: label\.map(Tile|Checked)/.test(p));
          expect(problems, `${id} at ${width} px in ${locale}`).toEqual([]);
        }
      });
    }
  }

  // The collapsed rail is its 56 px strip with the
  // three shortcuts; one reopens the rail at its section with focus on the
  // section's trigger. Every word fits its button, in every language.
  for (const width of [1280, 1440]) {
    for (const locale of ['en', 'pl', 'de', 'it']) {
      test(`collapsed: the strip's shortcuts reopen the rail at their section at ${width} px (${locale})`, async ({ page, rtlsdr, axe }) => {
        void rtlsdr;
        test.setTimeout(60_000);
        await page.setViewportSize({ width, height: 900 });
        await pairIn(page, locale);
        const rail = page.locator(RAIL);
        await rail.locator('[data-sdr-rail-collapse]').click();
        await expect(rail).toBeHidden();
        const strip = page.getByTestId('sdr-settings-strip');
        await expect(strip).toBeVisible();
        const toggle = strip.locator('[data-sdr-rail-expand]');
        await expect(toggle).toBeFocused();
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        const problems = await page.evaluate(() => [...document.querySelectorAll('[data-testid="sdr-settings-strip"] button')].flatMap(button => {
          const b = button.getBoundingClientRect();
          const label = button.querySelector('span');
          const out = [];
          if (b.width < 44 || b.height < 44) out.push(`${button.textContent || 'toggle'}: ${Math.round(b.width)} × ${Math.round(b.height)} px`);
          if (label) {
            const l = label.getBoundingClientRect();
            if (l.left < b.left - 0.5 || l.right > b.right + 0.5) out.push(`"${label.textContent}" is ${Math.round(l.width)} px in ${Math.round(b.width)}`);
          }
          return out;
        }));
        expect(problems).toEqual([]);
        if (width === 1280 && locale === 'en') expect(await axe.scan({ include: '[data-testid="sdr-settings-strip"]' })).toEqual([]);
        // The centre column takes the room the rail gave up.
        const centre = await page.getByTestId('sdr-spectrum-section').boundingBox();
        const stripBox = await strip.boundingBox();
        expect(centre.x - (stripBox.x + stripBox.width)).toBeCloseTo(16, 0);

        await strip.locator('[data-sdr-rail-section="audio"]').click();
        await expect(rail).toBeVisible();
        await expect(strip).toHaveCount(0);
        const trigger = rail.locator('[data-sdr-rail-trigger="audio"]');
        await expect(trigger).toHaveAttribute('aria-expanded', 'true');
        await expect(trigger).toBeFocused();
        expect(await page.evaluate(() => window.location.hash)).toBe('');
      });
    }
  }

  // A control the mode ignores is hidden, not greyed out; the last
  // line counts what other modes have. The mode is the VFO bar's.
  test('AM hides the FM, CW, RAW and CTCSS rows; WFM shows stereo and RDS again; Volume + reads 65; axe is clean', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/en');
    await pair(page);
    await openRailSection(page, 'Radio');
    const section = page.locator('#sdr-sec-radio');
    const mode = page.locator('#sdr-vfo-mode');
    // The A key (AM) pressed on NFM's High-pass switch takes the switch away
    // under the focus: focus goes to the section's caption, not <body>.
    await mode.selectOption('nfm');
    const highpass = section.getByRole('switch', { name: 'High-pass (hide CTCSS tone)' });
    await highpass.focus();
    await page.keyboard.press('a');
    await expect(mode).toHaveValue('am');
    await expect(section.getByRole('heading', { name: 'Demodulator · AM' })).toBeFocused();
    for (const [role, name] of [
      ['radiogroup', 'De-emphasis'], ['radiogroup', 'FM deviation'], ['switch', 'Stereo'], ['combobox', 'RDS region'],
      ['textbox', 'CW pitch'], ['combobox', 'RAW output'], ['combobox', 'CTCSS tone'], ['switch', 'High-pass (hide CTCSS tone)'],
    ]) {
      await expect(section.getByRole(role, { name, exact: true }), name).toHaveCount(0);
    }
    await expect(section.getByRole('textbox', { name: 'Passband shift' })).toBeVisible();
    await expect(section.getByText('8 options for other modes are hidden in AM.')).toBeVisible();
    expect(await section.locator('[aria-disabled="true"]').count()).toBe(0);
    expect(await axe.scan({ include: RAIL })).toEqual([]);

    await mode.focus();
    await mode.selectOption('wfm');
    await expect(section.getByRole('heading', { name: 'Demodulator · WFM' })).toBeVisible();
    await expect(section.getByRole('switch', { name: 'Stereo', exact: true })).toBeVisible();
    await expect(section.getByRole('combobox', { name: 'RDS region' })).toBeVisible();
    await expect(section.getByRole('radiogroup', { name: 'De-emphasis' })).toBeVisible();
    await expect(section.getByRole('textbox', { name: 'Passband shift' })).toHaveCount(0);
    await expect(section.getByText('6 options for other modes are hidden in WFM.')).toBeVisible();
    // The mode change left focus on the select that made it.
    await expect(mode).toBeFocused();

    await openRailSection(page, 'Audio');
    // The rail's own (the strip has a master volume too).
    const slider = page.locator(RAIL).getByRole('slider', { name: 'Volume' });
    const before = Number(await slider.inputValue());
    await page.locator(RAIL).getByRole('button', { name: 'Increase Volume' }).click();
    await expect(slider).toHaveValue(String(Math.min(100, before + 5)));
  });
});
