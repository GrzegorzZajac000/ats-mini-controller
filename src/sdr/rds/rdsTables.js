// RDS constants for the decoder: the checkword offsets, the generator, the
// country table and the character table. App code (not a port). Every value is a fact of the
// standard, not of any implementation:
// - offset words A/B/C/C′/D and the generator g(x) = x^10 + x^8 + x^7 +
//   x^5 + x^4 + x^3 + 1 (0x5B9): IEC 62106 (EN 50067), the data-link layer;
// - the country table: the Country Id (the PI code's top nibble) + ECC
//   pairs of ETSI TS 101 756 V2.5.1 (2025-06), Table 3 (ITU Region 1,
//   Europe and CIS) and the E-rows of Tables 4 and 5 (Africa, Arab
//   States), read 2026-10-14. RDS and DAB share these allocations (IEC
//   62106's country-code annex carried the same table in earlier editions).
//   ETSI prints ITU codes; the ISO 3166-1 alpha-2 codes are ours. Where
//   several areas share one pair (Portugal, the Azores and Madeira: E4/8;
//   Denmark and the Faroe: E1/9; Spain and the Canary Islands: E2/E) the
//   pair names the state. Kosovo is XK, the code CLDR and Intl.DisplayNames
//   use (it is not an ISO-assigned code). Kyrgyzstan's ECC is E5, not
//   E0–E4, but Table 3 lists it with the rest of Europe and the CIS;
// - the character table G0: EN 50067:1998 Annex E, Figure E.1 (the code
//   table of the complete EBU Latin-based repertoire, RDS's default table
//   for PS and RadioText), read from the published standard on 2026-10-14
//   (PDF page 74). The 1998 figure has the ECU sign ₠ at 0xA9; IEC 62106
//   Ed. 2 (2009) added the euro sign to the default table, and ETSI TS
//   101 756's repertoire has € at 0xA9, so 0xA9 reads as €. Where the
//   scanned glyph leaves the code point open (0xA4/0x9D G with breve, the
//   Turkish letters of the common core; 0xCE Ð), the Unicode value is
//   ETSI TS 101 756 V2.5.1 Table C.2's for the same character.
//   G0 has no ą, ę, ł, ż, Ą, Ę, Ł, Ż or Ń: Polish text in RDS carries ó, ś,
//   ź, ć, ń and their capitals, and substitutes the rest (the RDS Forum
//   points Polish broadcasters to eRT, UTF-8 RadioText, for full text).
//   The DAB repertoire of ETSI TS 101 756 V2.x is a later revision with
//   those letters at 0x00–0x1F, 0x24, 0x5E and 0x60; it is not RDS's G0
//   (RDS keeps 0x0D as the RadioText end and 0x0E/0x0F/0x1B as code-table
//   switches) and is not used here.

/** The 10-bit offset words, by block position (C′ = version-B third block). */
export const OFFSET_WORDS = Object.freeze({ A: 0x0fc, B: 0x198, C: 0x168, Cp: 0x350, D: 0x1b4 });

/** The checkword generator polynomial (bit 10 = x^10). */
export const GENERATOR = 0x5b9;

/** RDS data-link bit rate: 57 kHz / 48. */
export const BIT_RATE = 1187.5;

/** The suppressed subcarrier, the third harmonic of the 19 kHz pilot. */
export const SUBCARRIER_HZ = 57_000;

// ECC → { Country Id nibble → ISO 3166-1 alpha-2 }.
const COUNTRIES = {
  0xe0: { 0x1: 'DE', 0x2: 'DZ', 0x3: 'AD', 0x4: 'IL', 0x5: 'IT', 0x6: 'BE', 0x7: 'RU', 0x8: 'PS', 0x9: 'AL', 0xa: 'AT', 0xb: 'HU', 0xc: 'MT', 0xd: 'DE', 0xf: 'EG' },
  0xe1: { 0x1: 'GR', 0x2: 'CY', 0x3: 'SM', 0x4: 'CH', 0x5: 'JO', 0x6: 'FI', 0x7: 'LU', 0x8: 'BG', 0x9: 'DK', 0xa: 'GI', 0xb: 'IQ', 0xc: 'GB', 0xd: 'LY', 0xe: 'RO', 0xf: 'FR' },
  0xe2: { 0x1: 'MA', 0x2: 'CZ', 0x3: 'PL', 0x4: 'VA', 0x5: 'SK', 0x6: 'SY', 0x7: 'TN', 0x9: 'LI', 0xa: 'IS', 0xb: 'MC', 0xc: 'LT', 0xd: 'RS', 0xe: 'ES', 0xf: 'NO' },
  0xe3: { 0x1: 'ME', 0x2: 'IE', 0x3: 'TR', 0x5: 'TJ', 0x8: 'NL', 0x9: 'LV', 0xa: 'LB', 0xb: 'AZ', 0xc: 'HR', 0xd: 'KZ', 0xe: 'SE', 0xf: 'BY' },
  0xe4: { 0x1: 'MD', 0x2: 'EE', 0x3: 'MK', 0x6: 'UA', 0x7: 'XK', 0x8: 'PT', 0x9: 'SI', 0xa: 'AM', 0xb: 'UZ', 0xc: 'GE', 0xe: 'TM', 0xf: 'BA' },
  0xe5: { 0x3: 'KG' },
};

/**
 * The country an ECC + PI country nibble names, or null for a pair the
 * table does not hold (an unassigned pair, or an ECC outside Europe).
 * @param {number} ecc 0–255
 * @param {number} countryNibble the PI code's top four bits
 * @returns {string|null}
 */
export function eccCountryIso(ecc, countryNibble) {
  return COUNTRIES[ecc]?.[countryNibble] ?? null;
}

// G0, 0x80–0xFF, one row of the figure per line (0xFF is empty).
const G0_HIGH =
  'áàéèíìóòúùÑÇŞß¡Ĳ' +
  'âäêëîïôöûüñçşğıĳ' +
  'ªα©‰Ğěňőπ€£$←↑→↓' +
  'º¹²³±İńűµ¿÷°¼½¾§' +
  'ÁÀÉÈÍÌÓÒÚÙŘČŠŽÐĿ' +
  'ÂÄÊËÎÏÔÖÛÜřčšžđŀ' +
  'ÃÅÆŒŷÝÕØÞŊŔĆŚŹŦð' +
  'ãåæœŵýõøþŋŕćśźŧ';
// 0x20–0x7E follow ISO 646 except four positions the figure gives other
// characters (0x7F is empty).
const G0_LOW_EXCEPTIONS = { 0x24: '¤', 0x5e: '―', 0x60: '‖', 0x7e: '¯' };

/**
 * The character a G0 byte stands for, or '' for a byte with none (the
 * control range 0x00–0x1F, 0x7F and 0xFF).
 * @param {number} code 0–255
 * @returns {string}
 */
export function g0Char(code) {
  if (code >= 0x80) return G0_HIGH[code - 0x80] ?? '';
  if (code < 0x20 || code === 0x7f) return '';
  return G0_LOW_EXCEPTIONS[code] ?? String.fromCharCode(code);
}
