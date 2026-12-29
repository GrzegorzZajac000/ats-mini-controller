// Baudot / ITA2 5-bit code tables (US-TTY figures variant, as used in
// amateur RTTY). Pure data — no browser deps. Shared by the RTTY decoder
// and the test-signal generator.

export const LTRS_SHIFT = 0x1f; // 11111 — switch to letters case
export const FIGS_SHIFT = 0x1b; // 11011 — switch to figures case

// Index = 5-bit code value. '\0' entries are non-printing.
export const LETTERS = [
  '\0', 'E', '\n', 'A', ' ', 'S', 'I', 'U',
  '\r', 'D', 'R', 'J', 'N', 'F', 'C', 'K',
  'T', 'Z', 'L', 'W', 'H', 'Y', 'P', 'Q',
  'O', 'B', 'G', '\0', 'M', 'X', 'V', '\0',
];

export const FIGURES = [
  '\0', '3', '\n', '-', ' ', "'", '8', '7',
  '\r', '$', '4', '\x07', ',', '!', ':', '(',
  '5', '"', ')', '2', '#', '6', '0', '1',
  '9', '?', '&', '\0', '.', '/', ';', '\0',
];

/**
 * Build the reverse map: char -> {code, figs} for the encoder.
 * Prefers the letters table when a char appears in both (space, CR, LF).
 */
export function charToItaCode(ch) {
  const upper = ch.toUpperCase();
  const li = LETTERS.indexOf(upper);
  if (li > 0 && LETTERS[li] !== '\0') return { code: li, figs: false };
  const fi = FIGURES.indexOf(upper);
  if (fi > 0 && FIGURES[fi] !== '\0') return { code: fi, figs: true };
  return null;
}
