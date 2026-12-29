// Ported from williamyang98/DAB-Radio (MIT licence) src/dab/constants/charsets.cpp, src/dab/constants/programme_type_table.h, src/dab/constants/language_table.h, src/dab/constants/puncture_codes.h, src/dab/constants/subchannel_protection_tables.h, src/dab/constants/dab_parameters.h.
// Copyright (c) 2022 William Yang
// Modified by Grzegorz Zając for ATS Mini Controller (2026): C++ to JS; the tables as strings and flat arrays (smaller in the worker chunk); "RFU", "Not used" and "Unknown" entries as empty strings; mode I parameters only; ISO 8859-1 computed instead of tabled; UTF-8 through TextDecoder; the country table is not ported (src/sdr/rds/rdsTables.js's eccCountryIso, the same ECC table, names it as an ISO code).
// The facts are ETSI TS 101 756 (Annex C: the EBU Latin repertoire;
// Table 1: charsets; Tables 9 and 10: languages; Tables 12 and 13: the
// programme types) and ETSI EN 300 401 (Table 13: the puncturing vectors;
// §11.3.1 Tables 8 and 15 (UEP), §11.3.2 Tables 9, 10, 18 and 20 (EEP);
// Annex A: the mode I frame).

/** Mode I frame (EN 300 401 Annex A): FIC symbols, FIBs, CIFs, FIBs per CIF, bits per symbol, per CIF. */
export const DAB_MODE_I = Object.freeze({
  ficSymbols: 3,
  mscSymbols: 72,
  fibs: 12,
  cifs: 4,
  fibsPerCif: 3,
  symbolBits: 3072,
  ficBits: 9216,
  fibGroupBits: 2304,
  cifBits: 55_296,
});

// --- Charsets (TS 101 756 Table 1, Annex C) -------------------------------

// EBU Latin based repertoire, 256 code points (\0 = none).
const EBU_LATIN =
  "\0ĘĮŲĂĖĎȘȚĊ\0\0ĠĹŻŃ" +
  "ąęįųăėďșțċŇĚġĺż\0" +
  " !\"#ł%&'()*+,-./" +
  "0123456789:;<=>?" +
  "@ABCDEFGHIJKLMNO" +
  "PQRSTUVWXYZ[Ů]Ł_" +
  "Ąabcdefghijklmno" +
  "pqrstuvwxyz«ů»ĽĦ" +
  "áàéèíìóòúùÑÇŞß¡Ÿ" +
  "âäêëîïôöûüñçşğıÿ" +
  "ĶŅ©ĢĞěňőŐ€£$ĀĒĪŪ" +
  "ķņĻģļİńűŰ¿ľ°āēīū" +
  "ÁÀÉÈÍÌÓÒÚÙŘČŠŽÐĿ" +
  "ÂÄÊËÎÏÔÖÛÜřčšžđŀ" +
  "ÃÅÆŒŷÝÕØÞŊŔĆŚŹŤð" +
  "ãåæœŵýõøþŋŕćśźťħ";

const utf8 = typeof TextDecoder === 'function' ? new TextDecoder('utf-8', { fatal: false }) : null;
const plain = bytes => (utf8 ? utf8.decode(bytes) : String.fromCharCode(...bytes));

/** Label bytes in the given charset (0 EBU Latin, 4 ISO 8859-1, 6 UCS-2 big endian, 15 UTF-8) as a string. */
export function decodeCharset(bytes, charset) {
  let out = '';
  switch (charset) {
    case 0b0000:
      for (const b of bytes) {
        const c = EBU_LATIN[b];
        if (c !== '\0') out += c;
      }
      return out;
    case 0b0100:
      for (const b of bytes) if ((b >= 0x20 && b <= 0x7e) || b >= 0xa0) out += String.fromCharCode(b);
      return out;
    case 0b0110:
      // The basic multilingual plane, big endian; a surrogate pair kept whole, a lone half dropped.
      for (let i = 0; i + 1 < bytes.length; i += 2) {
        const c = (bytes[i] << 8) | bytes[i + 1];
        if (c >= 0x2fe0 && c <= 0x2fef) continue;
        if (c >= 0xd800 && c <= 0xdbff) {
          const lo = i + 3 < bytes.length ? (bytes[i + 2] << 8) | bytes[i + 3] : 0;
          if (lo >= 0xdc00 && lo <= 0xdfff) {
            out += String.fromCharCode(c, lo);
            i += 2;
          }
          continue;
        }
        if (c >= 0xdc00 && c <= 0xdfff) continue;
        if (c >= 0x20) out += String.fromCharCode(c);
      }
      return out;
    default:
      return plain(bytes);
  }
}

// --- Programme types (TS 101 756 Tables 12, 13) ---------------------------

const PTY_EUROPE = 'None|News|Current Affairs|Information|Sport|Education|Drama|Arts|Science|Talk|Pop Music|Rock Music|Easy Listening|Light Classical|Classical Music|Music|Weather|Finance|Children\'s|Factual|Religion|Phone In|Travel|Leisure|Jazz and Blues|Country Music|National Music|Oldies Music|Folk Music|Documentary'.split('|');
const PTY_NORTH_AMERICA = 'None|News|Information|Sports|Talk|Rock|Classic Rock|Adult Hits|Soft_Rock|Top 40|Country|Oldies|Soft|Nostalgia|Jazz|Classical|Rhythm and Blue|Soft Rhythm and Blues|Foreign Language|Religious Music|Religious Talk|Personality|Public|College||||||Weather'.split('|');

/** The English programme type name for the international table id (1 = Europe, 2 = North America), '' for none. */
export function programmeTypeName(pty, interTable = 1) {
  const table = interTable === 2 ? PTY_NORTH_AMERICA : PTY_EUROPE;
  return table[pty & 0x1f] ?? '';
}

// --- Languages (TS 101 756 Tables 9, 10) ----------------------------------

const LANGUAGES = '|Albanian|Breton|Catalan|Croatian|Welsh|Czech|Danish|German|English|Spanish|Esperanto|Estonian|Basque|Faroese|French|Frisian|Irish|Gaelic|Galician|Icelandic|Italian|Sami|Latin|Latvian|Luxembourgian|Lithuanian|Hungarian|Maltese|Dutch|Norwegian|Occitan|Polish|Portuguese|Romanian|Romansh|Serbian|Slovak|Slovene|Finnish|Swedish|Turkish|Flemish|Walloon|||||||||||||||||||||Background sound/clean feed|||||Zulu|Vietnamese|Uzbek|Urdu|Ukranian|Thai|Telugu|Tatar|Tamil|Tadzhik|Swahili|Sranan Tongo|Somali|Sinhalese|Shona|Serbo-Croat|Rusyn|Russian|Quechua|Pushtu|Punjabi|Persian|Papiamento|Oriya|Nepali|Ndebele|Marathi|Moldavian|Malaysian|Malagasay|Macedonian|Laotian|Korean|Khmer|Kazakh|Kannada|Japanese|Indonesian|Hindi|Hebrew|Hausa|Gurani|Gujurati|Greek|Georgian|Fulani|Dari|Chuvash|Chinese|Burmese|Bulgarian|Bengali|Belorussian|Bambora|Azerbaijani|Assamese|Armenian|Arabic|Amharic'.split('|');

/** The English language name for a language code, '' when unknown or reserved. */
export function languageName(code) {
  return LANGUAGES[code] ?? '';
}

// --- Puncturing (EN 300 401 Table 13) -------------------------------------

/**
 * PI_1..PI_24 as the number of bits kept of each group of four (the
 * vector's ones always lead a group): PUNCTURE_COUNTS[x − 1][g], g = 0..7.
 */
export const PUNCTURE_COUNTS = Object.freeze([
  [2, 1, 1, 1, 1, 1, 1, 1], [2, 1, 1, 1, 2, 1, 1, 1], [2, 1, 2, 1, 2, 1, 1, 1], [2, 1, 2, 1, 2, 1, 2, 1],
  [2, 2, 2, 1, 2, 1, 2, 1], [2, 2, 2, 1, 2, 2, 2, 1], [2, 2, 2, 2, 2, 2, 2, 1], [2, 2, 2, 2, 2, 2, 2, 2],
  [3, 2, 2, 2, 2, 2, 2, 2], [3, 2, 2, 2, 3, 2, 2, 2], [3, 2, 3, 2, 3, 2, 2, 2], [3, 2, 3, 2, 3, 2, 3, 2],
  [3, 3, 3, 2, 3, 2, 3, 2], [3, 3, 3, 2, 3, 3, 3, 2], [3, 3, 3, 3, 3, 3, 3, 2], [3, 3, 3, 3, 3, 3, 3, 3],
  [4, 3, 3, 3, 3, 3, 3, 3], [4, 3, 3, 3, 4, 3, 3, 3], [4, 3, 4, 3, 4, 3, 3, 3], [4, 3, 4, 3, 4, 3, 4, 3],
  [4, 4, 4, 3, 4, 3, 4, 3], [4, 4, 4, 3, 4, 4, 4, 3], [4, 4, 4, 4, 4, 4, 4, 3], [4, 4, 4, 4, 4, 4, 4, 4],
].map(row => Object.freeze(row)));

/** The tail's puncturing (PI_X, 24 bits): two of each four kept, six groups. */
export const PUNCTURE_TAIL_COUNTS = Object.freeze([2, 2, 2, 2, 2, 2]);

// --- Sub-channel protection (EN 300 401 §11.3) -----------------------------

/**
 * UEP (Table 8 with Table 15), by table index 0..63: [size (CU), bitrate
 * (kbit/s), protection level, L1..L4 (128-bit blocks), PI1..PI4, padding bits].
 */
export const UEP_TABLE = Object.freeze([
  [16, 32, 5, 3, 4, 17, 0, 5, 3, 2, 0, 0], [21, 32, 4, 3, 3, 18, 0, 11, 6, 5, 0, 0], [24, 32, 3, 3, 4, 14, 3, 15, 9, 6, 8, 0], [29, 32, 2, 3, 4, 14, 3, 22, 13, 8, 13, 0],
  [35, 32, 1, 3, 5, 13, 3, 24, 17, 12, 17, 4], [24, 48, 5, 4, 3, 26, 3, 5, 4, 2, 3, 0], [29, 48, 4, 3, 4, 26, 3, 9, 6, 4, 6, 0], [35, 48, 3, 3, 4, 26, 3, 15, 10, 6, 9, 4],
  [42, 48, 2, 3, 4, 26, 3, 24, 14, 8, 15, 0], [52, 48, 1, 3, 5, 25, 3, 24, 18, 13, 18, 0], [29, 56, 5, 6, 10, 23, 3, 5, 4, 2, 3, 0], [35, 56, 4, 6, 10, 23, 3, 9, 6, 4, 5, 0],
  [42, 56, 3, 6, 12, 21, 3, 16, 7, 6, 9, 0], [52, 56, 2, 6, 10, 23, 3, 23, 13, 8, 13, 8], [32, 64, 5, 6, 9, 31, 2, 5, 3, 2, 3, 0], [42, 64, 4, 6, 9, 33, 0, 11, 6, 5, 0, 0],
  [48, 64, 3, 6, 12, 27, 3, 16, 8, 6, 9, 0], [58, 64, 2, 6, 10, 29, 3, 23, 13, 8, 13, 8], [70, 64, 1, 6, 11, 28, 3, 24, 18, 12, 18, 4], [40, 80, 5, 6, 10, 41, 3, 6, 3, 2, 3, 0],
  [52, 80, 4, 6, 10, 41, 3, 11, 6, 5, 6, 0], [58, 80, 3, 6, 11, 40, 3, 16, 8, 6, 7, 0], [70, 80, 2, 6, 10, 41, 3, 23, 13, 8, 13, 8], [84, 80, 1, 6, 10, 41, 3, 24, 17, 12, 18, 4],
  [48, 96, 5, 7, 9, 53, 3, 5, 4, 2, 4, 0], [58, 96, 4, 7, 10, 52, 3, 9, 6, 4, 6, 0], [70, 96, 3, 6, 12, 51, 3, 16, 9, 6, 10, 4], [84, 96, 2, 6, 10, 53, 3, 22, 12, 9, 12, 0],
  [104, 96, 1, 6, 13, 50, 3, 24, 18, 13, 19, 0], [58, 112, 5, 14, 17, 50, 3, 5, 4, 2, 5, 0], [70, 112, 4, 11, 21, 49, 3, 9, 6, 4, 8, 0], [84, 112, 3, 11, 23, 47, 3, 16, 8, 6, 9, 0],
  [104, 112, 2, 11, 21, 49, 3, 23, 12, 9, 14, 4], [84, 128, 5, 12, 19, 62, 3, 5, 3, 2, 4, 0], [64, 128, 4, 11, 21, 61, 3, 11, 6, 5, 7, 0], [96, 128, 3, 11, 22, 60, 3, 16, 9, 6, 10, 4],
  [116, 128, 2, 11, 21, 61, 3, 22, 12, 9, 14, 0], [140, 128, 1, 11, 20, 62, 3, 24, 17, 13, 19, 8], [80, 160, 5, 11, 19, 87, 3, 5, 4, 2, 4, 0], [104, 160, 4, 11, 23, 83, 3, 11, 6, 5, 9, 0],
  [116, 160, 3, 11, 24, 82, 3, 16, 8, 6, 11, 0], [140, 160, 2, 11, 21, 85, 3, 22, 11, 9, 13, 0], [168, 160, 1, 11, 22, 84, 3, 24, 18, 12, 19, 0], [96, 192, 5, 11, 20, 110, 3, 6, 4, 2, 5, 0],
  [116, 192, 4, 11, 22, 108, 3, 10, 6, 4, 9, 0], [140, 192, 3, 11, 24, 106, 3, 16, 10, 6, 11, 0], [168, 192, 2, 11, 20, 110, 3, 22, 13, 9, 13, 8], [208, 192, 1, 11, 21, 109, 3, 24, 20, 13, 24, 0],
  [116, 224, 5, 12, 22, 131, 3, 8, 6, 2, 6, 4], [140, 224, 4, 12, 26, 127, 3, 12, 8, 4, 11, 0], [168, 224, 3, 11, 20, 134, 3, 16, 10, 7, 9, 0], [208, 224, 2, 11, 22, 132, 3, 24, 16, 10, 15, 0],
  [232, 224, 1, 11, 24, 130, 3, 24, 20, 12, 20, 4], [128, 256, 5, 11, 24, 154, 3, 6, 5, 2, 5, 0], [168, 256, 4, 11, 24, 154, 3, 12, 9, 5, 10, 4], [192, 256, 3, 11, 27, 151, 3, 16, 10, 7, 10, 0],
  [232, 256, 2, 11, 22, 156, 3, 24, 14, 10, 13, 8], [280, 256, 1, 11, 26, 152, 3, 24, 19, 14, 18, 4], [160, 320, 5, 11, 26, 200, 3, 8, 5, 2, 6, 4], [208, 320, 4, 11, 25, 201, 3, 13, 9, 5, 10, 8],
  [280, 320, 2, 11, 26, 200, 3, 24, 17, 9, 17, 0], [192, 384, 5, 11, 27, 247, 3, 8, 6, 2, 7, 0], [280, 384, 3, 11, 24, 250, 3, 16, 9, 7, 10, 4], [416, 384, 1, 12, 28, 245, 3, 24, 20, 14, 23, 8],
].map(row => Object.freeze(row)));

/**
 * EEP (Tables 9 and 18 for set A, 10 and 20 for set B), by protection level
 * 0..3: { cuPerN, l: [[m, b], [m, b]] (Lx = m·n + b), pi: [PI1, PI2], kbpsPerN }.
 */
export const EEP_A = Object.freeze([
  { cuPerN: 12, l: [[6, -3], [0, 3]], pi: [24, 23], kbpsPerN: 8 },
  { cuPerN: 8, l: [[2, -3], [4, 3]], pi: [14, 13], kbpsPerN: 8 },
  { cuPerN: 6, l: [[6, -3], [0, 3]], pi: [8, 7], kbpsPerN: 8 },
  { cuPerN: 4, l: [[4, -3], [2, 3]], pi: [3, 2], kbpsPerN: 8 },
].map(Object.freeze));
/** EEP 2-A with n = 1 (8 CU) has its own row (Table 18). */
export const EEP_2A_N1 = Object.freeze({ cuPerN: 8, l: [[0, 5], [0, 1]], pi: [13, 12], kbpsPerN: 8 });
export const EEP_B = Object.freeze([
  { cuPerN: 27, l: [[24, -3], [0, 3]], pi: [10, 9], kbpsPerN: 32 },
  { cuPerN: 21, l: [[24, -3], [0, 3]], pi: [6, 5], kbpsPerN: 32 },
  { cuPerN: 18, l: [[24, -3], [0, 3]], pi: [4, 3], kbpsPerN: 32 },
  { cuPerN: 15, l: [[24, -3], [0, 3]], pi: [2, 1], kbpsPerN: 32 },
].map(Object.freeze));

/** The EEP row of a long-form sub-channel (option 0 = A, 1 = B; level 0..3), or null. */
export function eepDescriptor(option, level, sizeCu) {
  if (option === 0) return sizeCu === 8 && level === 1 ? EEP_2A_N1 : EEP_A[level] ?? null;
  if (option === 1) return EEP_B[level] ?? null;
  return null;
}

/** The bitrate (kbit/s) of an EEP sub-channel, or null when its size is not a whole n. */
export function eepBitrate(option, level, sizeCu) {
  const d = eepDescriptor(option, level, sizeCu);
  if (!d || sizeCu <= 0 || sizeCu % d.cuPerN !== 0) return null;
  return (sizeCu / d.cuPerN) * d.kbpsPerN;
}
