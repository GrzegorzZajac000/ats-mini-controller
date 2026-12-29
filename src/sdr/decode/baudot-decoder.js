// App code, first written in the author's webusb_rtlsdr prototype
// (unpublished). TypeScript types became JSDoc.

/**
 * @typedef {Object} BaudotDecoderOptions
 * @property {boolean|undefined} usos
 */

const BAUDOT_LETTERS = {
  0b00000: '\0',
  0b00001: 'E',
  0b00010: '\n',
  0b00011: 'A',
  0b00100: ' ',
  0b00101: 'S',
  0b00110: 'I',
  0b00111: 'U',
  0b01000: '\r',
  0b01001: 'D',
  0b01010: 'R',
  0b01011: 'J',
  0b01100: 'N',
  0b01101: 'F',
  0b01110: 'C',
  0b01111: 'K',
  0b10000: 'T',
  0b10001: 'Z',
  0b10010: 'L',
  0b10011: 'W',
  0b10100: 'H',
  0b10101: 'Y',
  0b10110: 'P',
  0b10111: 'Q',
  0b11000: 'O',
  0b11001: 'B',
  0b11010: 'G',
  0b11011: 'FIGS',
  0b11100: 'M',
  0b11101: 'X',
  0b11110: 'V',
  0b11111: 'LTRS',
};

const BAUDOT_FIGURES = {
  0b00000: '\0',
  0b00001: '3',
  0b00010: '\n',
  0b00011: '-',
  0b00100: ' ',
  0b00101: '\'',
  0b00110: '8',
  0b00111: '7',
  0b01000: '\r',
  0b01001: '$',
  0b01010: '4',
  0b01011: '\x07',
  0b01100: ',',
  0b01101: '!',
  0b01110: ':',
  0b01111: '(',
  0b10000: '5',
  0b10001: '"',
  0b10010: ')',
  0b10011: '2',
  0b10100: '#',
  0b10101: '6',
  0b10110: '0',
  0b10111: '1',
  0b11000: '9',
  0b11001: '?',
  0b11010: '&',
  0b11011: 'FIGS',
  0b11100: '.',
  0b11101: '/',
  0b11110: ';',
  0b11111: 'LTRS',
};

const LTRS_CODE = 0b11111;
const FIGS_CODE = 0b11011;
const SPACE_CODE = 0b00100;

export class BaudotDecoder {
  constructor(options) {
    this.isLettersShift = true;
    this.decodedText = '';
    this.maxTextLength = 4096;
    // Unshift-on-space: drop back to letters after every space so a corrupted
    // FIGS code garbles at most one word instead of everything until the next
    // LTRS.
    this.usos = options?.usos ?? false;
  }

  decode(code) {
    code = code & 0b11111;

    if (code === LTRS_CODE) {
      this.isLettersShift = true;
      return '';
    }

    if (code === FIGS_CODE) {
      this.isLettersShift = false;
      return '';
    }

    let char;

    if (this.isLettersShift) {
      char = BAUDOT_LETTERS[code] || '';
    } else {
      char = BAUDOT_FIGURES[code] || '';
    }

    if (char === 'FIGS' || char === 'LTRS') {
      return '';
    }

    if (char && char !== '\0') {
      this.decodedText += char;

      if (this.decodedText.length > this.maxTextLength) {
        this.decodedText = this.decodedText.slice(-this.maxTextLength / 2);
      }
    }

    if (this.usos && code === SPACE_CODE) {
      this.isLettersShift = true;
    }

    return char;
  }

  decodeStream(bits) {
    let result = '';
    let bitBuffer = 0;
    let bitCount = 0;
    let inCharacter = false;
    let startBitSeen = false;

    for (const bit of bits) {
      if (!inCharacter) {
        if (bit === 0 && !startBitSeen) {
          startBitSeen = true;
          inCharacter = true;
          bitBuffer = 0;
          bitCount = 0;
        }
      } else {
        if (bitCount < 5) {
          bitBuffer = (bitBuffer >> 1) | ((bit ? 1 : 0) << 4);
          bitCount++;
        } else {
          if (bit === 1) {
            result += this.decode(bitBuffer);
          }

          inCharacter = false;
          startBitSeen = false;
        }
      }
    }

    return result;
  }

  getDecodedText() {
    return this.decodedText;
  }

  clearText() {
    this.decodedText = '';
  }

  isLetters() {
    return this.isLettersShift;
  }

  setShift(letters) {
    this.isLettersShift = letters;
  }

  reset() {
    this.isLettersShift = true;
    this.decodedText = '';
  }
}
