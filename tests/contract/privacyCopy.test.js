// @vitest-environment node
// What the site says about itself must stay true now that analytics exists
// after consent: no promise of "no tracking cookies" anywhere, no mention of
// the removed Cloudflare Web Analytics, and a policy that names every store
// the consent work added.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PRIVACY_POLICY as PL } from '@/content/pl/privacyPolicy';
import { PRIVACY_POLICY as EN } from '@/content/en/privacyPolicy';

const root = process.cwd();
const messagesDir = join(root, 'src/i18n/messages');
const locales = readdirSync(messagesDir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);

const files = locales.flatMap(locale =>
  readdirSync(join(messagesDir, locale))
    .filter(name => name.endsWith('.json'))
    .map(name => ({ label: `${locale}/${name}`, path: join(messagesDir, locale, name) }))
);
files.push({ label: 'public/llms-full.txt', path: join(root, 'public/llms-full.txt') });

// A promise of the absence of tracking or analytics cookies, in each language.
const FALSE_PROMISES = [
  /tracking[ -]cookies/i,
  /Cloudflare Web Analytics/i,
  /śledzących ciasteczek/i,
  /cookie di tracciamento/i,
  /Tracking-Cookies/i,
  /no (advertising or )?analytics cookies/i,
  /nie używa plików cookie reklamowych ani analitycznych/i,
  /non usa cookie pubblicitari né analitici/i,
  /keine Werbe- oder Analyse-Cookies/i,
  /cookie-?free/i,
  /cookiefrei/i,
];

const flatten = blocks => JSON.stringify(blocks);

describe('public claims match the analytics that now exists', () => {
  it.each(files)('$label makes no false promise about tracking or analytics', ({ path }) => {
    const text = readFileSync(path, 'utf8');
    for (const pattern of FALSE_PROMISES) expect(text).not.toMatch(pattern);
  });

  it('the sponsor card test no longer pins the old promise', () => {
    const text = readFileSync(join(root, 'src/shell/SponsorCard/SponsorCard.test.js'), 'utf8');
    expect(text).not.toMatch(/no tracking cookies/i);
  });

  // The policy names kinds of data and stores, not cookie,
  // key or field names, which would need updating with every change.
  it.each([['pl', PL], ['en', EN]])('%s privacy policy names the analytics provider and no cookie or storage key names', (_, policy) => {
    const text = flatten(policy);
    expect(text).toContain('Google Ireland Limited');
    expect(text).toMatch(/Google Analytics cookies|Pliki cookie Google Analytics/);
    expect(text).not.toMatch(/Web Analytics/);
    expect(text).not.toMatch(/`_ga|ats-mini-|NEXT_LOCALE|cf_clearance|__cfruid/);
  });

  it('pl and en policies keep the same block structure', () => {
    expect(PL.map(b => b.type)).toEqual(EN.map(b => b.type));
  });

  it.each(locales)('%s consent dialog states the cookie lifetime the code sets and promises no deletion on request', locale => {
    const gtag = readFileSync(join(root, 'src/analytics/gtag.js'), 'utf8');
    const months = Number(gtag.match(/COOKIE_EXPIRES = (\d+) \* 30 \*/)?.[1]);
    expect(months).toBeGreaterThan(0);
    const consent = JSON.parse(readFileSync(join(messagesDir, locale, 'Consent.json'), 'utf8'));
    for (const text of [consent.gaVisitorRetention, consent.gaSessionRetention]) {
      expect(text.match(/\d+/)?.[0]).toBe(String(months));
      expect(text).toMatch(/mesi|month|miesi|Monat/i);
    }
    expect(consent.dialog.idHint).not.toMatch(/delet|usun|lösch|cancell/i);
  });

  it.each([['pl', PL], ['en', EN]])('%s policy: no unqualified "no profiling", honest logs, consent-log details', (_, policy) => {
    const text = flatten(policy);
    expect(text).not.toMatch(/does not profile users|nie profiluje użytkowników/);
    expect(text).not.toMatch(/hold only what the application writes itself: errors of scheduled jobs|obejmują tylko to, co aplikacja zapisuje sama: błędy zadań cyklicznych/);
    expect(text).not.toMatch(/contains nothing that would let the Controller work out who sent it|Raport nie zawiera niczego, co pozwalałoby/);
    expect(text).toMatch(/Gear section|dziale „Akcesoria”/);
    const consentSection = policy.slice(policy.findIndex(b => b.type === 'h3' && b.text.startsWith('3.12.')), policy.findIndex(b => b.type === 'h3' && b.text.startsWith('3.13.')));
    expect(JSON.stringify(consentSection)).toMatch(/6\(1\)\(f\)|6 ust\. 1 lit\. f/);
    expect(JSON.stringify(consentSection)).toMatch(/(section|punkt) 3\.1\)/);
  });

  it.each(locales)('%s consent text says error details go to Cloudflare logs for 3 days, as the policy does', locale => {
    const consent = JSON.parse(readFileSync(join(messagesDir, locale, 'Consent.json'), 'utf8'));
    const analytics = JSON.stringify(consent);
    expect(analytics).toMatch(/Google/);
    expect(analytics).toMatch(/Cloudflare/);
    expect(analytics).toMatch(/\b3 (days|dni|Tage|giorni)\b/);
  });

  it.each([['pl', PL, /Skrypt Google zbiera też własne dane o wizycie, przeglądarce i urządzeniu/], ['en', EN, /Google’s script also collects data of its own about the visit, the browser and the device/]])(
    '%s policy 3.2 says Google\'s script collects data of its own',
    (_, policy, pattern) => {
      const start = policy.findIndex(b => b.type === 'h3' && b.text.startsWith('3.2.'));
      const end = policy.findIndex(b => b.type === 'h3' && b.text.startsWith('3.3.'));
      expect(JSON.stringify(policy.slice(start, end))).toMatch(pattern);
    }
  );

  it.each(locales)('%s report dialog does not call reports anonymous, and keeps the contact link', locale => {
    const report = readFileSync(join(messagesDir, locale, 'Report.json'), 'utf8');
    expect(report).not.toMatch(/anonym|anonim/i);
    const { contact } = JSON.parse(report);
    expect(contact).toMatch(/<link>contact@atsminiradio\.com<\/link>/);
    expect(contact).toMatch(/contact details|danych kontaktowych|Kontaktdaten|dati di contatto/);
  });

  it('the public API files do not call /api/heard the only write endpoint', () => {
    for (const file of ['public/llms-full.txt', 'public/llms.txt', 'public/openapi.json']) {
      const text = readFileSync(join(root, file), 'utf8');
      expect(text).not.toMatch(/only write endpoint/i);
      expect(text).toMatch(/\/api\/consent[^.]*not part of this API/);
    }
    expect(() => JSON.parse(readFileSync(join(root, 'public/openapi.json'), 'utf8'))).not.toThrow();
  });
});

// RTL-SDR. The policy and the dialog name the same browser stores,
// and the telemetry text matches what the trackers and the report really send.
const section = (policy, from, to) => {
  const start = policy.findIndex(b => b.type === 'h3' && b.text.startsWith(`${from}.`));
  const end = policy.findIndex(b => b.type === 'h3' && b.text.startsWith(`${to}.`));
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return policy.slice(start, end);
};

// `ats-mini-` and `ats-mini-…` are the same prefix; the ellipsis is dropped.
const keysIn = text => [...text.matchAll(/ats-[a-z0-9]+(?:-[a-z0-9]+)*(?:-…|-)?/g)].map(m => m[0].replace('…', ''));

const dialogStorageKeys = consent =>
  new Set(Object.values(consent.dialog.necessary.items).flatMap(item => keysIn(item.name)));

describe('browser stores: the cookie dialog names keys the code uses', () => {
  it.each(locales)('%s dialog names no invented key', locale => {
    const consent = JSON.parse(readFileSync(join(messagesDir, locale, 'Consent.json'), 'utf8'));
    const code = ['src', 'scripts'].flatMap(dir => {
      const walk = d => readdirSync(join(root, d), { withFileTypes: true }).flatMap(e =>
        e.isDirectory() ? walk(join(d, e.name)) : /\.(js|mjs)$/.test(e.name) && !/\.test\./.test(e.name) && !d.startsWith('src/content') ? [readFileSync(join(root, d, e.name), 'utf8')] : []);
      return walk(dir);
    }).join('\n');
    for (const key of dialogStorageKeys(consent)) expect(code, key).toContain(key);
    // The three RTL-SDR stores are named in the dialog.
    for (const key of ['ats-mini-device-family', 'ats-mini-sdr-paired', 'ats-mini-sdr-settings']) expect(dialogStorageKeys(consent).has(key)).toBe(true);
  });
});

describe('RTL-SDR telemetry text matches what the code sends', () => {
  it('the analytics events carry the params the policy names, and never a serial number', async () => {
    const { EVENTS } = await import('@/analytics/track');
    for (const param of ['family', 'tuner', 'chip', 'vid_pid']) expect(EVENTS.device_connect_result).toContain(param);
    for (const param of ['family', 'tuner', 'chip']) expect(EVENTS.device_connect_start).toContain(param);
    const { sdrDevice } = await import('@/reporting/sdrFacts');
    const sent = JSON.stringify(sdrDevice({ kind: 'usb', driverId: 'rtlsdr', vendorId: 3034, productId: 10296, tuner: 'R820T', serialNumber: 'SECRET-123', productName: 'SECRET-NAME' }));
    expect(sent).not.toMatch(/SECRET/);
  });

  const SDR = {
    pl: {
      policy: PL,
      all: [/tuner/i, /chip/i, /VID\/PID/, /numer(?:u)? seryjn/i],
      s32: [/dekoder/i, /plików IQ/, /treść odczytana przez dekodery/],
    },
    en: {
      policy: EN,
      all: [/tuner/i, /chip/i, /VID\/PID/, /serial number/],
      s32: [/decoder/i, /IQ file/i, /content (decoded|read) by the decoders/],
    },
  };
  for (const [lang, { policy, all, s32 }] of Object.entries(SDR)) {
    it(`${lang} policy 3.2 names the RTL-SDR facts and what is never sent`, () => {
      const text = JSON.stringify(section(policy, '3.2', '3.3'));
      for (const pattern of [...all, ...s32]) expect(text).toMatch(pattern);
    });
    it(`${lang} policy 3.11 names the RTL-SDR facts of a failed connection`, () => {
      const text = JSON.stringify(section(policy, '3.11', '3.12'));
      for (const pattern of all) expect(text).toMatch(pattern);
    });
    it(`${lang} policy 3.13 names the RTL-SDR facts and what the log holds`, () => {
      const text = JSON.stringify(section(policy, '3.13', '3.14'));
      for (const pattern of all) expect(text).toMatch(pattern);
    });
  }
});

// The settings row of the cookie dialog lists the local stores. Some of them
// do leave the device (the consent choice, the queue, the saved location as a
// 4-character locator): policy 3.7 names the exceptions, so the row must not
// promise that everything stays on the device, nor that the queue lives on
// until the person deletes it.
describe('cookie dialog: the local-storage row matches policy 3.7', () => {
  const STAYS_ON_DEVICE = [
    /stays on your device/i,
    /zostaje na (twoim|twym) urządzeniu/i,
    /resta sul tuo dispositivo/i,
    /bleibt auf deinem Gerät/i,
  ];
  const EXCEPTION_POINTER = {
    pl: /poza przypadkami opisanymi w polityce prywatności/,
    en: /except in the cases described in the privacy policy/,
    it: /salvo nei casi descritti nell’informativa/,
    de: /außer in den Fällen, die in der Datenschutzerklärung beschrieben sind/,
  };
  it.each(locales)('%s settings row makes no absolute on-device promise and points to the policy', locale => {
    const row = JSON.parse(readFileSync(join(messagesDir, locale, 'Consent.json'), 'utf8')).dialog.necessary.items.settings;
    for (const pattern of STAYS_ON_DEVICE) expect(row.purpose).not.toMatch(pattern);
    expect(row.purpose).toMatch(EXCEPTION_POINTER[locale]);
    expect(row.kept).toMatch(/;/); // the queue's own retention is named next to "until deleted"
  });
});

// The family sent with ATS Mini events and with every report is 'ats' or
// 'rtlsdr', so the policy names it once, outside the RTL-SDR clause; the
// tuner and the chip stay the RTL-SDR clause's own. 3.11 says what an
// uncaught error leaves out in RTL-SDR mode, and 3.13 pins what the SDR log holds.
describe('policy: receiver family, RTL-SDR error text and the SDR log', () => {
  const COPY = {
    pl: {
      policy: PL,
      family: /rodzin\S* odbiornika \(ATS Mini albo RTL-SDR\)/,
      inClause: /dla odbiornika RTL-SDR (także )?rodzin/,
      noText: /w trybie RTL-SDR komunikat nie jest wysyłany/,
      log: /W trybie RTL-SDR dziennik zawiera tylko krótkie, stałe wpisy: połączono, niepowodzenie z kodem, utrata i odzyskanie strumienia, z modelem tunera i chipu/,
    },
    en: {
      policy: EN,
      family: /receiver family \(ATS Mini or RTL-SDR\)/,
      inClause: /for an RTL-SDR receiver also the receiver family/,
      noText: /in RTL-SDR mode the message is not sent/,
      log: /In RTL-SDR mode the log holds only short fixed lines: connected, failed with a code, stream lost or recovered, with the tuner and chip model/,
    },
  };
  for (const [lang, c] of Object.entries(COPY)) {
    it.each([['3.2', '3.3'], ['3.11', '3.12'], ['3.13', '3.14']])(`${lang} policy ${'%s'} names the receiver family (ATS Mini or RTL-SDR) outside the RTL-SDR clause`, (from, to) => {
      const text = JSON.stringify(section(c.policy, from, to));
      expect(text).toMatch(c.family);
      expect(text).not.toMatch(c.inClause);
    });
    it(`${lang} policy 3.11 says RTL-SDR mode sends no error text`, () => {
      expect(JSON.stringify(section(c.policy, '3.11', '3.12'))).toMatch(c.noText);
    });
    it(`${lang} policy 3.13 pins the SDR log lines`, () => {
      expect(JSON.stringify(section(c.policy, '3.13', '3.14'))).toMatch(c.log);
    });
  }
});

// 2026-12-07 revision: 3.2 and 3.11 are written at a basic level. They must
// not tie VID/PID to a recognised radio (it goes on every USB result) and must
// not promise a firmware version (none is sent).
describe('policy 3.2 / 3.11 stay true to the analytics contract', () => {
  it('LEGAL_UPDATED is not older than this revision', async () => {
    const { LEGAL_UPDATED } = await import('@/const/site');
    expect(LEGAL_UPDATED >= '2026-12-07').toBe(true);
  });

  it('no event carries a version parameter', async () => {
    const { EVENTS } = await import('@/analytics/track');
    for (const params of Object.values(EVENTS)) expect(params.some(p => /version/i.test(p))).toBe(false);
  });

  for (const [lang, policy] of [['pl', PL], ['en', EN]]) {
    it(`${lang} policy 3.2 and 3.11 tie VID/PID to no recognition and name no firmware version`, () => {
      for (const [from, to] of [['3.2', '3.3'], ['3.11', '3.12']]) {
        const text = section(policy, from, to).map(b => b.text ?? '').join(' ');
        expect(text).toMatch(/VID\/PID/);
        expect(text).not.toMatch(/when the radio is recognised|gdy radio zostanie rozpoznane/);
        expect(text).not.toMatch(/firmware (family and )?version|wersj\S* firmware/);
      }
    });
  }
});
