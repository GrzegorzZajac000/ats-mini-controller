// Builds public/data/eibi/v1/{locale}.json: what the codes in the EiBi
// schedule mean (languages, countries, target areas), in words of each
// language, for /on-air. Run by hand when EiBi adds codes; the output is
// committed.
//
//   curl -sL http://www.eibispace.de/dx/README.TXT -o /tmp/eibi-readme.txt
//   node scripts/build-eibi-codes.mjs /tmp/eibi-readme.txt
//
// EiBi's conditions of use: "any person is absolutely free to download, use,
// copy, or distribute these files or to use them within third-party software".
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCALES = ['en', 'pl', 'de', 'it'];
const source = process.argv[2];
if (!source) throw new Error('usage: build-eibi-codes.mjs <README.TXT>');
const text = new TextDecoder('windows-1252').decode(readFileSync(source));
const lines = text.split(/\r?\n/);
const section = (from, to) => lines.slice(lines.findLastIndex(l => l.trim() === from) + 1, lines.findLastIndex(l => l.trim() === to));

// Codes EiBi files under one member of a language family.
const MACRO = {
  arb: 'ar', azj: 'az', sqi: 'sq', pes: 'fa', cmn: 'zh', zsm: 'ms', uzn: 'uz', khk: 'mn', npi: 'ne', ory: 'or', swh: 'sw',
  mon: 'mn', kur: 'ku', swc: 'sw', msa: 'ms', zlm: 'ms', swa: 'sw', que: 'qu', pan: 'pa', pnb: 'pa', ful: 'ff', fuc: 'ff', fuv: 'ff', fub: 'ff',
  plt: 'mg', lvs: 'lv', ydd: 'yi', ayr: 'ay', ekk: 'et', gaz: 'om', pbt: 'ps', pbu: 'ps', ckb: 'ku', kmr: 'ku', nob: 'no', prs: 'fa-AF',
};
// EiBi's own long names and mixtures, worded [en, pl, de, it].
const LANGUAGE = {
  C: ['Chinese', 'chiński', 'Chinesisch', 'cinese'],
  KNK: ['Kinyarwanda, Kirundi', 'kinya-ruanda, kirundi', 'Kinyarwanda, Kirundi', 'kinyarwanda, kirundi'],
  AFG: ['Pashto, Dari', 'paszto, dari', 'Paschtu, Dari', 'pashto, dari'],
  SUD: ['Sudanese Arabic', 'arabski sudański', 'Sudanesisches Arabisch', 'arabo sudanese'],
  L: ['Latin', 'łacina', 'Latein', 'latino'],
};
// Areas with no region code, as [en, pl, de, it]; the rest keep EiBi's name.
const COUNTRY = {
  AZR: ['Azores', 'Azory', 'Azoren', 'Azzorre'],
  CLA: ['Clandestine', 'stacja podziemna', 'Untergrundsender', 'Emittente clandestina'],
  HWA: ['Hawaii', 'Hawaje', 'Hawaii', 'Hawaii'],
  MDR: ['Madeira', 'Madera', 'Madeira', 'Madera'],
  XUU: ['Unidentified', 'nieustalony kraj', 'Unbekannt', 'Non identificato'],
};
const languages = {};
for (const line of section('I) Language codes.', 'II) Country codes.')) {
  const m = /^ {3}([A-Za-z][A-Za-z-]{0,3})\s+(\S.*)$/.exec(line);
  if (!m) continue;
  const iso = /\[([a-z]{3})[^\]]*\]\s*$/.exec(m[2])?.[1];
  const english = m[2].replace(/\[[^\]]*\]\s*$/, '').split(/[:(;,/]/)[0].trim();
  if (english) languages[m[1]] = { iso, english };
}

const regionNames = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });
const plain = s => s.normalize('NFD').replace(/[^\x20-\x7e]/g, '').toLowerCase().replace(/&/g, 'and').replace(/\bst\.? /g, 'saint ').replace(/[^a-z ]/g, '').trim();
const byName = new Map();
for (let a = 65; a < 91; a++) {
  for (let b = 65; b < 91; b++) {
    const code = String.fromCharCode(a, b);
    const name = regionNames.of(code);
    if (name) byName.set(plain(name), byName.get(plain(name)) ?? code);
  }
}
// EiBi's spelling or an area ISO does not list on its own.
const REGION = {
  GUM: 'GU', GUF: 'GF', REU: 'RE', TCD: 'TD', KAZ: 'KZ', FSM: 'FM', COM: 'KM', SPM: 'PM', VCT: 'VC', VIR: 'VI', PTC: 'PN', BLM: 'BL', CKH: 'CK', BIO: 'IO', SVB: 'SJ', XGZ: 'PS', XWB: 'PS',
  B: 'BR', BGD: 'BD', BIH: 'BA', CZE: 'CZ', TUR: 'TR', HKG: 'HK', MAC: 'MO', HOL: 'NL', G: 'GB', USA: 'US', KOR: 'KR', KRE: 'KP', MYA: 'MM',
  COD: 'CD', COG: 'CG', CTI: 'CI', CVA: 'VA', RUS: 'RU', IRN: 'IR', SYR: 'SY', TZA: 'TZ', VTN: 'VN', LAO: 'LA', UAE: 'AE', MDA: 'MD', MKD: 'MK',
  CPV: 'CV', SWZ: 'SZ', TWN: 'TW', CHN: 'CN', PSE: 'PS', FLK: 'FK', BRU: 'BN', TLS: 'TL', STP: 'ST', TRD: 'TT',
};
const countries = {};
for (const line of section('II) Country codes.', 'III) Target-area codes.')) {
  const m = /^ {3}([A-Z]{1,3})\*?\s+(\S.*)$/.exec(line);
  if (!m) continue;
  const english = m[2].replace(/[(*].*$/, '').trim();
  countries[m[1]] = { iso: REGION[m[1]] ?? byName.get(plain(english)), english };
}

// [en, pl, de, it]
const AREAS = {
  Af: ['Africa', 'Afryka', 'Afrika', 'Africa'],
  Am: ['the Americas', 'obie Ameryki', 'Amerika', 'Americhe'],
  As: ['Asia', 'Azja', 'Asien', 'Asia'],
  Eu: ['Europe', 'Europa', 'Europa', 'Europa'],
  Oc: ['Oceania', 'Oceania', 'Ozeanien', 'Oceania'],
  CAf: ['Central Africa', 'Afryka Środkowa', 'Zentralafrika', 'Africa centrale'],
  EAf: ['East Africa', 'Afryka Wschodnia', 'Ostafrika', 'Africa orientale'],
  NAf: ['North Africa', 'Afryka Północna', 'Nordafrika', 'Nordafrica'],
  SAf: ['Southern Africa', 'Afryka Południowa', 'Südliches Afrika', 'Africa australe'],
  WAf: ['West Africa', 'Afryka Zachodnia', 'Westafrika', 'Africa occidentale'],
  CAs: ['Central Asia', 'Azja Środkowa', 'Zentralasien', 'Asia centrale'],
  EAs: ['East Asia', 'Azja Wschodnia', 'Ostasien', 'Asia orientale'],
  NAs: ['North Asia', 'Azja Północna', 'Nordasien', 'Asia settentrionale'],
  SAs: ['South Asia', 'Azja Południowa', 'Südasien', 'Asia meridionale'],
  WAs: ['West Asia', 'Azja Zachodnia', 'Westasien', 'Asia occidentale'],
  SEA: ['Southeast Asia', 'Azja Południowo-Wschodnia', 'Südostasien', 'Sud-est asiatico'],
  FE: ['the Far East', 'Daleki Wschód', 'Fernost', 'Estremo Oriente'],
  ME: ['the Middle East', 'Bliski Wschód', 'Naher Osten', 'Medio Oriente'],
  CEu: ['Central Europe', 'Europa Środkowa', 'Mitteleuropa', 'Europa centrale'],
  EEu: ['Eastern Europe', 'Europa Wschodnia', 'Osteuropa', 'Europa orientale'],
  NEu: ['Northern Europe', 'Europa Północna', 'Nordeuropa', 'Europa settentrionale'],
  SEu: ['Southern Europe', 'Europa Południowa', 'Südeuropa', 'Europa meridionale'],
  WEu: ['Western Europe', 'Europa Zachodnia', 'Westeuropa', 'Europa occidentale'],
  SEE: ['Southeast Europe', 'Europa Południowo-Wschodnia', 'Südosteuropa', 'Europa sud-orientale'],
  NAm: ['North America', 'Ameryka Północna', 'Nordamerika', 'Nord America'],
  CAm: ['Central America', 'Ameryka Środkowa', 'Mittelamerika', 'America centrale'],
  SAm: ['South America', 'Ameryka Południowa', 'Südamerika', 'Sud America'],
  LAm: ['Latin America', 'Ameryka Łacińska', 'Lateinamerika', 'America Latina'],
  CNA: ['Central North America', 'środek Ameryki Północnej', 'Mittleres Nordamerika', 'Nord America centrale'],
  ENA: ['Eastern North America', 'wschód Ameryki Północnej', 'Östliches Nordamerika', 'Nord America orientale'],
  WNA: ['Western North America', 'zachód Ameryki Północnej', 'Westliches Nordamerika', 'Nord America occidentale'],
  Car: ['the Caribbean', 'Karaiby', 'Karibik', 'Caraibi'],
  Cau: ['the Caucasus', 'Kaukaz', 'Kaukasus', 'Caucaso'],
  CIS: ['the former Soviet Union', 'byłe ZSRR', 'Ehemalige Sowjetunion', 'Ex Unione Sovietica'],
  Glo: ['worldwide', 'cały świat', 'Weltweit', 'Tutto il mondo'],
  In: ['the Indian subcontinent', 'subkontynent indyjski', 'Indischer Subkontinent', 'Subcontinente indiano'],
  EIn: ['Eastern India', 'wschodnie Indie', 'Ostindien', 'India orientale'],
  NIn: ['Northern India', 'północne Indie', 'Nordindien', 'India settentrionale'],
  SIn: ['Southern India', 'południowe Indie', 'Südindien', 'India meridionale'],
  WIn: ['Western India', 'zachodnie Indie', 'Westindien', 'India occidentale'],
  NAO: ['the North Atlantic', 'Północny Atlantyk', 'Nordatlantik', 'Atlantico settentrionale'],
  SAO: ['the South Atlantic', 'Południowy Atlantyk', 'Südatlantik', 'Atlantico meridionale'],
  WIO: ['the western Indian Ocean', 'zachodni Ocean Indyjski', 'Westlicher Indischer Ozean', 'Oceano Indiano occidentale'],
  EOc: ['Eastern Oceania', 'wschodnia Oceania', 'Östliches Ozeanien', 'Oceania orientale'],
  NOc: ['Northern Oceania', 'północna Oceania', 'Nördliches Ozeanien', 'Oceania settentrionale'],
  SOc: ['Southern Oceania', 'południowa Oceania', 'Südliches Ozeanien', 'Oceania meridionale'],
  WOc: ['Western Oceania', 'zachodnia Oceania', 'Westliches Ozeanien', 'Oceania occidentale'],
  Sib: ['Siberia', 'Syberia', 'Sibirien', 'Siberia'],
  Tib: ['Tibet', 'Tybet', 'Tibet', 'Tibet'],
};

const OUT = path.join(ROOT, 'public/data/eibi/v1');
mkdirSync(OUT, { recursive: true });
const untranslated = new Set();
LOCALES.forEach((locale, i) => {
  const lang = new Intl.DisplayNames(locale, { type: 'language', fallback: 'none' });
  const region = new Intl.DisplayNames(locale, { type: 'region', fallback: 'none' });
  const name = (names, code, english) => {
    let found;
    try { found = code && names.of(code); } catch { /* not a code this ICU accepts */ }
    if (!found && locale !== 'en') untranslated.add(english);
    return found || english;
  };
  const table = {
    languages: Object.fromEntries(Object.entries(languages).map(([code, l]) => [code, LANGUAGE[code]?.[i] ?? (locale === 'en' && !MACRO[l.iso] ? l.english : name(lang, MACRO[l.iso] ?? l.iso, l.english))])),
    countries: Object.fromEntries(Object.entries(countries).map(([code, c]) => [code, COUNTRY[code]?.[i] ?? name(region, c.iso, c.english)])),
    areas: Object.fromEntries(Object.entries(AREAS).map(([code, names]) => [code, names[i]])),
  };
  writeFileSync(path.join(OUT, `${locale}.json`), `${JSON.stringify(table)}\n`);
  console.log(locale, Object.keys(table.languages).length, 'languages', Object.keys(table.countries).length, 'countries');
});
console.log(`${untranslated.size} names stay English`);
console.log('countries without a region code:', Object.entries(countries).filter(([, c]) => !c.iso).map(([k, c]) => `${k} ${c.english}`).join('; '));
