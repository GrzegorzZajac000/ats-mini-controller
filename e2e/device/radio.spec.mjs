import { expect, test } from './device.mjs';

// The real radio (see device.mjs). Everything here is read-only or undone
// before the test ends: no memory or theme writes, the volume and the
// frequency go back to where they were.

test.describe.configure({ mode: 'serial' });

const display = page => page.getByRole('region', { name: 'Radio display' });

// The display card's readings as { freq, band, mode, vol, fw, … }.
const readings = page => display(page).locator('dl').first().evaluate(dl => Object.fromEntries([...dl.querySelectorAll('dt')].map(dt => [dt.textContent.trim().toLowerCase(), dt.nextElementSibling?.textContent.trim() ?? ''])));

// The readout in Hz: "103.90 MHz", "7310 kHz", "7250.250 kHz" (AM shows no
// decimals, SSB three), with whatever space the display uses.
const hzOf = text => {
  const [, value, unit] = /([\d.]+)\s*(MHz|kHz)/.exec(text) ?? [];
  return value ? Math.round(Number(value) * (unit === 'MHz' ? 1e6 : 1e3)) : NaN;
};
const tunedHz = async page => hzOf((await readings(page)).freq);

async function connect(page) {
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  // Frames are what matter: the status bar shows the link before any arrive.
  await expect.poll(async () => (await readings(page)).freq ?? '—', { timeout: 20_000, message: 'no status frame from the radio' })
    .toMatch(/\d/);
}

test('connects over USB, streams status and identifies the firmware', async ({ page, radio }) => {
  await connect(page);
  const r = await readings(page);
  test.info().annotations.push({ type: 'radio', description: JSON.stringify(r) });
  expect(r.fw).toMatch(/^v\d\.\d\d$/);
  await expect(page.getByRole('region', { name: 'Radio status' })).toContainText('USB · 115200');
  await page.getByRole('button', { name: /^Connection: USB/ }).click();
  await expect(page.getByText(/^Firmware: /)).toBeVisible({ timeout: 15_000 });
  expect(radio.problems, `the app wrote ${JSON.stringify(radio.sent())}`).toEqual([]);
});

test('captures the screen', async ({ page }) => {
  await connect(page);
  await page.getByRole('button', { name: 'Capture' }).click();
  await expect(display(page).getByRole('img', { name: /^Radio screen: / })).toBeVisible({ timeout: 20_000 });
  await expect(display(page).getByRole('status').filter({ hasText: /Screen capture/ })).toHaveText('Screen capture complete.');
});

test('volume one step up and back', async ({ page }) => {
  await connect(page);
  const volume = async () => Number(((await readings(page)).vol || '').split('/')[0]);
  const start = await volume();
  test.skip(!Number.isFinite(start) || start >= 63, `volume is ${start}`);
  const controls = page.getByRole('region', { name: 'Controls' });
  await controls.getByRole('button', { name: 'Increase Volume' }).click();
  await expect.poll(volume, { timeout: 10_000 }).toBe(start + 1);
  await controls.getByRole('button', { name: 'Decrease Volume' }).click();
  await expect.poll(volume, { timeout: 10_000 }).toBe(start);
});

test('tunes nearby and back', async ({ page }) => {
  await connect(page);
  const start = await readings(page);
  const [value, unit] = start.freq.replace(/ /g, '').split(' ');
  const hz = Number(value) * (unit === 'MHz' ? 1e6 : 1e3);
  // FM: 0.1 MHz; AM/SSB: 5 kHz, towards the middle of the band.
  const delta = unit === 'MHz' ? 100_000 : 5_000;
  const target = hz + (hz > 20e6 ? -delta : delta);
  const input = page.getByRole('textbox', { name: 'Frequency' });
  const tuneTo = async targetHz => {
    await page.getByRole('radio', { name: unit }).click();
    await input.fill(unit === 'MHz' ? (targetHz / 1e6).toFixed(2) : String(targetHz / 1e3));
    await input.press('Enter');
    await expect.poll(() => tunedHz(page), { timeout: 20_000 }).toBe(targetHz);
  };
  await tuneTo(target);
  await tuneTo(hz);
  expect((await readings(page)).band).toBe(start.band);
});

test('reads the memory slots (read only)', async ({ page }) => {
  await connect(page);
  const slots = page.getByRole('list', { name: 'Memory slots' });
  await expect(slots.getByRole('listitem')).toHaveCount(99);
  await expect(page.getByText(/of 99 slots used/)).toBeVisible();
});

// Firmware 2.43 moved SSB onto a fixed 28 kHz tuning grid (the BFO no longer
// depends on the tuning direction). The tune engine plans with `F<hz>` and the
// BFO it reads back, so an SSB tune below 1 kHz must still land exactly.
// Everything is put back: the 41 m band's frequency and mode, then FM.
test('tunes SSB below 1 kHz and puts the band back', async ({ page }) => {
  await connect(page);
  const start = await readings(page);
  const tune = page.getByRole('region', { name: 'Tune' });
  const controls = page.getByRole('region', { name: 'Controls' });
  const input = page.getByRole('textbox', { name: 'Frequency' });
  const mode = async () => (await readings(page)).mode;

  await tune.getByRole('button', { name: 'Switch to the 41 m band' }).click();
  await expect.poll(async () => (await readings(page)).band, { timeout: 20_000 }).toMatch(/41/);
  const band = await readings(page);
  test.info().annotations.push({ type: 'band before', description: JSON.stringify(band) });

  const cycleTo = async wanted => {
    for (let i = 0; i < 6 && !wanted.test(await mode()); i += 1) {
      const before = await mode();
      await controls.getByRole('button', { name: 'Next mode' }).click();
      await expect.poll(mode, { timeout: 10_000 }).not.toBe(before);
    }
    expect(await mode()).toMatch(wanted);
  };
  const tuneKhz = async text => {
    await page.getByRole('radio', { name: 'kHz' }).click();
    await input.fill(text);
    const t0 = Date.now();
    await input.press('Enter');
    await expect.poll(() => tunedHz(page), { timeout: 30_000 }).toBe(Math.round(Number(text) * 1e3));
    test.info().annotations.push({ type: `tune ${text} kHz`, description: `${Date.now() - t0} ms` });
  };

  try {
    await cycleTo(/^(LSB|USB)$/);
    await tuneKhz('7250.25');
    await tuneKhz('7251.75');
    await tuneKhz('7250');
  } finally {
    // Back to the band's own frequency and mode, then to where the test started.
    await tuneKhz(String(hzOf(band.freq) / 1e3));
    await cycleTo(new RegExp(`^${band.mode}$`));
    const [value, unit] = start.freq.split(/\s+/);
    await page.getByRole('radio', { name: unit }).click();
    await input.fill(value);
    await input.press('Enter');
    await expect.poll(() => tunedHz(page), { timeout: 30_000 }).toBe(hzOf(start.freq));
    expect(await mode()).toBe(start.mode);
  }
});

// 7300 kHz is in both 40M (ham, LSB) and 41M (broadcast, AM). Typed while on
// FM it used to land in 40M LSB; FM now ranks bands as AM does.
test('a shortwave frequency typed on FM lands in the broadcast band', async ({ page }) => {
  await connect(page);
  const start = await readings(page);
  const tune = page.getByRole('region', { name: 'Tune' });
  const input = page.getByRole('textbox', { name: 'Frequency' });
  const tuneTo = async (text, unit) => {
    await page.getByRole('radio', { name: unit }).click();
    await input.fill(text);
    await input.press('Enter');
    await expect.poll(() => tunedHz(page), { timeout: 30_000 }).toBe(hzOf(`${text} ${unit}`));
  };
  try {
    await tune.getByRole('button', { name: 'Switch to the FM band' }).click();
    await expect.poll(async () => (await readings(page)).band, { timeout: 20_000 }).toBe('VHF');
    await tuneTo('7300', 'kHz');
    const landed = await readings(page);
    expect(landed.band).toBe('41M');
    expect(landed.mode).toBe('AM');
  } finally {
    const [value, unit] = start.freq.split(/\s+/);
    await tuneTo(value, unit);
  }
});
