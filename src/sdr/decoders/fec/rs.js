// App code (not a port).
// Reed–Solomon decoding over GF(2^8) (Lin & Costello, "Error Control
// Coding", 2nd ed., ch. 7: syndromes, the Berlekamp–Massey algorithm,
// Chien search and Forney's formula); the DAB+ code is ETSI TS 102 563's
// RS(120,110), shortened from RS(255,245), field polynomial
// x^8 + x^4 + x^3 + x^2 + 1 (0x11d), roots α^0 … α^9.
//
// Conventions:
// - `gfPoly` is the field polynomial (primitive, degree 8; α = 2),
//   `fcr` the first consecutive root and `prim` the step between roots:
//   g(x) = Π_{i < n−k} (x − α^(prim·(fcr+i))).
// - A codeword is n − shorten bytes, bytes[0] the highest-degree
//   coefficient (the first sent), the n − k parity bytes last. A code
//   with n < 255 is itself shortened: { n: 120, k: 110 } and
//   { n: 255, k: 245, shorten: 135 } are the same code.
// - decode(bytes) corrects in place and returns { ok, corrected }. It
//   never throws on bad data: an uncorrectable word comes back
//   { ok: false, corrected: 0 } and untouched.

const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));

/**
 * @param {{ n: number, k: number, gfPoly?: number, fcr?: number, prim?: number, shorten?: number }} options
 * @returns {{ length: number, parity: number, decode(bytes: Uint8Array): { ok: boolean, corrected: number } }}
 */
export function createRs({ n, k, gfPoly = 0x11d, fcr = 0, prim = 1, shorten = 0 } = {}) {
  if (!Number.isInteger(n) || n < 2 || n > 255) throw new Error('rs: n must be 2..255');
  if (!Number.isInteger(k) || k < 1 || k >= n) throw new Error('rs: k must be 1..n−1');
  if (!Number.isInteger(shorten) || shorten < 0 || shorten >= k) throw new Error('rs: shorten must be 0..k−1');
  if (!Number.isInteger(fcr) || fcr < 0 || fcr > 254) throw new Error('rs: fcr must be 0..254');
  if (!Number.isInteger(prim) || prim < 1 || prim > 254 || gcd(prim, 255) !== 1) throw new Error('rs: prim must be coprime with 255');
  if (!Number.isInteger(gfPoly) || gfPoly < 0x100 || gfPoly > 0x1ff) throw new Error('rs: gfPoly must have degree 8');
  // Tables: exp doubled so a sum of two logs needs no modulo.
  const exp = new Uint8Array(512);
  const log = new Int16Array(256).fill(-1);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    if (log[x] !== -1) throw new Error('rs: gfPoly is not primitive');
    exp[i] = x;
    log[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= gfPoly;
  }
  for (let i = 255; i < 512; i++) exp[i] = exp[i - 255];
  const mul = (a, b) => (a === 0 || b === 0 ? 0 : exp[log[a] + log[b]]);
  const inv = a => exp[255 - log[a]];

  const len = n - shorten;
  const nroots = n - k;
  const roots = new Uint8Array(nroots);
  for (let i = 0; i < nroots; i++) roots[i] = exp[(prim * (fcr + i)) % 255];
  const synd = new Uint8Array(nroots);
  const lambda = new Uint8Array(nroots + 1);
  const prev = new Uint8Array(nroots + 1);
  const temp = new Uint8Array(nroots + 1);
  const omega = new Uint8Array(nroots);
  const errPos = new Int16Array(nroots);
  const errVal = new Uint8Array(nroots);

  /** Λ or Ω at a point: Σ c_i v^i (Horner from the top). */
  const evalAt = (poly, deg, v) => {
    let r = 0;
    for (let i = deg; i >= 0; i--) r = mul(r, v) ^ poly[i];
    return r;
  };

  function decode(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length !== len) throw new Error(`rs: a word is ${len} bytes`);
    // Syndromes S_i = r(root_i), bytes[0] the highest power.
    let any = 0;
    for (let i = 0; i < nroots; i++) {
      const root = roots[i];
      let s = 0;
      if (root === 1) for (let j = 0; j < len; j++) s ^= bytes[j];
      else {
        const lr = log[root];
        for (let j = 0; j < len; j++) s = (s === 0 ? 0 : exp[log[s] + lr]) ^ bytes[j];
      }
      synd[i] = s;
      any |= s;
    }
    if (any === 0) return { ok: true, corrected: 0 };
    // Berlekamp–Massey: the shortest Λ(x) with Λ(0) = 1 generating S.
    lambda.fill(0);
    prev.fill(0);
    lambda[0] = 1;
    prev[0] = 1;
    let L = 0;
    let m = 1;
    let b = 1;
    for (let r = 0; r < nroots; r++) {
      let d = synd[r];
      for (let i = 1; i <= L; i++) d ^= mul(lambda[i], synd[r - i]);
      if (d === 0) {
        m += 1;
        continue;
      }
      const coef = mul(d, inv(b));
      if (2 * L <= r) {
        temp.set(lambda);
        for (let i = m; i <= nroots; i++) lambda[i] ^= mul(coef, prev[i - m]);
        L = r + 1 - L;
        prev.set(temp);
        b = d;
        m = 1;
      } else {
        for (let i = m; i <= nroots; i++) lambda[i] ^= mul(coef, prev[i - m]);
        m += 1;
      }
    }
    let deg = nroots;
    while (deg > 0 && lambda[deg] === 0) deg -= 1;
    if (deg !== L || 2 * L > nroots) return { ok: false, corrected: 0 };
    // Chien search over the word's positions only (a root in a shortened
    // position is a failure): byte j is the coefficient of x^e, e = len−1−j,
    // whose locator is X = α^(prim·e); an error there makes Λ(X^−1) = 0.
    // A degree-L polynomial has at most L roots, so the search stops there.
    let found = 0;
    for (let j = 0; j < len && found < L; j++) {
      const e = len - 1 - j;
      const xInv = exp[(255 - ((prim * e) % 255)) % 255];
      if (evalAt(lambda, deg, xInv) === 0) errPos[found++] = j;
    }
    if (found !== L) return { ok: false, corrected: 0 };
    // Ω(x) = S(x)·Λ(x) mod x^(n−k); Forney: Y = X^(1−fcr) Ω(X^−1) / Λ'(X^−1).
    for (let i = 0; i < nroots; i++) {
      let s = 0;
      for (let j = 0; j <= Math.min(i, deg); j++) s ^= mul(synd[i - j], lambda[j]);
      omega[i] = s;
    }
    for (let l = 0; l < found; l++) {
      const e = len - 1 - errPos[l];
      const pe = (prim * e) % 255;
      const xInv = exp[(255 - pe) % 255];
      // Λ'(x): only the odd terms survive in characteristic 2.
      let den = 0;
      for (let i = 1; i <= deg; i += 2) den ^= mul(lambda[i], exp[(log[xInv] * (i - 1)) % 255]);
      if (den === 0) return { ok: false, corrected: 0 };
      const num = evalAt(omega, nroots - 1, xInv);
      const xPow = exp[(((pe * (1 - fcr)) % 255) + 255) % 255];
      errVal[l] = mul(mul(num, xPow), inv(den));
      if (errVal[l] === 0) return { ok: false, corrected: 0 };
    }
    for (let l = 0; l < found; l++) bytes[errPos[l]] ^= errVal[l];
    return { ok: true, corrected: found };
  }

  return { length: len, parity: nroots, decode };
}
