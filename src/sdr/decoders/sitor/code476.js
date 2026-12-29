// App code (not a port).
// Written from ITU-R M.625-4 Tables 1 and 2 (= ITU-R M.476-5 Tables 1, 2).
//
// The 7-unit error-detecting code. Bit position 1 is transmitted first;
// B (the higher frequency) = 0, Y (the lower) = 1 (M.625-4 Table 1, notes
// 2 and 3). A code word here is the 7 bits shifted in as received, so bit
// position 1 is the most significant of the 7. Every valid signal has
// four B and three Y (the 4B/3Y check): exactly three ones.

/** Builds a code word from the table's notation, e.g. 'BBBYYYB'. */
export function codeOf(units) {
  let w = 0;
  for (const u of units) w = (w << 1) | (u === 'Y' ? 1 : 0);
  return w;
}

// Table 2, service information signals (mode B names).
export const ALPHA = codeOf('BBBBYYY'); // phasing signal 1, idle signal α
export const BETA = codeOf('BBYYBBY'); // idle signal β
export const RQ = codeOf('YBBYYBB'); // phasing signal 2 (signal repetition)

// Table 1, traffic information signals: combination 1–26 letters, then
// 27 CR, 28 LF, 29 letter shift, 30 figure shift, 31 space, 32 no information.
const TRAFFIC = [
  'BBBYYYB', 'YBYYBBB', 'BYBBBYY', 'BBYYBYB', 'YBBYBYB', 'BBYBBYY', 'BYBYBBY', 'BYYBYBB', 'BYBBYYB',
  'BBBYBYY', 'YBBBBYY', 'BYBYYBB', 'BYYBBBY', 'BYYBBYB', 'BYYYBBB', 'BYBBYBY', 'YBBBYBY', 'BYBYBYB',
  'BBYBYYB', 'YYBYBBB', 'YBBBYYB', 'YYBBBBY', 'BBBYYBY', 'YBYBBBY', 'BBYBYBY', 'BBYYYBB',
  'YYYBBBB', 'YYBBYBB', 'YBYBBYB', 'YBBYBBY', 'YYBBBYB', 'YBYBYBB',
];
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
// Figure case of combinations 1–26 (Table 1). '' = no printed character:
// D is "who are you" (a control), J the audible signal, F G H are
// unassigned (Table 1 note 5); nothing is printed for them.
const FIGURES = ['-', '?', ':', '', '3', '', '', '', '8', '', '(', ')', '.', ',', '9', '0', '1', '4', "'", '5', '7', '=', '2', '/', '6', '+'];

export const CR = codeOf(TRAFFIC[26]);
export const LF = codeOf(TRAFFIC[27]);
export const LTRS = codeOf(TRAFFIC[28]);
export const FIGS = codeOf(TRAFFIC[29]);
export const SPACE = codeOf(TRAFFIC[30]);
export const NO_INFO = codeOf(TRAFFIC[31]);

/** The error symbol shown for a character neither copy delivered. */
export const ERROR_CHAR = '_';

// code → combination number − 1 (0..31), or −1.
const INDEX = new Int8Array(128).fill(-1);
TRAFFIC.forEach((u, i) => {
  INDEX[codeOf(u)] = i;
});

/** True for a signal that passes the 4B/3Y check (three ones). */
export function isValid(w) {
  let n = w & 0x7f;
  n -= (n >> 1) & 0x55;
  n = (n & 0x33) + ((n >> 2) & 0x33);
  return ((n + (n >> 4)) & 0x0f) === 3 && w >= 0 && w < 128;
}

/** True for one of the 32 traffic information signals. */
export const isTraffic = w => w >= 0 && w < 128 && INDEX[w] >= 0;

/**
 * The ITA2 letter/figure case state over traffic signals (M.476-5 §1.3:
 * the line side is ITA2). push(code) returns the printed text ('' for a
 * shift, an idle or no-information signal); ERROR (−1) prints ERROR_CHAR.
 */
export function createIta2() {
  let figures = false;
  return {
    reset() {
      figures = false;
    },
    get figures() {
      return figures;
    },
    push(w) {
      if (w < 0) return ERROR_CHAR;
      const i = INDEX[w] ?? -1;
      if (i < 0) return '';
      if (i < 26) return figures ? FIGURES[i] : LETTERS[i];
      switch (i) {
        case 26: return '\r';
        case 27: return '\n';
        case 28: figures = false; return '';
        case 29: figures = true; return '';
        case 30: return ' ';
        default: return '';
      }
    },
  };
}
