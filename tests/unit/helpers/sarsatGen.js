// App code (not a port).
// First-generation 406 MHz distress beacon bursts for the tests. Built independently from
// public sources: Cospas-Sarsat C/S T.001 Issue 4 Rev. 1 (modulation §2.3, burst §2.2,
// message layout §3.1, Annex A protocols, Annex B BCH codes) and C/S G.005
// §3.2.3 (the 15 hex ID). Own BCH encoders, own message builder; imports
// nothing from src/sdr/decoders.
//
// Choices the record leaves open (the decoder must read the same, or the
// record has to be settled by a real beacon):
//   - biphase-L level: a "1" is (+1.1 rad, then -1.1 rad), a "0" the reverse
//     (`invert: true` swaps them);
//   - N/S and E/W flags: 0 = north / east, 1 = south / west;
//   - PDF-2 offset sign: 1 = plus (north / east of the PDF-1 position);
//   - user-location position (long user protocols): bit 108 N/S, 109-115
//     degrees, 116-119 minutes in 4-minute steps; bit 120 E/W, 121-128
//     degrees, 129-132 minutes in 4-minute steps; bit 107 zero.
//   - location protocols 1101 (RLS) and 1001 (ELT(DT)) use the standard
//     location layout here, T.001 gives them variants the record does not list.

export const SARSAT_RATE_HZ = 120_000;
export const SARSAT_CENTRE_HZ = 406_050_000;
export const BIT_RATE = 400;
const TWO_PI = 2 * Math.PI;

/* ---- BCH ---- */

// Generator polynomials, MSB first (record: Annex B).
const G1 = '1001101101100111100011'; // degree 21, BCH(82,61)
const G2 = '1010100111001'; // degree 12, BCH(38,26)

function remainder(dataBits, genStr) {
  const g = [...genStr].map(Number);
  const deg = g.length - 1;
  const reg = [...dataBits, ...new Array(deg).fill(0)];
  for (let i = 0; i < dataBits.length; i++) {
    if (reg[i]) for (let j = 0; j <= deg; j++) reg[i + j] ^= g[j];
  }
  return reg.slice(dataBits.length);
}
/** 21 check bits for the 61 data bits (bits 25-85). */
export function bch1Check(data61) { return remainder(data61, G1); }
/** 12 check bits for the 26 data bits (bits 107-132). */
export function bch2Check(data26) { return remainder(data26, G2); }
/** true when a full word (data then check) is a codeword of the code. */
export function isCodeword(word, which) {
  const r = remainder(word, which === 1 ? G1 : G2);
  return r.every(b => b === 0);
}

/* ---- message ---- */

const USER_CODES = { 'user-orbitography': '000', 'user-aviation': '001', 'user-maritime': '010', 'user-serial': '011', 'user-national': '100', 'user-reserved': '101', 'user-radio-callsign': '110', 'user-test': '111' };
const LOC_CODES = {
  'loc-spare': '0000', 'loc-epirb-mmsi': '0010', 'loc-elt-24bit': '0011', 'loc-elt-serial': '0100', 'loc-elt-operator': '0101', 'loc-epirb-serial': '0110', 'loc-plb-serial': '0111',
  'loc-national-elt': '1000', 'loc-elt-dt': '1001', 'loc-national-epirb': '1010', 'loc-national-plb': '1011', 'loc-ship-security': '1100', 'loc-rls': '1101', 'loc-test': '1110', 'loc-national-test': '1111',
};
export const SARSAT_PROTOCOLS = Object.freeze([...Object.keys(USER_CODES), ...Object.keys(LOC_CODES)]);
const SERIAL_TYPES = { elt: '000', eltOperator: '001', epirbFloat: '010', elt24: '011', epirbNonFloat: '100', plb: '110' };
/** What the record fixes about the beacon type per protocol (null: the record does not say). */
const LOC_TYPE = {
  'loc-epirb-mmsi': 'epirb', 'loc-elt-24bit': 'elt', 'loc-elt-serial': 'elt', 'loc-elt-operator': 'elt', 'loc-epirb-serial': 'epirb', 'loc-plb-serial': 'plb',
  'loc-national-elt': 'elt', 'loc-elt-dt': 'elt', 'loc-national-epirb': 'epirb', 'loc-national-plb': 'plb',
};
const SERIAL_TYPE_OUT = { elt: 'elt', eltOperator: 'elt', epirbFloat: 'epirb', elt24: 'elt', epirbNonFloat: 'epirb', plb: 'plb' };

const toBits = (value, width) => {
  let v = BigInt(value);
  const out = new Array(width);
  for (let i = width - 1; i >= 0; i--) { out[i] = Number(v & 1n); v >>= 1n; }
  return out;
};
const str = s => [...s].map(Number);

/**
 * Builds one beacon frame (bits 1 ... 112 or 144; index 0 is bit 1).
 * @param {object} p
 * @param {string} p.protocol one of SARSAT_PROTOCOLS
 * @param {object} p.fields
 *   - mid (ITU MID, bits 27-36), default 261
 *   - id24 (location protocols: the 24 identification bits 41-64, BigInt/number)
 *   - position { lat, lon } in degrees (location protocols; PDF-1 keeps quarter degrees truncated toward zero,
 *     a long frame adds a 4-second PDF-2 offset); positionless frames carry the T.001 default
 *   - source (PDF-2 bit 111: 0 external, 1 internal), homing121 (PDF-2 bit 112), as 0 / 1
 *   - serialType (user-serial: elt | eltOperator | epirbFloat | elt24 | epirbNonFloat | plb), certFlag, serial20, national10, cert10,
 *     address24 + eltNumber6 (elt24)
 *   - idBits36 (user-maritime 40-75), beaconNumber6, aux2 (user-maritime 76-81, 84-85)
 *   - rest46 (the other user protocols: bits 40-85)
 *   - userLocation { lat, lon } (long user protocols, 4-minute steps)
 * @param {boolean} p.long 144 bits
 * @param {boolean} p.selfTest frame sync 011010000
 * @returns {{ bits: Uint8Array, hexId: string, truth: object }}
 */
export function buildMessage({ protocol, fields = {}, long = false, selfTest = false }) {
  const isUser = protocol in USER_CODES;
  if (!isUser && !(protocol in LOC_CODES)) throw new Error(`sarsatGen: unknown protocol ${protocol}`);
  const bits = new Array(long ? 144 : 112).fill(0);
  const put = (from, arr) => { arr.forEach((b, i) => { bits[from - 1 + i] = b; }); };
  put(1, new Array(15).fill(1));
  put(16, str(selfTest ? '011010000' : '000101111'));
  put(25, [long ? 1 : 0]);
  put(26, [isUser ? 1 : 0]);
  put(27, toBits(fields.mid ?? 261, 10));
  let beaconType = null;
  let position = null;
  let resolution = null;
  let test = protocol === 'user-test' || protocol === 'loc-test' || protocol === 'loc-national-test';
  if (isUser) {
    put(37, str(USER_CODES[protocol]));
    if (protocol === 'user-serial') {
      const type = fields.serialType ?? 'elt';
      put(40, str(SERIAL_TYPES[type]));
      put(43, [fields.certFlag ? 1 : 0]);
      if (type === 'elt24') {
        put(44, toBits(fields.address24 ?? 0, 24));
        put(68, toBits(fields.eltNumber6 ?? 0, 6));
      } else {
        put(44, toBits(fields.serial20 ?? 0, 20));
        put(64, toBits(fields.national10 ?? 0, 10));
        put(74, toBits(fields.cert10 ?? 0, 10));
      }
      beaconType = SERIAL_TYPE_OUT[type];
    } else if (protocol === 'user-maritime') {
      put(40, toBits(fields.idBits36 ?? 0, 36));
      put(76, toBits(fields.beaconNumber6 ?? 0, 6));
      put(84, toBits(fields.aux2 ?? 0, 2));
    } else {
      put(40, toBits(fields.rest46 ?? 0, 46));
    }
  } else {
    put(37, str(LOC_CODES[protocol]));
    put(41, toBits(fields.id24 ?? 0, 24));
    beaconType = LOC_TYPE[protocol] ?? 'other';
    const pos = fields.position;
    if (pos) {
      const qlat = Math.floor(Math.abs(pos.lat) * 4 + 1e-9);
      const qlon = Math.floor(Math.abs(pos.lon) * 4 + 1e-9);
      put(65, [pos.lat < 0 ? 1 : 0]);
      put(66, toBits(qlat, 9));
      put(75, [pos.lon < 0 ? 1 : 0]);
      put(76, toBits(qlon, 10));
      let lat = Math.sign(pos.lat || 1) * (qlat / 4);
      let lon = Math.sign(pos.lon || 1) * (qlon / 4);
      resolution = '15 min';
      if (long) {
        const remLat = pos.lat - lat; // signed degrees to add
        const remLon = pos.lon - lon;
        const off = rem => {
          const secs = Math.floor(Math.abs(rem) * 3600 / 4 + 1e-6) * 4; // whole 4-second steps, truncated
          return { plus: rem >= 0, min: Math.floor(secs / 60), sec: secs % 60 };
        };
        const a = off(remLat);
        const b = off(remLon);
        put(113, [a.plus ? 1 : 0]); put(114, toBits(a.min, 5)); put(119, toBits(a.sec / 4, 4));
        put(123, [b.plus ? 1 : 0]); put(124, toBits(b.min, 5)); put(129, toBits(b.sec / 4, 4));
        lat += (a.plus ? 1 : -1) * (a.min * 60 + a.sec) / 3600;
        lon += (b.plus ? 1 : -1) * (b.min * 60 + b.sec) / 3600;
        resolution = '4 s';
      }
      position = { lat, lon };
    } else {
      put(65, str('0111111111'));
      put(75, str('01111111111'));
    }
    if (long) {
      put(107, str('1101'));
      put(111, [fields.source ?? 0, fields.homing121 ?? 0]);
    }
  }
  if (long && isUser) {
    const ul = fields.userLocation;
    if (ul) {
      const dm = (v, degBits) => {
        const mag = Math.abs(v);
        const deg = Math.floor(mag + 1e-9);
        const min4 = Math.min(14, Math.floor(((mag - deg) * 60) / 4 + 1e-6));
        return { neg: v < 0 ? 1 : 0, deg: toBits(deg, degBits), min4: toBits(min4, 4), value: Math.sign(v || 1) * (deg + (min4 * 4) / 60) };
      };
      const la = dm(ul.lat, 7);
      const lo = dm(ul.lon, 8);
      put(108, [la.neg]); put(109, la.deg); put(116, la.min4);
      put(120, [lo.neg]); put(121, lo.deg); put(129, lo.min4);
      position = { lat: la.value, lon: lo.value };
      resolution = '4 min';
    } else {
      // The "no position" default of the user-location field is not in the record: all ones.
      put(108, new Array(25).fill(1));
    }
  }
  // Hex ID (G.005 §3.2.3): bits 26-85, the position of a location protocol set to its default.
  const idBits = bits.slice(25, 85);
  if (!isUser) {
    idBits.splice(65 - 26, 10, ...str('0111111111'));
    idBits.splice(75 - 26, 11, ...str('01111111111'));
  }
  let hexId = '';
  for (let i = 0; i < 60; i += 4) hexId += idBits.slice(i, i + 4).reduce((a, b) => a * 2 + b, 0).toString(16).toUpperCase();
  // Check bits.
  put(86, bch1Check(bits.slice(24, 85)));
  if (long) put(133, bch2Check(bits.slice(106, 132)));
  if (!long) put(107, [0, 0, 0, 0, 0, 0]);
  return {
    bits: Uint8Array.from(bits),
    hexId,
    truth: { protocol, beaconType, mid: fields.mid ?? 261, hexId, position, resolution, test, selfTest, long },
  };
}

/* ---- RF ---- */

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gaussOf = u => () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(TWO_PI * u());

/** Noise standard deviation per component for a unit-amplitude carrier at `cn0DbHz`. */
export const noiseSigma = (cn0DbHz, rateHz) => Math.sqrt((rateHz * 10 ** (-cn0DbHz / 10)) / 2);

/** A noise-only record: `seconds` at the density a unit carrier of `cn0DbHz` would sit in. */
export function noiseIq({ seconds = 60, rateHz = SARSAT_RATE_HZ, cn0DbHz = 35, seed = 1 } = {}) {
  const n = Math.round(seconds * rateHz);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const g = gaussOf(rng(seed));
  const s = noiseSigma(cn0DbHz, rateHz);
  for (let i = 0; i < n; i++) { I[i] = s * g(); Q[i] = s * g(); }
  return { I, Q, rateHz };
}

/**
 * The clean (noise-free) burst: 160 ms of unmodulated carrier, then the frame at 400 bit/s,
 * biphase-L, +-1.1 rad, 150 us edges (T.001 §2.2, §2.3). Written into I/Q starting at `atSample`.
 */
function writeBurst(I, Q, atSample, { bits, channelHz = SARSAT_CENTRE_HZ, offsetHz = 0, rateHz = SARSAT_RATE_HZ, bitRateErrPct = 0, invert = false, ampDb = 0, driftHzPerS = 0, phase0 = 0 }) {
  const amp = 10 ** (ampDb / 20);
  const f0 = channelHz - SARSAT_CENTRE_HZ + offsetHz;
  const spb = rateHz / (BIT_RATE * (1 + bitRateErrPct / 100));
  const preN = Math.round(0.16 * rateHz);
  const halves = [];
  for (const b of bits) {
    const first = (b ? 1 : -1) * (invert ? -1 : 1);
    halves.push(first, -first);
  }
  const msgN = Math.round(halves.length * (spb / 2));
  const rise = 0.00015 * rateHz;
  const total = preN + msgN;
  let phase = phase0;
  for (let k = 0; k < total; k++) {
    let pm = 0;
    if (k >= preN) {
      const x = (k - preN) / (spb / 2);
      const h = Math.min(halves.length - 1, Math.floor(x));
      const into = (x - h) * (spb / 2);
      pm = halves[h];
      const prev = h > 0 ? halves[h - 1] : 0;
      if (into < rise && prev !== halves[h]) pm = prev + (halves[h] - prev) * (into / rise);
      pm *= 1.1;
    }
    const f = f0 + driftHzPerS * (k / rateHz);
    phase += (TWO_PI * f) / rateHz;
    const i = atSample + k;
    if (i < 0 || i >= I.length) continue;
    I[i] += amp * Math.cos(phase + pm);
    Q[i] += amp * Math.sin(phase + pm);
  }
  return { carrierStartSample: atSample, messageStartSample: atSample + preN, endSample: atSample + total };
}

/**
 * One burst in a record with noise.
 * - protocol / fields / long / selfTest: see buildMessage.
 * - channelHz: the beacon's channel (T.012: 406.022 ... 406.076 MHz); offsetHz an extra offset (Hz).
 * - cn0DbHz: carrier-to-noise-density ratio of the unit carrier (null: no noise).
 * - bitRateErrPct (T.001: 400 bps +-1 %), invert (biphase-L polarity), leadMs / tailMs of noise around the burst.
 * Returns { I, Q, rateHz, bits, hexId, truth, carrierStartSample, messageStartSample, endSample }.
 */
export function beaconBurst({
  protocol = 'user-serial', fields = {}, long = false, selfTest = false, channelHz = 406_037_000, cn0DbHz = 37, offsetHz = 0, rateHz = SARSAT_RATE_HZ,
  bitRateErrPct = 0, invert = false, leadMs = 400, tailMs = 400, seed = 1, driftHzPerS = 0,
} = {}) {
  const msg = buildMessage({ protocol, fields, long, selfTest });
  const lead = Math.round((leadMs / 1000) * rateHz);
  const tail = Math.round((tailMs / 1000) * rateHz);
  const burstN = Math.round((0.16 + (msg.bits.length / BIT_RATE) * (1 + 0)) * rateHz);
  const n = lead + burstN + tail + Math.round(0.02 * rateHz);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const u = rng(seed);
  const pos = writeBurst(I, Q, lead, { bits: msg.bits, channelHz, offsetHz, rateHz, bitRateErrPct, invert, driftHzPerS, phase0: u() * TWO_PI });
  if (cn0DbHz !== null) {
    const g = gaussOf(rng(seed ^ 0x51ed27));
    const s = noiseSigma(cn0DbHz, rateHz);
    for (let i = 0; i < n; i++) { I[i] += s * g(); Q[i] += s * g(); }
  }
  return { I, Q, rateHz, bits: msg.bits, hexId: msg.hexId, truth: msg.truth, ...pos };
}

/**
 * Several bursts (each a beaconBurst parameter set plus `atMs` and optional `ampDb`) in one record with one noise floor.
 * Returns { I, Q, rateHz, bursts: [{ truth, hexId, carrierStartSample, messageStartSample, endSample }] }.
 */
export function composeBeacons({ bursts, seconds = 2, cn0DbHz = 37, rateHz = SARSAT_RATE_HZ, seed = 1 }) {
  const n = Math.round(seconds * rateHz);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const u = rng(seed);
  const out = bursts.map((b, k) => {
    const msg = buildMessage({ protocol: b.protocol ?? 'user-serial', fields: b.fields ?? {}, long: b.long ?? false, selfTest: b.selfTest ?? false });
    const pos = writeBurst(I, Q, Math.round((b.atMs / 1000) * rateHz), {
      bits: msg.bits, channelHz: b.channelHz ?? 406_037_000, offsetHz: b.offsetHz ?? 0, rateHz, bitRateErrPct: b.bitRateErrPct ?? 0, invert: b.invert ?? false, ampDb: b.ampDb ?? 0, phase0: u() * TWO_PI + k,
    });
    return { truth: msg.truth, hexId: msg.hexId, ...pos };
  });
  if (cn0DbHz !== null) {
    const g = gaussOf(rng(seed ^ 0x51ed27));
    const s = noiseSigma(cn0DbHz, rateHz);
    for (let i = 0; i < n; i++) { I[i] += s * g(); Q[i] += s * g(); }
  }
  return { I, Q, rateHz, bursts: out };
}
