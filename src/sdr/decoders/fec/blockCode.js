// App code (not a port).
// Systematic binary block codes decoded by syndrome table lookup (Lin &
// Costello, "Error Control Coding", 2nd ed., ch. 3–4: the generator and
// parity-check matrices, the syndrome, standard-array decoding of the error
// patterns of weight <= t). Protocol-free: the caller owns the matrix.
//
// Conventions ("BO-1"):
// - A word of n bits is held as an integer whose MSB (bit n − 1) is codeword
//   bit 0, the first bit sent; data of k bits likewise, MSB first. As bit
//   arrays (Uint8Array / Array of 0/1) index 0 is that first bit, so index i
//   is integer bit n − 1 − i. n <= 30.
// - `generator` holds k rows, row j (j = 0 the top row) the matrix row read
//   left to right as a binary number. The code must be systematic:
//   row j = (1 << (n − 1 − j)) | parity row, so codeword = data << (n − k) | parity.
// - `radius` is the largest error weight the decoder corrects; every pattern
//   of weight <= radius must have its own syndrome (the constructor throws
//   if the code cannot correct that many).
// - encode / decode take and return the same form they are given: integers
//   or bit arrays.
// - decode() reports `ok` for every accepted word, miscorrections included:
//   a code at its radius + 1 may land on another codeword. Where a CRC or
//   checksum follows, that check is the judge. An
//   uncorrectable (detected) word is { ok: false, corrected: 0 }.

const MAX_N = 30;
const MAX_SYNDROME_BITS = 20;

const popcount = v => {
  let c = 0;
  for (let x = v >>> 0; x; x &= x - 1) c++;
  return c;
};

/**
 * @param {{ n: number, k: number, generator: ArrayLike<number>, radius: number }} options
 * @returns {{ n: number, k: number, radius: number,
 *   encode(data: number | ArrayLike<number>): number | Uint8Array,
 *   decode(word: number | ArrayLike<number>): { ok: boolean, data: number | Uint8Array, word: number | Uint8Array, corrected: number } }}
 */
export function createBlockCode({ n, k, generator, radius } = {}) {
  if (!Number.isInteger(n) || n < 2 || n > MAX_N) throw new Error(`blockCode: n must be 2..${MAX_N}`);
  if (!Number.isInteger(k) || k < 1 || k >= n) throw new Error('blockCode: k must be 1..n−1');
  if (n - k > MAX_SYNDROME_BITS) throw new Error('blockCode: n − k too large for a syndrome table');
  if (!generator || generator.length !== k) throw new Error(`blockCode: generator needs ${k} rows`);
  if (!Number.isInteger(radius) || radius < 0 || radius > n) throw new Error('blockCode: radius must be a non-negative integer');
  const r = n - k;
  const parityMask = (1 << r) - 1;
  const rows = new Uint32Array(k);
  for (let j = 0; j < k; j++) {
    const row = generator[j] >>> 0;
    if (!Number.isInteger(generator[j]) || row >= 2 ** n) throw new Error('blockCode: a generator row is wider than n bits');
    if (row >>> r !== 1 << (k - 1 - j)) throw new Error(`blockCode: generator row ${j} is not systematic`);
    rows[j] = row;
  }

  /** parity (r bits) of k data bits: XOR of the parity parts of the rows whose data bit is set. */
  const parityOf = data => {
    let p = 0;
    for (let j = 0; j < k; j++) if ((data >>> (k - 1 - j)) & 1) p ^= rows[j] & parityMask;
    return p;
  };
  const encodeInt = data => ((data << r) | parityOf(data)) >>> 0;
  const syndrome = word => (parityOf(word >>> r) ^ (word & parityMask)) >>> 0;

  // syndrome -> error pattern of weight <= radius (-1 = none).
  const table = new Int32Array(1 << r).fill(-1);
  table[0] = 0;
  const enumerate = (e, w, from) => {
    if (w === 0) return;
    for (let i = from; i < n; i++) {
      const pattern = (e | (1 << i)) >>> 0;
      const s = syndrome(pattern);
      if (table[s] !== -1) throw new Error('blockCode: radius is larger than this code corrects');
      table[s] = pattern;
      enumerate(pattern, w - 1, i + 1);
    }
  };
  enumerate(0, radius, 0);

  const asBits = (v, width) => Uint8Array.from({ length: width }, (_, i) => (v >>> (width - 1 - i)) & 1);
  const toInt = (bits, width, what) => {
    if (bits.length !== width) throw new Error(`blockCode: ${what} is ${width} bits`);
    let v = 0;
    for (let i = 0; i < width; i++) v = (v << 1) | (bits[i] & 1);
    return v >>> 0;
  };
  const isInt = v => typeof v === 'number';

  return Object.freeze({
    n,
    k,
    radius,
    encode(data) {
      if (isInt(data)) {
        if (!Number.isInteger(data) || data < 0 || data >= 2 ** k) throw new Error(`blockCode: data is ${k} bits`);
        return encodeInt(data);
      }
      return asBits(encodeInt(toInt(data, k, 'data')), n);
    },
    decode(word) {
      const asInt = isInt(word);
      let w;
      if (asInt) {
        if (!Number.isInteger(word) || word < 0 || word >= 2 ** n) throw new Error(`blockCode: a word is ${n} bits`);
        w = word >>> 0;
      } else w = toInt(word, n, 'a word');
      const s = syndrome(w);
      let ok = true;
      let corrected = 0;
      let out = w;
      if (s !== 0) {
        const e = table[s];
        if (e === -1) ok = false;
        else {
          out = (w ^ e) >>> 0;
          corrected = popcount(e);
        }
      }
      const data = out >>> r;
      return { ok, data: asInt ? data : asBits(data, k), word: asInt ? out : asBits(out, n), corrected };
    },
  });
}
