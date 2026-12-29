// App code (not a port).
// A two-dimensional product code over a bit matrix, decoded by alternating
// column and row passes (Elias 1954; Lin & Costello, "Error Control
// Coding", 2nd ed., ch. 4–5 on product codes). Protocol-free: the caller
// supplies the row code, the column code, the info cells and the
// transmission order.
//
// Conventions:
// - The matrix has `rows` × `cols` cells, cell (r, c) = r·cols + c. Every
//   row is a codeword of `rowCode` (n = cols), every column a codeword of
//   `colCode` (n = rows), both from fec/blockCode.js. Info bits sit at
//   `infoCells` (cell indices, in message order: infoCells[0] is info bit 0,
//   the first of the message); every other cell is zero before encoding
//   (reserved bits).
// - Encoding: the rows 0 … colCode.k − 1 are completed with rowCode's
//   parity (their first rowCode.k cells are the row's info), then every
//   column is completed with colCode's parity. A row below colCode.k is
//   then a rowCode word too whenever the row code is linear (a product code).
// - `order[p]` is the matrix cell sent at transmit position p, or −1 for a
//   transmitted bit that is not part of the matrix (the BPTC's extra
//   reserved bit R(3)); encode() writes 0 there and decode() ignores it.
// - decode() corrects every column with colCode, then every row with
//   rowCode, and repeats up to `rounds` (default 3) times until all column
//   and row syndromes are zero. ok = all zero at the end; `corrected` = the
//   bits flipped. A word the iteration drives into a wrong codeword is
//   still ok: the CRC or Reed–Solomon check that follows is the judge
//   (from 4 errors on the result can be wrong).

/**
 * @param {{ rows: number, cols: number, rowCode: object, colCode: object, infoCells: number[], order: ArrayLike<number>, rounds?: number }} options
 */
export function createBptc({ rows, cols, rowCode, colCode, infoCells, order, rounds = 3 } = {}) {
  if (!Number.isInteger(rows) || rows < 2 || !Number.isInteger(cols) || cols < 2) throw new Error('bptc: rows and cols must be integers >= 2');
  if (!rowCode || rowCode.n !== cols) throw new Error('bptc: rowCode must be a block code with n = cols');
  if (!colCode || colCode.n !== rows) throw new Error('bptc: colCode must be a block code with n = rows');
  if (colCode.k > rows || rowCode.k > cols) throw new Error('bptc: code dimension exceeds the matrix');
  const cells = rows * cols;
  if (!Array.isArray(infoCells) && !ArrayBuffer.isView(infoCells)) throw new Error('bptc: infoCells must be a list of cell indices');
  const isInfo = new Uint8Array(cells);
  for (const c of infoCells) {
    if (!Number.isInteger(c) || c < 0 || c >= cells || isInfo[c]) throw new Error('bptc: infoCells must be distinct cell indices');
    isInfo[c] = 1;
  }
  // Info and reserved cells must lie where the encoder reads them: the first
  // rowCode.k columns of the first colCode.k rows (the rest is parity).
  for (const c of infoCells) if (Math.floor(c / cols) >= colCode.k || c % cols >= rowCode.k) throw new Error('bptc: infoCells must lie in the code\'s information cells');
  const txLength = order.length;
  const cellOfTx = new Int16Array(txLength);
  const seen = new Uint8Array(cells);
  for (let p = 0; p < txLength; p++) {
    const c = order[p];
    if (!Number.isInteger(c) || c < -1 || c >= cells) throw new Error('bptc: order holds a cell index or −1');
    if (c >= 0) {
      if (seen[c]) throw new Error('bptc: order sends a cell twice');
      seen[c] = 1;
    }
    cellOfTx[p] = c;
  }
  for (let c = 0; c < cells; c++) if (!seen[c]) throw new Error('bptc: order must send every cell');
  if (!Number.isInteger(rounds) || rounds < 1) throw new Error('bptc: rounds must be >= 1');
  const infoLength = infoCells.length;

  const m = new Uint8Array(cells);
  const line = Math.max(rows, cols);
  const scratch = new Uint8Array(line);

  const rowWord = r => {
    for (let c = 0; c < cols; c++) scratch[c] = m[r * cols + c];
    return scratch.subarray(0, cols);
  };
  const columnWord = c => {
    for (let r = 0; r < rows; r++) scratch[r] = m[r * cols + c];
    return scratch.subarray(0, rows);
  };
  const isCodeword = r => r.ok && r.corrected === 0;
  const clean = () => {
    for (let r = 0; r < rows; r++) if (!isCodeword(rowCode.decode(rowWord(r)))) return false;
    for (let c = 0; c < cols; c++) if (!isCodeword(colCode.decode(columnWord(c)))) return false;
    return true;
  };

  return Object.freeze({
    infoLength,
    length: txLength,
    /** The matrix cell sent at transmit position p, or −1 (the extra reserved bit). */
    cellOf: p => cellOfTx[p],
    encode(info) {
      if (info.length !== infoLength) throw new Error(`bptc: info is ${infoLength} bits`);
      m.fill(0);
      for (let i = 0; i < infoLength; i++) m[infoCells[i]] = info[i] & 1;
      for (let r = 0; r < colCode.k; r++) {
        const word = rowCode.encode(m.subarray(r * cols, r * cols + rowCode.k));
        for (let c = rowCode.k; c < cols; c++) m[r * cols + c] = word[c];
      }
      for (let c = 0; c < cols; c++) {
        const word = colCode.encode(Uint8Array.from({ length: colCode.k }, (_, r) => m[r * cols + c]));
        for (let r = colCode.k; r < rows; r++) m[r * cols + c] = word[r];
      }
      const tx = new Uint8Array(txLength);
      for (let p = 0; p < txLength; p++) if (cellOfTx[p] >= 0) tx[p] = m[cellOfTx[p]];
      return tx;
    },
    decode(tx) {
      if (tx.length !== txLength) throw new Error(`bptc: a word is ${txLength} bits`);
      for (let p = 0; p < txLength; p++) if (cellOfTx[p] >= 0) m[cellOfTx[p]] = tx[p] & 1;
      let corrected = 0;
      for (let round = 0; round < rounds; round++) {
        let touched = 0;
        for (let c = 0; c < cols; c++) {
          const r = colCode.decode(columnWord(c));
          if (r.ok && r.corrected) {
            for (let i = 0; i < rows; i++) m[i * cols + c] = r.word[i];
            touched += r.corrected;
          }
        }
        for (let rIdx = 0; rIdx < rows; rIdx++) {
          const r = rowCode.decode(rowWord(rIdx));
          if (r.ok && r.corrected) {
            for (let i = 0; i < cols; i++) m[rIdx * cols + i] = r.word[i];
            touched += r.corrected;
          }
        }
        corrected += touched;
        if (touched === 0) break;
      }
      const ok = clean();
      const info = new Uint8Array(infoLength);
      for (let i = 0; i < infoLength; i++) info[i] = m[infoCells[i]];
      return { ok, info, corrected };
    },
  });
}
