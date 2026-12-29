import { expect, test } from '../../support/test.mjs';

// /on-air: the EiBi schedule for this minute, without a radio. A schedule and
// a clock of our own, so the list is known.

const row = (khz, time, days, itu, station, lang, target) =>
  `${String(khz).padEnd(14)}${time.padEnd(9)}${days.padEnd(7)}${itu.padEnd(4)}${station.padEnd(25)}${lang.padEnd(4)}${target}`;
const MANY = Array.from({ length: 70 }, (_, i) => row(5800 + i * 5, '0000-2400', '', 'CHN', `Filler ${i}`, 'M', 'FE'));
const SCHEDULE = [
  'BROADCASTING SCHEDULE', 'Valid October 25, 2026 - March 28, 2027', '',
  ...MANY,
  row(9420, '1300-1600', '', 'GRC', 'Voice of Greece', 'GR', 'Eu'),
  row(9650, '1400-1433', '', 'KRE', 'Voice of Korea', 'E,F', 'NAm'),
  row(9700, '1445-1500', '', 'ROU', 'Radio Romania', 'RO', 'WEu'),
].join('\r\n');

const list = page => page.locator('main ul[aria-label]').last();
const rows = page => list(page).getByRole('listitem');

async function open(page, api, path = '/en/on-air/31m') {
  await api.eibi({ body: SCHEDULE });
  await page.clock.install({ time: new Date('2026-12-22T14:32:00Z') });
  await page.goto(path);
  await expect(rows(page).first()).toBeVisible();
}

test('a band: what is on, in words, with the end in both clocks; the clock moves the list', async ({ page, api, axe }) => {
  await open(page, api);
  await expect(page.getByRole('heading', { level: 1, name: '31 m band: on air now' })).toBeVisible();
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).first()).toContainText('Voice of Greece');
  await expect(rows(page).first()).toContainText('Greek · Europe');
  await expect(rows(page).first()).toContainText('until 16:00 UTC');
  await expect(rows(page).last()).toContainText('English, French · North America');
  expect(await axe.scan({ include: 'main' })).toEqual([]);
  await page.clock.runFor(75_000);
  await expect(rows(page)).toHaveCount(1);
});

test('while focus is in the list it holds still', async ({ page, api }) => {
  await open(page, api);
  await rows(page).last().getByRole('link').focus();
  await page.clock.runFor(90_000);
  await expect(rows(page)).toHaveCount(2);
  await page.evaluate(() => document.activeElement.blur());
  await page.clock.runFor(16_000);
  await expect(rows(page)).toHaveCount(1);
});

test('filters: language, search, starting soon; nothing left offers a way back', async ({ page, api }) => {
  await open(page, api);
  await page.getByRole('main').getByRole('combobox', { name: 'Language' }).selectOption({ label: 'French' });
  await expect(rows(page)).toHaveCount(1);
  await page.getByLabel('Search stations, languages, areas').fill('nothing like it');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(rows(page)).toHaveCount(2);
  await page.getByRole('switch', { name: /starting within the hour/ }).click();
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).last()).toContainText('starts in 13 min');
});

test('all bands: sixty at a time', async ({ page, api }) => {
  await open(page, api, '/en/on-air');
  await expect(rows(page)).toHaveCount(60);
  await page.getByRole('button', { name: 'Show 12 more' }).click();
  await expect(rows(page)).toHaveCount(72);
});

test('no radio: Tune opens the controller; the demo there tunes to the station', async ({ page, api }) => {
  await api.eibi({ body: SCHEDULE.replace('1400-1433', '0000-2400') });
  await page.goto('/en/on-air/31m');
  const tune = page.getByRole('link', { name: 'Tune to Voice of Korea, 9650 kHz (opens the controller)' });
  await expect(tune).toHaveAttribute('href', '/en?f=9650&mode=AM');
  await tune.click();
  // Shown once the page has hydrated: a click before that reaches no handler.
  await expect(page.getByRole('region', { name: 'Shared configuration' })).toContainText('9650 kHz');
  await page.locator('[data-connect-card] [data-track="try-demo"]').click();
  await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('9650 kHz', { timeout: 20_000 });
});

test('with a radio Tune tunes it, in place', async ({ page, api, radio }) => {
  await api.eibi({ body: SCHEDULE.replace('1400-1433', '0000-2400') });
  await page.goto('/en');
  await page.locator('[data-track="connect"]').click();
  await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
  await page.evaluate(() => document.querySelector('a[href="/en/on-air"]').click());
  await page.getByLabel('Search stations, languages, areas').fill('korea');
  await page.getByRole('button', { name: 'Tune to Voice of Korea, 9650 kHz' }).click();
  await expect.poll(async () => (await radio.snapshot()).frequencyHz, { timeout: 20_000 }).toBe(9_650_000);
  await expect(page).toHaveURL(/\/en\/on-air$/);
});

test('a schedule that cannot load says so and tries again', async ({ page, api, consoleGuard }) => {
  consoleGuard.allow(/status of 503/);
  await api.eibi({ status: 503 });
  await page.goto('/en/on-air');
  await expect(page.getByRole('main').getByRole('alert')).toContainText('could not load');
  await api.eibi({ body: SCHEDULE });
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(rows(page).first()).toBeVisible();
});

test('the text and the band links are in the HTML; an unknown band is a 404', async ({ request }) => {
  const html = await (await request.get('/pl/on-air/49m')).text();
  expect(html).toContain('Wieczorne pasmo fal krótkich');
  expect(html).toContain('href="/pl/on-air/31m"');
  expect(html).toMatch(/<title>Pasmo 49 m teraz: stacje na falach krótkich \(5900–6200 kHz\)<\/title>/);
  expect((await request.get('/en/on-air/50m')).status()).toBe(404);
});

for (const locale of ['en', 'pl', 'de', 'it']) {
  test(`fits 320 px (${locale})`, async ({ page, api }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await open(page, api, `/${locale}/on-air/31m`);
    const cut = await page.locator('main').evaluate(el => [...el.querySelectorAll('*')].filter(n => {
      const r = n.getBoundingClientRect();
      return r.width > 1 && (r.left < -0.5 || r.right > 320.5);
    }).map(n => n.outerHTML.slice(0, 120)));
    expect(cut).toEqual([]);
  });
}
