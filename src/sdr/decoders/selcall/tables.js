// App code (not a port).
// Five-tone selective-calling tone tables: ITU-R Rec. M.257 (CCIR family) and
// the ZVEI, EEA, EIA, NATEL, EURO and MODAT systems:
// digits 0-9, the repeat tone and the tone width, each in two
// agreeing manufacturer documents. Group, reset and spare tones were cut.
// Imports nothing.

const ZVEI = [2400, 1060, 1160, 1270, 1400, 1530, 1670, 1830, 2000, 2200];
const CCIR = [1981, 1124, 1197, 1275, 1358, 1446, 1540, 1640, 1747, 1860];
const row = (digitsHz, repeatHz, toneMs) => ({ digitsHz, repeatHz, toneMs });

/** id → { digitsHz[0..9], repeatHz, toneMs }, in the order `auto` prefers on a tie. */
export const SELCALL_TABLES = Object.freeze({
  zvei1: row(ZVEI, 2600, 70),
  zvei2: row(ZVEI, 970, 70),
  zvei3: row([2200, 970, 1060, 1160, 1270, 1400, 1530, 1670, 1830, 2000], 2400, 70),
  ccir1: row(CCIR, 2110, 100),
  ccir2: row(CCIR, 2110, 70),
  eea: row(CCIR, 2110, 40),
  eia: row([600, 741, 882, 1023, 1164, 1305, 1446, 1587, 1728, 1869], 459, 33),
  natel: row([1633, 631, 697, 770, 852, 941, 1040, 1209, 1336, 1477], 1805, 70),
  euro: row([979.8, 903.1, 832.5, 767.4, 707.4, 652.0, 601.0, 554.0, 510.7, 470.8], 1062.9, 100),
  modat: row([637.5, 787.5, 937.5, 1087.5, 1237.5, 1387.5, 1537.5, 1687.5, 1837.5, 1987.5], 487.5, 40),
});
export const SELCALL_IDS = Object.freeze(Object.keys(SELCALL_TABLES));
