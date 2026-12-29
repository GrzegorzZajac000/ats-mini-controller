// App code (not a port).
// Follows: Cospas-Sarsat C/S T.001 Issue 4 Rev. 1, Annex B: the two
// shortened BCH codes of the 406 MHz message. BCH-1 is (82,61) over bits
// 25-106, generator g(X) = m1 m3 m5 = 1001101101100111100011, three errors.
// BCH-2 is (38,26) over bits 107-144 (26 data bits, 12 check bits), generator
// 1010100111001, two errors. (Not "BCH(26,14)": the standard
// gives 38/26/12, and the generator's degree is 12.)
// Decoding is syndrome table lookup: the shortened codes keep the minimum
// distance (7 and 5), so every pattern of up to t errors has a syndrome of
// its own. The tables are built on first use.

function makeCode(generator, n, tMax) {
  const deg = generator.length - 1;
  let g = 0;
  for (const b of generator) g = (g * 2) + b;
  const top = 2 ** deg;
  // pos[i] = X^(n-1-i) mod g: the syndrome of a single error at codeword bit i.
  const pos = new Int32Array(n);
  let r = 1;
  for (let p = 0; p < n; p++) {
    pos[n - 1 - p] = r;
    r *= 2;
    if (r >= top) r ^= g;
  }
  let table = null;

  function build() {
    const map = new Map();
    const put = (syn, key) => { if (!map.has(syn)) map.set(syn, key); };
    for (let i = 0; i < n; i++) {
      put(pos[i], 1 | (i << 2));
      if (tMax < 2) continue;
      for (let j = i + 1; j < n; j++) {
        put(pos[i] ^ pos[j], 2 | (i << 2) | (j << 9));
        if (tMax < 3) continue;
        for (let k = j + 1; k < n; k++) put(pos[i] ^ pos[j] ^ pos[k], 3 | (i << 2) | (j << 9) | (k << 16));
      }
    }
    return map;
  }

  return function decode(bits) {
    const ok = bits && typeof bits.length === 'number' && bits.length === n;
    if (!ok) return { ok: false, corrected: 0, data: Uint8Array.from(Array.from(bits?.length ? bits : [], v => (v ? 1 : 0))) };
    const data = new Uint8Array(n);
    let syn = 0;
    for (let i = 0; i < n; i++) {
      const v = bits[i];
      if (v !== 0 && v !== 1) return { ok: false, corrected: 0, data: Uint8Array.from(Array.from(bits, x => (x ? 1 : 0))) };
      data[i] = v;
      if (v) syn ^= pos[i];
    }
    if (syn === 0) return { ok: true, corrected: 0, data };
    table ??= build();
    const key = table.get(syn);
    if (key === undefined) return { ok: false, corrected: 0, data };
    const count = key & 3;
    data[(key >> 2) & 127] ^= 1;
    if (count > 1) data[(key >> 9) & 127] ^= 1;
    if (count > 2) data[(key >> 16) & 127] ^= 1;
    return { ok: true, corrected: count, data };
  };
}

const G1 = [1, 0, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 0, 1, 1, 1, 1, 0, 0, 0, 1, 1];
const G2 = [1, 0, 1, 0, 1, 0, 0, 1, 1, 1, 0, 0, 1];

/** BCH-1: 82 bits (frame bits 25-106) → { ok, corrected, data }, data = the 82 bits after correction (as given when not ok). */
export const bch1 = makeCode(G1, 82, 3);
/** BCH-2: 38 bits (frame bits 107-144; 26 data + 12 check) → { ok, corrected, data }. */
export const bch2 = makeCode(G2, 38, 2);
