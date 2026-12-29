// Plain-Node assertions for the third-party integrations added with the
// sponsors page: MET Norway weather (src/functions/metNorway.js), Buy Me a
// Coffee webhooks and the anonymous support summary
// (src/functions/supportPayments.js), plus the privacy-relevant pins around
// them, PL/EN parity of the legal documents, and the remote bridge's numbers
// and claims in the privacy policy and the public copy.
// Run: node scripts/test-integrations.mjs
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';

import {
  MAX_TTL_S,
  MIN_TTL_S,
  apparentTemperature,
  normalizeForecast,
  parseCoords,
  roundCoord,
  ttlFromExpires,
} from '../src/functions/metNorway.js';
import {
  SUPPORT_WINDOW_MS,
  parseDonationEvent,
  summarizeSupport,
  verifyBmcSignature,
} from '../src/functions/supportPayments.js';

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

// ── MET Norway ─────────────────────────────────────────────────────────

// Shape of a real Locationforecast 2.0 `compact` response (trimmed to one step).
const FORECAST = {
  geometry: { type: 'Point', coordinates: [19.02, 50.26, 282] },
  properties: {
    meta: { updated_at: '2026-09-17T13:17:25Z' },
    timeseries: [
      {
        time: '2026-09-17T15:00:00Z',
        data: {
          instant: {
            details: {
              air_pressure_at_sea_level: 1015.4,
              air_temperature: 17.5,
              cloud_area_fraction: 24.2,
              relative_humidity: 63.2,
              wind_from_direction: 261.2,
              wind_speed: 2.5,
            },
          },
        },
      },
    ],
  },
};

await check('parseCoords rounds to two decimals and rejects bad input', () => {
  assert.deepEqual(parseCoords('50.26789', '19.02345'), { lat: 50.27, lon: 19.02 });
  // One spelling of zero, so "-0" and "0" share a cache key.
  assert.equal(Object.is(parseCoords('-0.001', '0').lat, -0), false);
  for (const [lat, lon] of [[null, '1'], ['1', ''], ['abc', '1'], ['91', '0'], ['0', '-181'], ['NaN', '0']]) {
    assert.equal(parseCoords(lat, lon), null, `${lat},${lon} should be rejected`);
  }
});

await check('rounded coordinates never exceed the four decimals MET allows', () => {
  for (const value of [0.123456, -33.987654, 179.999999, 0.00001]) {
    const text = String(roundCoord(value));
    assert.doesNotMatch(text, /e/i, `${value} printed in exponent form`);
    assert.ok((text.split('.')[1] ?? '').length <= 2, `${value} -> ${text}`);
  }
});

await check('normalizeForecast maps the first step to the widget fields and units', () => {
  const out = normalizeForecast(FORECAST);
  assert.deepEqual(Object.keys(out).sort(), ['cloudCover', 'feelsLike', 'humidity', 'pressure', 'temperature', 'time', 'windSpeed']);
  assert.equal(out.temperature, 17.5);
  assert.equal(out.humidity, 63.2);
  assert.equal(out.pressure, 1015.4);
  assert.equal(out.cloudCover, 24.2);
  assert.equal(out.windSpeed, 9, '2.5 m/s is 9 km/h');
  assert.equal(out.feelsLike, apparentTemperature(17.5, 63.2, 2.5));
  assert.equal(normalizeForecast({ properties: { timeseries: [] } }), null);
  assert.equal(normalizeForecast(null), null);
});

await check('apparentTemperature follows the BoM formula', () => {
  // Hand-computed: e = 0.6 * 6.105 * exp(17.27*30/267.7) = 25.37 hPa;
  // AT = 30 + 0.33*25.37 - 0.70*2 - 4 = 32.97.
  assert.equal(apparentTemperature(30, 60, 2), 33);
  assert.ok(apparentTemperature(5, 80, 10) < apparentTemperature(5, 80, 1), 'wind must lower it');
  assert.equal(apparentTemperature(null, 50, 1), null);
});

await check('ttlFromExpires honours Expires within the clamp', () => {
  const now = Date.parse('2026-09-17T15:31:31Z');
  assert.equal(ttlFromExpires('Thu, 17 Sep 2026 16:01:31 GMT', now), 1800);
  assert.equal(ttlFromExpires('Thu, 17 Sep 2026 15:00:00 GMT', now), MIN_TTL_S);
  assert.equal(ttlFromExpires('Fri, 18 Sep 2026 15:00:00 GMT', now), MAX_TTL_S);
  assert.equal(ttlFromExpires(null, now), 1800);
});

await check('weather goes through our proxy, identified and with rounded coordinates', () => {
  const hook = read('src/hooks/useWeather.js');
  assert.doesNotMatch(hook, /open-meteo\.com|api\.met\.no/, 'the browser must not call a weather provider directly');
  assert.match(hook, /\/api\/weather\?/);
  assert.match(hook, /roundCoord\(location\.latitude\)/);
  const route = read('src/app/api/weather/route.js');
  assert.match(route, /'User-Agent': USER_AGENT/);
  assert.match(route, /If-Modified-Since/);
});

// ── Buy Me a Coffee webhooks ───────────────────────────────────────────

// BMC's own example payload (bmc-webhooks-openapi.json, DonationEvent).
const EVENT = {
  event_id: 1234,
  type: 'donation.created',
  live_mode: true,
  created: 1719825600,
  attempt: 1,
  data: {
    id: 98765,
    object: 'payment',
    transaction_id: 'pi_3QxxxxxYyyyyy',
    status: 'succeeded',
    refunded: 'false',
    amount: 15,
    coffee_count: 3,
    coffee_price: 5,
    currency: 'USD',
    total_amount_charged: 15,
    application_fee: 0.75,
    supporter_name: 'Alex',
    supporter_name_type: 'default',
    supporter_id: 42,
    supporter_email: 'alex@example.com',
    support_note: 'Keep up the great work!',
    note_hidden: 'false',
    support_type: 'Supporter',
    message: 'Alex bought 3 coffees',
    created_at: 1719825600,
    refunded_at: null,
  },
};

await check('verifyBmcSignature accepts BMC\'s hex HMAC and nothing else', async () => {
  const body = JSON.stringify(EVENT);
  const secret = 'whsec_test';
  const good = createHmac('sha256', secret).update(body).digest('hex');
  assert.equal(await verifyBmcSignature(body, secret, good), true);
  assert.equal(await verifyBmcSignature(body, secret, good.toUpperCase()), true);
  assert.equal(await verifyBmcSignature(`${body} `, secret, good), false, 'tampered body');
  assert.equal(await verifyBmcSignature(body, 'other', good), false, 'wrong secret');
  assert.equal(await verifyBmcSignature(body, secret, null), false, 'missing header');
  assert.equal(await verifyBmcSignature(body, '', good), false, 'unset secret');
});

await check('parseDonationEvent keeps only id, amount, currency and time', () => {
  const parsed = parseDonationEvent(EVENT);
  assert.equal(parsed.action, 'insert');
  assert.deepEqual(parsed.payment, { id: 98765, amountCents: 1500, currency: 'USD', createdAt: 1719825600000 });
  assert.equal(JSON.stringify(parsed).includes('Alex'), false, 'supporter data leaked into the parsed event');

  assert.equal(parseDonationEvent({ ...EVENT, type: 'donation.refunded' }).action, 'refund');
  assert.equal(parseDonationEvent({ ...EVENT, live_mode: false }).action, 'ignore');
  assert.equal(parseDonationEvent({ ...EVENT, type: 'membership.started' }).action, 'ignore');
  assert.equal(parseDonationEvent({ ...EVENT, data: { ...EVENT.data, amount: 4.5 } }).payment.amountCents, 450);
  for (const data of [{ id: 0 }, { amount: -1 }, { currency: 'dollars' }, { created_at: null }]) {
    const event = { ...EVENT, created: null, data: { ...EVENT.data, ...data } };
    assert.equal(parseDonationEvent(event).action, 'invalid', JSON.stringify(data));
  }
});

await check('summarizeSupport publishes day and amount only', () => {
  const rows = [
    { amount_cents: 500, currency: 'USD', created_at: Date.parse('2026-09-16T23:59:00Z') },
    { amount_cents: 300, currency: 'USD', created_at: Date.parse('2026-09-10T08:00:00Z') },
    { amount_cents: 400, currency: 'EUR', created_at: Date.parse('2026-09-01T12:00:00Z') },
  ];
  const out = summarizeSupport(rows);
  assert.equal(out.windowDays, 30);
  assert.equal(out.count, 3);
  assert.deepEqual(out.totals, [{ currency: 'USD', amountCents: 800 }, { currency: 'EUR', amountCents: 400 }]);
  assert.deepEqual(out.payments[0], { date: '2026-09-16', amountCents: 500, currency: 'USD' });
  assert.equal(SUPPORT_WINDOW_MS, 30 * 24 * 60 * 60 * 1000);
});

await check('no supporter field is ever stored or served', () => {
  for (const rel of ['src/app/api/bmc-webhook/route.js', 'src/app/api/sponsors/route.js', 'src/functions/supportPayments.js']) {
    assert.doesNotMatch(read(rel), /supporter_(name|email|id)|support_note|payer_/, `${rel} touches supporter data`);
  }
  const ddl = read('migrations/0002_support_payments.sql').replace(/--.*$/gm, '');
  const columns = [...ddl.matchAll(/^\s+(\w+)\s+(INTEGER|TEXT)/gm)].map((m) => m[1]);
  assert.deepEqual(columns, ['payment_id', 'amount_cents', 'currency', 'created_at', 'refunded']);
  assert.match(read('src/app/api/sponsors/route.js'), /WHERE refunded = 0 AND created_at >= \?1/);
});

// ── Sponsors link probe ────────────────────────────────────────────────

await check('the sponsors probe is uncached and invisible to the service worker', () => {
  assert.ok(fs.existsSync(new URL('../public/sponsors-access.txt', import.meta.url)));
  assert.match(read('public/_headers'), /\/sponsors-access\.txt\s*\n\s+Cache-Control: no-store/);
  assert.match(read('src/hooks/useSponsorsAccess.js'), /method: 'HEAD'/);
  // A cached answer from the service worker would defeat the WAF check; it
  // only ever handles GET.
  assert.match(read('scripts/generate-sw.mjs'), /if \(request\.method !== 'GET'\) return;/);
});

// ── Legal documents ────────────────────────────────────────────────────

await check('Polish (binding) and English legal documents have the same structure', async () => {
  const shape = (blocks) =>
    blocks.map((b) => `${b.type}${b.id ? '#' : ''}${b.items ? `[${b.items.length}]` : ''}`).join(',');
  for (const name of ['privacyPolicy', 'termsOfService', 'support']) {
    const pl = Object.values(await import(`../src/content/pl/${name}.js`))[0];
    const en = Object.values(await import(`../src/content/en/${name}.js`))[0];
    assert.equal(shape(en), shape(pl), `${name}: EN no longer mirrors PL section for section`);
  }
});

// ── Remote bridge ──────────────────────────────────────────────────────

await check('the privacy policy states the retention the remote bridge code implements', async () => {
  // Section 3.10 quotes three numbers from the code. When one changes, the
  // binding Polish text and its translation are out of date: update both.
  const { ROOM_TOMBSTONE_MS } = await import('../src/bridge/server/roomCore.js');
  const { HOST_GRACE_MS, TURN_TTL_GUEST, TURN_TTL_HOST } = await import('../src/bridge/protocol.js');
  assert.equal(ROOM_TOMBSTONE_MS, 30 * 24 * 60 * 60 * 1000, 'an ended room is no longer kept 30 days');
  assert.equal(HOST_GRACE_MS, 2 * 60 * 1000, 'the host grace period is no longer 2 minutes');
  assert.equal(Math.max(TURN_TTL_HOST, TURN_TTL_GUEST), 2 * 60 * 60, 'relay credentials no longer last at most 2 hours');
  // Durable Objects keeps a 30-day change history (point-in-time recovery),
  // so "deleted when the session ends" would overstate: one sentence says both.
  const history = {
    pl: /pozostawać w automatycznej historii zmian[^.]*Durable Objects/,
    en: /remain for up to 30 more days in the automatic change history[^.]*Durable Objects/,
  };
  const historyDays = { pl: /jeszcze przez 30 dni pozostawać w automatycznej historii/, en: /up to 30 more days in the automatic change history/ };
  const words = { pl: [/30 dni/, /2 minuty/, /po 2 godzinach/], en: [/30 days/, /2 minutes/, /at most 2 hours/] };
  // The Workers Logs period is Cloudflare's (Workers Free: 3 days), not the
  // code's: section 3.10 repeats the number section 3.1 gives, and a plan
  // change must update both.
  const logDays = { pl: /\(Cloudflare Workers Logs\) są przechowywane do (\d+) dni/, en: /\(Cloudflare Workers Logs\) are kept for up to (\d+) days/ };
  const section = (policy, number) => {
    const start = policy.findIndex((b) => b.type === 'h3' && b.text.startsWith(`${number}. `));
    if (start < 0) return null;
    const end = policy.findIndex((b, i) => i > start && (b.type === 'h2' || b.type === 'h3'));
    return policy.slice(start, end).map((b) => b.text ?? b.items.join(' ')).join(' ');
  };
  for (const locale of ['pl', 'en']) {
    const policy = Object.values(await import(`../src/content/${locale}/privacyPolicy.js`))[0];
    const text = section(policy, '3.10');
    assert.ok(text, `${locale}: no section 3.10 (sharing the radio)`);
    assert.match(text, history[locale], `${locale}: section 3.10 lost the Durable Objects change-history sentence`);
    assert.match(text, historyDays[locale], `${locale}: section 3.10 no longer gives the change history's 30 days`);
    for (const re of words[locale]) assert.match(text, re, `${locale}: section 3.10 no longer says ${re}`);
    const logs = section(policy, '3.1')?.match(logDays[locale])?.[1];
    assert.ok(logs, `${locale}: section 3.1 no longer states the Workers Logs period`);
    assert.equal(text.match(logDays[locale])?.[1], logs, `${locale}: sections 3.10 and 3.1 give different Workers Logs periods`);
  }
});

await check('public copy admits that a radio can be shared', async () => {
  // The remote bridge sends a shared radio's sound to other browsers, and its
  // guest page asks for a password. The agent-facing files, the About page and
  // the terms say so; their old absolute claims must not come back, and the
  // numbers they quote come from the code.
  const { HOST_GRACE_MS, MAX_GUESTS, PASSWORD_MIN_LENGTH, SHARE_VOLUME } = await import('../src/bridge/protocol.js');
  const full = read('public/llms-full.txt');
  assert.doesNotMatch(full, /Serial, Bluetooth and audio data never leave the device/);
  assert.doesNotMatch(full, /there is no cloud relay/);
  assert.match(full, /Radio sharing/);
  assert.match(full, new RegExp(`up to ${MAX_GUESTS} invited listeners`), 'llms-full.txt: the listener cap is no longer the code\'s');
  assert.match(full, new RegExp(`at least ${PASSWORD_MIN_LENGTH} characters`), 'llms-full.txt: the password minimum is no longer the code\'s');
  // SHARE_VOLUME is a step on the radio's 0–63 volume scale.
  assert.match(full, new RegExp(`fixed at ${Math.round((SHARE_VOLUME / 63) * 100)}%`), 'llms-full.txt: the sharing volume is no longer the code\'s');
  assert.doesNotMatch(read('public/llms.txt'), /radio control never goes through a server\./);
  assert.match(read('public/llms.txt'), /sharing the radio with invited listeners/, 'llms.txt: the radio-sharing line is gone');
  const sharing = { en: /share your radio/, pl: /udostępnisz radio/, de: /teilst dein Radio/, it: /condivida la radio/ };
  for (const [locale, re] of Object.entries(sharing)) {
    assert.match(JSON.parse(read(`src/i18n/messages/${locale}/AboutPage.json`)).privacy, re, `${locale}: the About page privacy note does not mention sharing`);
  }
  // The terms' sharing risk quotes the host grace period: the link dies after 2 minutes without the server.
  assert.equal(HOST_GRACE_MS, 2 * 60 * 1000, 'the host grace period the terms quote is no longer 2 minutes');
  const terms = {
    pl: { old: /nigdy nie prosi o hasła ani dane kart/, grace: /przez 2 minuty bez połączenia z Serwisem/ },
    en: { old: /never asks for passwords or card details/, grace: /without a connection to the Site for 2 minutes/ },
  };
  for (const [locale, { old, grace }] of Object.entries(terms)) {
    const text = JSON.stringify(Object.values(await import(`../src/content/${locale}/termsOfService.js`))[0]);
    assert.doesNotMatch(text, old, `${locale}: the terms still say the Site never asks for a password`);
    assert.match(text, grace, `${locale}: the terms' sharing risk no longer names the 2-minute grace period`);
  }
});

await check('privacy policy lists the RTL-SDR stores', async () => {
  // The three stores the SDR workspace uses (bookmarks live inside the
  // settings store), named by what they hold, not by key.
  const terms = {
    en: ['Receiver family (local storage)', 'RTL-SDR receivers used before (local storage)', 'RTL-SDR settings (local storage)'],
    pl: ['Rodzina odbiornika (pamięć lokalna)', 'Odbiorniki RTL-SDR używane wcześniej (pamięć lokalna)', 'Ustawienia RTL-SDR (pamięć lokalna)'],
  };
  for (const [locale, wanted] of Object.entries(terms)) {
    const text = JSON.stringify(Object.values(await import(`../src/content/${locale}/privacyPolicy.js`))[0]);
    for (const term of wanted) assert.ok(text.includes(term), `${locale}: the privacy policy does not list "${term}"`);
  }
});

// The description of the privacy policy entry for the RTL-SDR settings
// store (its `term`), in one language. Other entries may
// use the same words for keys of their own (the ATS app settings also keep
// "recently tuned frequencies"), so a phrase is looked for in this one only.
async function sdrSettingsEntries(locale) {
  const TERM = { en: 'RTL-SDR settings (local storage)', pl: 'Ustawienia RTL-SDR (pamięć lokalna)' }[locale];
  const doc = Object.values(await import(`../src/content/${locale}/privacyPolicy.js`))[0];
  const entries = [];
  const walk = (node) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === 'object') {
      if (typeof node.desc === 'string' && node.term === TERM) entries.push(node.desc);
      Object.values(node).forEach(walk);
    }
  };
  walk(doc);
  assert.ok(entries.length > 0, `${locale}: no entry for ${TERM}`);
  return entries;
}

await check('privacy policy names the scanner in the RTL-SDR settings entry', async () => {
  // The stick's profile inside the settings key also holds the
  // scanner's settings and the frequencies the user locked out of scans. The
  // sentence sits in that key's entry, in both languages.
  const wanted = {
    en: 'scanner settings and the frequencies the user locked out of scans',
    pl: 'ustawienia skanera i częstotliwości wykluczone przez użytkownika ze skanowania',
  };
  for (const [locale, phrase] of Object.entries(wanted)) {
    const entries = await sdrSettingsEntries(locale);
    assert.ok(entries.some((desc) => desc.includes(phrase)), `${locale}: the RTL-SDR settings entry does not name the scanner`);
  }
  // The policy promises the date of its last change: the sentence went in
  // on 2026-10-15.
  const { LEGAL_UPDATED } = await import('../src/const/site.js');
  assert.ok(LEGAL_UPDATED >= '2026-10-15', `LEGAL_UPDATED ${LEGAL_UPDATED} predates the scanner sentence`);
});

await check('privacy policy names the recent frequencies in the RTL-SDR settings entry', async () => {
  // The settings key also keeps the last six
  // frequencies the user typed to tune (SdrService.recentTunes, global like
  // the bookmarks), named right after the bookmarks, in both languages.
  const wanted = {
    en: 'bookmarks, recently tuned frequencies,',
    pl: 'zakładki, ostatnio strojone częstotliwości,',
  };
  for (const [locale, phrase] of Object.entries(wanted)) {
    const entries = await sdrSettingsEntries(locale);
    assert.ok(entries.some((desc) => desc.includes(phrase)), `${locale}: the RTL-SDR settings entry does not name the recent frequencies`);
  }
  // The policy promises the date of its last change: the clause went in on
  // 2026-10-15.
  const { LEGAL_UPDATED } = await import('../src/const/site.js');
  assert.ok(LEGAL_UPDATED >= '2026-10-15', `LEGAL_UPDATED ${LEGAL_UPDATED} predates the recent-frequencies clause`);
});

await check('privacy policy names the saved presets in the RTL-SDR settings entry', async () => {
  // The settings key also keeps the presets the user saved
  // (SdrService.presets, global like the bookmarks: a name and the settings,
  // never a frequency), named right after the recent frequencies.
  const wanted = {
    en: 'recently tuned frequencies, saved presets of receiver settings (names and settings only),',
    pl: 'ostatnio strojone częstotliwości, zapisane zestawy ustawień odbiornika (wyłącznie nazwy i ustawienia),',
  };
  for (const [locale, phrase] of Object.entries(wanted)) {
    const entries = await sdrSettingsEntries(locale);
    assert.ok(entries.some((desc) => desc.includes(phrase)), `${locale}: the RTL-SDR settings entry does not name the saved presets`);
  }
  // The policy promises the date of its last change: the clause went in on
  // 2026-10-16.
  const { LEGAL_UPDATED } = await import('../src/const/site.js');
  assert.ok(LEGAL_UPDATED >= '2026-10-16', `LEGAL_UPDATED ${LEGAL_UPDATED} predates the presets clause`);
});

await check('privacy policy says Aviation keeps the location in the browser', async () => {
  // The Stations tab's Aviation source finds the nearest airports from
  // a typed, detected or saved location. The position stays in module memory
  // for the session; the only request names a 20° × 30° data tile.
  const wanted = {
    en: 'In RTL-SDR mode, the Aviation section uses the location only in the browser to find the nearest airports; it is neither saved nor sent.',
    pl: 'W trybie RTL-SDR sekcja Lotnictwo używa lokalizacji wyłącznie w przeglądarce, aby znaleźć najbliższe lotniska; nie jest ona zapisywana ani wysyłana.',
  };
  // …and what the tile requests can reveal: every 20° × 30° area within the
  // 250 km load radius, so the location to within a few hundred kilometres.
  const tile = {
    en: 'For this, the app downloads the airport lists of the 20° × 30° areas within about 250 km of that location, so these requests can indicate the location to within a few hundred kilometres.',
    pl: 'W tym celu aplikacja pobiera listy lotnisk z obszarów 20° × 30° położonych w promieniu około 250 km od tej lokalizacji, więc te żądania mogą wskazywać lokalizację z dokładnością do kilkuset kilometrów.',
  };
  for (const [locale, sentence] of Object.entries(wanted)) {
    const doc = Object.values(await import(`../src/content/${locale}/privacyPolicy.js`))[0];
    const i = doc.findIndex((b) => b.type === 'h3' && /^3\.8\. /.test(b.text));
    assert.ok(i >= 0, `${locale}: no section 3.8`);
    const section = doc.slice(i + 1, doc.findIndex((b, k) => k > i && b.type === 'h3'));
    const text = section.map((b) => b.text ?? '').join(' ');
    assert.ok(text.includes(sentence), `${locale}: section 3.8 lacks the Aviation sentence`);
    assert.ok(text.includes(tile[locale]), `${locale}: section 3.8 does not say what the tile requests can reveal`);
  }
  const { LEGAL_UPDATED } = await import('../src/const/site.js');
  assert.ok(LEGAL_UPDATED >= '2026-10-24', `LEGAL_UPDATED ${LEGAL_UPDATED} predates the Aviation sentence`);
});

await check('privacy policy says the VOR decoder fetches navaid tiles near the stored locator', async () => {
  // `vor` reads the stored receiver locator and fetches the same
  // 20° × 30° aviation tiles as Aviation, within 300 km; without a locator it
  // fetches nothing. The locator itself is still never sent.
  const wanted = {
    en: 'The VOR decoder uses the same locator, only in the browser, to find the navigation aids near it. For this, the app downloads from this Site the navigation-aid lists of the 20° × 30° areas within about 300 km of the locator, so these requests can indicate the location to within a few hundred kilometres; without a locator it downloads nothing.',
    pl: 'Dekoder VOR używa tego samego lokatora, wyłącznie w przeglądarce, aby znaleźć pobliskie radiopomoce nawigacyjne. W tym celu aplikacja pobiera z tego Serwisu listy radiopomocy z obszarów 20° × 30° położonych w promieniu około 300 km od lokatora, więc te żądania mogą wskazywać lokalizację z dokładnością do kilkuset kilometrów; bez lokatora niczego nie pobiera.',
  };
  for (const [locale, sentence] of Object.entries(wanted)) {
    const doc = Object.values(await import(`../src/content/${locale}/privacyPolicy.js`))[0];
    const i = doc.findIndex((b) => b.type === 'h3' && /^3\.8\. /.test(b.text));
    assert.ok(i >= 0, `${locale}: no section 3.8`);
    const section = doc.slice(i + 1, doc.findIndex((b, k) => k > i && b.type === 'h3'));
    const text = section.map((b) => b.text ?? '').join(' ');
    assert.ok(text.includes(sentence), `${locale}: section 3.8 lacks the VOR tile sentence`);
    assert.ok(text.includes('is never sent') || text.includes('nigdy nie jest wysyłany'), `${locale}: the locator must still be called never sent`);
  }
  const { LEGAL_UPDATED } = await import('../src/const/site.js');
  assert.ok(LEGAL_UPDATED >= '2026-10-30', `LEGAL_UPDATED ${LEGAL_UPDATED} predates the VOR tile sentence`);
});

await check('privacy policy says a local IQ file stays in the browser', async () => {
  // An IQ recording opened as the source is read through the File API
  // only; nothing is uploaded, stored or remembered (no handle, no recent list).
  const wanted = {
    en: 'In RTL-SDR mode, the user can open an IQ recording from their device; it is read only in the browser and is neither uploaded nor stored by the app.',
    pl: 'W trybie RTL-SDR użytkownik może otworzyć nagranie IQ ze swojego urządzenia; jest ono odczytywane wyłącznie w przeglądarce i nie jest wysyłane ani zapisywane przez aplikację.',
  };
  for (const [locale, sentence] of Object.entries(wanted)) {
    const doc = Object.values(await import(`../src/content/${locale}/privacyPolicy.js`))[0];
    const i = doc.findIndex((b) => b.type === 'h3' && /^3\.9\. /.test(b.text));
    assert.ok(i >= 0, `${locale}: no section 3.9`);
    const section = doc.slice(i + 1, doc.findIndex((b, k) => k > i && b.type === 'h3'));
    const text = section.map((b) => b.text ?? '').join(' ');
    assert.ok(text.includes(sentence), `${locale}: section 3.9 lacks the IQ file sentence`);
  }
  const { LEGAL_UPDATED } = await import('../src/const/site.js');
  assert.ok(LEGAL_UPDATED >= '2026-10-24', `LEGAL_UPDATED ${LEGAL_UPDATED} predates the IQ file sentence`);
});

await check('privacy policy names the decoders\' receiver locator', async () => {
  // ats-mini-sdr-settings keeps `decoders: { noticeAck,
  // receiverGrid }`. The locator is set only by the user (typed, or the
  // browser's position rounded to six characters), stays in the browser and
  // only draws the map (and predicts satellite passes); section
  // 3.8 says so, the settings entry names it.
  const entry = {
    en: 'the frequencies the user locked out of scans, as well as the receiver locator for the decoders\' map and whether the user acknowledged the decoders\' notice.',
    pl: 'częstotliwości wykluczone przez użytkownika ze skanowania, a także lokator odbiornika dla mapy dekoderów oraz informacja, czy użytkownik potwierdził komunikat dekoderów.',
  };
  const location = {
    en: 'In RTL-SDR mode, the decoders\' map uses a receiver locator set by the user: typed in, or detected by the browser and rounded to a six-character Maidenhead locator (a rectangle a few kilometres across). Only the locator is saved, in the browser\'s local storage; it is used only in the browser, to draw the map and to predict satellite passes, and is never sent.',
    pl: 'W trybie RTL-SDR mapa dekoderów korzysta z lokatora odbiornika ustawionego przez użytkownika: wpisanego ręcznie albo wykrytego przez przeglądarkę i zaokrąglonego do sześcioznakowego lokatora Maidenhead (prostokąt o bokach rzędu kilku kilometrów). Zapisywany jest wyłącznie lokator, w pamięci lokalnej przeglądarki; służy on tylko w przeglądarce, do rysowania mapy i przewidywania przelotów satelitów, i nigdy nie jest wysyłany.',
  };
  for (const locale of ['en', 'pl']) {
    const entries = await sdrSettingsEntries(locale);
    assert.ok(entries.some((desc) => desc.includes(entry[locale])), `${locale}: the RTL-SDR settings entry does not name the receiver locator`);
    const doc = Object.values(await import(`../src/content/${locale}/privacyPolicy.js`))[0];
    const i = doc.findIndex((b) => b.type === 'h3' && /^3\.8\. /.test(b.text));
    const section = doc.slice(i + 1, doc.findIndex((b, k) => k > i && b.type === 'h3'));
    assert.ok(section.map((b) => b.text ?? '').join(' ').includes(location[locale]), `${locale}: section 3.8 lacks the receiver locator sentence`);
  }
  const { LEGAL_UPDATED } = await import('../src/const/site.js');
  assert.ok(LEGAL_UPDATED >= '2026-10-24', `LEGAL_UPDATED ${LEGAL_UPDATED} predates the receiver locator sentence`);
});

await check('privacy policy no longer claims decoder output is live only, nor the ISM "mine" list (2026-11-03)', async () => {
  // Every RTL-SDR decoder's output may be viewed, recorded,
  // exported and shared by the user; the ISM "Your sensors" marking is gone
  // (no `ismMine` stored). The old clause about marked sensors, and any
  // "never saved or exported" decoder claim, must not come back.
  const gone = {
    en: [/ISM sensors/, /marked as their own/, /never saved or exported/, /only shown and are never/],
    pl: [/czujników ISM/, /oznaczonych przez użytkownika jako własne/, /nigdy nie są zapisywane ani eksportowane/, /tylko wyświetlane i nigdy/],
  };
  for (const [locale, patterns] of Object.entries(gone)) {
    const text = JSON.stringify(Object.values(await import(`../src/content/${locale}/privacyPolicy.js`))[0]);
    for (const re of patterns) assert.doesNotMatch(text, re, `${locale}: the privacy policy still says ${re}`);
  }
  // The neutral one-time notice is still acknowledged in the settings key.
  const notice = { en: 'whether the user acknowledged the decoders\' notice', pl: 'informacja, czy użytkownik potwierdził komunikat dekoderów' };
  for (const [locale, phrase] of Object.entries(notice)) {
    const entries = await sdrSettingsEntries(locale);
    assert.ok(entries.some((desc) => desc.includes(phrase)), `${locale}: the RTL-SDR settings entry no longer names the notice acknowledgement`);
  }
});

await check('privacy policy section 3.14 says received signals and decoded content stay on the device (2026-11-03)', async () => {
  // Decoder exports are Blobs downloaded in the browser (src/sdr/decoders/
  // exports.js), recordings go to a folder the user picks, decoder logbook
  // entries carry skipReason 'decoder' and are never published (heardPublish
  // publishBlockReason), and the radio sharing of section 3.10 carries ATS
  // Mini sound and readings only. The user is responsible for what they
  // record or share.
  const wanted = {
    pl: [
      'Administrator nie otrzymuje tych sygnałów ani ich treści, nie przechowuje ich i nie ma do nich wglądu.',
      'wpisy dodane z dekodera do dziennika nasłuchu nie są publikowane w kanale „Ostatnio słyszane” (punkt 3.4)',
      'na zasadach opisanych w punkcie 3.10',
      'Wyłącznie użytkownik decyduje i odpowiada za to, czy odbieranie, nagrywanie, eksportowanie lub udostępnianie danego sygnału lub jego treści jest zgodne z prawem w miejscu, w którym się znajduje.',
      'staje się podmiotem odpowiedzialnym za te dane',
    ],
    en: [
      'The Controller does not receive these signals or their content, does not store them and has no access to them.',
      'logbook entries added from a decoder are not published in the “Recently heard” feed (section 3.4)',
      'as described in section 3.10',
      'The user alone decides, and is responsible for, whether receiving, recording, exporting or sharing a given signal or its content is lawful where they are.',
      'they become responsible for that data',
    ],
  };
  for (const [locale, sentences] of Object.entries(wanted)) {
    const doc = Object.values(await import(`../src/content/${locale}/privacyPolicy.js`))[0];
    const i = doc.findIndex((b) => b.type === 'h3' && /^3\.14\. /.test(b.text));
    assert.ok(i >= 0, `${locale}: no section 3.14`);
    const section = doc.slice(i + 1, doc.findIndex((b, k) => k > i && (b.type === 'h2' || b.type === 'h3')));
    const text = section.map((b) => b.text ?? '').join(' ');
    for (const s of sentences) assert.ok(text.includes(s), `${locale}: section 3.14 lacks "${s}"`);
  }
  // the code keeps the promise: a decoder logbook entry is never published
  const { publishBlockReason } = await import('../src/functions/heardPublish.js');
  assert.equal(publishBlockReason({ skipReason: 'decoder', grid: 'JO91', mode: 'FT8', utc: Date.now() }, Date.now()), 'decoder');
  assert.match(read('src/features/sdr/SdrDecoderViews/LogSpotButton.js'), /skipReason: 'decoder'/);
  // …and decoder exports are built in the browser, not uploaded
  assert.doesNotMatch(read('src/sdr/decoders/exports.js'), /\bfetch\(|sendBeacon|XMLHttpRequest/);
  // the radio sharing code reaches nothing of the RTL-SDR engine
  for (const dir of ['src/bridge', 'src/features/bridge']) {
    for (const f of fs.readdirSync(new URL(`../${dir}`, import.meta.url), { recursive: true })) {
      if (!String(f).endsWith('.js') || String(f).includes('.test.')) continue;
      assert.doesNotMatch(read(`${dir}/${f}`), /from '@\/(sdr|features\/sdr)\//, `${dir}/${f} imports RTL-SDR code`);
    }
  }
});

await check('terms of service make the User responsible for lawful use of received signals (2026-11-03)', async () => {
  const wanted = {
    pl: 'Serwis udostępnia narzędzia do odbioru i dekodowania sygnałów radiowych. Wyłącznie Użytkownik odpowiada za to, aby odbieranie, nagrywanie, eksportowanie, udostępnianie lub inne wykorzystanie danego sygnału lub jego treści było zgodne z prawem obowiązującym w miejscu, w którym się znajduje, i w danych okolicznościach. Usługodawca nie kontroluje tego, jak Użytkownicy korzystają z tych narzędzi i z odebranych treści, i nie ponosi za to odpowiedzialności.',
    en: 'The Site provides tools for receiving and decoding radio signals. The User alone is responsible for making sure that receiving, recording, exporting, sharing or otherwise using a given signal or its content is lawful where they are and in the circumstances. The Provider does not control how Users use these tools or the content they receive, and is not responsible for it.',
  };
  for (const [locale, sentence] of Object.entries(wanted)) {
    const doc = Object.values(await import(`../src/content/${locale}/termsOfService.js`))[0];
    const i = doc.findIndex((b) => b.type === 'h2' && /^9\. /.test(b.text));
    assert.ok(i >= 0, `${locale}: no section 9 (liability)`);
    const section = doc.slice(i + 1, doc.findIndex((b, k) => k > i && b.type === 'h2'));
    assert.ok(section.some((b) => b.text === sentence), `${locale}: section 9 lacks the received-signals clause`);
  }
});

await check('legal documents cite no radio-reception law (the app is international; the user judges legality)', async () => {
  // The Provider's own duties (UŚUDE art. 6/8, cookie consent art. 399) stay cited; what is
  // forbidden is telling users which signals they may receive, record or share.
  const statutes = [/\bart\. 38[67]\b/i, /\bArt\. 38[67]\b/, /\bart\. 267\b/i, /Kodeks karny/i, /Criminal Code/i,
    /tajemnic\w* komunikacji/i, /secrecy of communications/i];
  for (const locale of ['pl', 'en']) {
    for (const name of ['privacyPolicy', 'termsOfService', 'support']) {
      const text = JSON.stringify(Object.values(await import(`../src/content/${locale}/${name}.js`))[0]);
      for (const re of statutes) assert.doesNotMatch(text, re, `${locale}/${name}: cites ${re}`);
    }
  }
  const { LEGAL_UPDATED } = await import('../src/const/site.js');
  assert.ok(LEGAL_UPDATED >= '2026-11-03', `LEGAL_UPDATED ${LEGAL_UPDATED} predates the 2026-11-03 decoder and terms changes`);
});

await check('privacy policy names the stored TLE text and CelesTrak', async () => {
  // `decoders.tle = { text, savedAt, fetched? }` is kept in the
  // settings key (public orbital data, plus the catalogue set and time of a
  // fetch); the CelesTrak fetch runs only on a press, from the browser, and
  // carries the catalogue numbers only (no locator, no referrer).
  const entry = {
    en: 'Also the satellite orbital elements (TLE text, public data) the user pasted or fetched for satellite pass predictions, with the time they were saved and, when fetched, the satellites\' catalogue numbers and the time of the fetch.',
    pl: 'Ponadto elementy orbitalne satelitów (tekst TLE, dane publiczne) wklejone lub pobrane przez użytkownika do przewidywania przelotów satelitów, wraz z czasem ich zapisania, a w przypadku pobrania także numery katalogowe satelitów i czas pobrania.',
  };
  const celestrak = {
    en: 'The IP address, when the user presses the button that fetches satellite orbital elements in RTL-SDR mode. Besides the IP address, the request carries the satellites\' catalogue numbers and the technical data every browser request sends (the site\'s domain and the browser\'s User-Agent string); it carries neither the receiver locator nor the address of the page the user came from.',
    pl: 'Adres IP, gdy użytkownik w trybie RTL-SDR naciśnie przycisk pobierający elementy orbitalne satelitów. Oprócz adresu IP żądanie zawiera numery katalogowe satelitów i dane techniczne, które wysyła każde żądanie przeglądarki (domenę strony i identyfikator przeglądarki User-Agent); nie zawiera lokatora odbiornika ani adresu strony, z której użytkownik przychodzi.',
  };
  for (const locale of ['en', 'pl']) {
    const entries = await sdrSettingsEntries(locale);
    assert.ok(entries.some((desc) => desc.includes(entry[locale])), `${locale}: the RTL-SDR settings entry does not name the TLE text`);
    const doc = Object.values(await import(`../src/content/${locale}/privacyPolicy.js`))[0];
    const i = doc.findIndex((b) => b.type === 'h2' && /^4\. /.test(b.text));
    assert.ok(i >= 0, `${locale}: no section 4`);
    const section = doc.slice(i + 1, doc.findIndex((b, k) => k > i && b.type === 'h2'));
    const items = section.filter((b) => b.type === 'dl').flatMap((b) => b.items);
    const row = items.find((it) => it.term === 'CelesTrak (USA)');
    assert.ok(row, `${locale}: section 4 does not list CelesTrak`);
    assert.equal(row.desc, celestrak[locale], `${locale}: the CelesTrak row says something else`);
  }
  // the code keeps the promise: the one URL is celestrak.org, and no locator is in the file
  const fetchFile = fs.readFileSync(new URL('../src/sdr/tleFetch.js', import.meta.url), 'utf8');
  assert.match(fetchFile, /referrerPolicy: 'no-referrer'/);
  assert.match(fetchFile, /credentials: 'omit'/);
  assert.doesNotMatch(fetchFile.replace(/(^|[^:])\/\/.*$/gm, '$1'), /grid|locator|receiver/i);
  const { LEGAL_UPDATED } = await import('../src/const/site.js');
  assert.ok(LEGAL_UPDATED >= '2026-10-30', `LEGAL_UPDATED ${LEGAL_UPDATED} predates the TLE and CelesTrak clauses`);
});

console.log(`\n${passed} assertions passed`);
