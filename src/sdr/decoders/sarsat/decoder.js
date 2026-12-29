// App code (not a port).
// Follows: Cospas-Sarsat C/S T.001 Issue 4 Rev. 1 and G.005
// Issue 3 Rev. 1 (15 Hex ID). The `sarsat` decoder,
// in a Worker on an iq tap at 406.050 MHz
// (120 kS/s, 100 kHz wide: the whole 406.0-406.1 MHz band is searched; the
// T.012 channel plan at hand is only the superseded Rev 10, so no
// channel is assumed).
// A burst is found by an FFT search for a carrier (a beacon's 160 ms
// unmodulated carrier, about 21 dB over the noise in a 14.6 Hz bin at 35
// dB-Hz); 0.56 s later, when the whole burst is in the ring, phy.js
// demodulates it and bch.js / message.js turn it into fields. The same hex
// ID again within 60 s is the same row (count, last).
// Since 2026-11-03 every beacon type (PLB included) is shown, mapped and
// exported alike. Nothing here touches the network, storage or the
// aviation data.
import { FFT } from '../../dsp/fft.js';
import { bch1, bch2 } from './bch.js';
import { parseBeacon } from './message.js';
import { demodBurst } from './phy.js';

const CENTRE_HZ = 406_050_000;
const WINDOW = 8192;
const BAND_HZ = 55_000;
const DC_HZ = 25;
const SEPARATION_HZ = 1200;
const THRESHOLD = 10 ** (13.5 / 10);
const READY_S = 0.56;
const TAIL_S = 0.58;
const LEAD_S = 0.17;
const MERGE_MS = 60_000;
const MAX_ROWS = 200;
const MAX_PENDING = 8;

const col = (key, kind, extra) => Object.freeze({ key, labelKey: `SdrDecoderSarsat.columns.${key}`, kind, ...extra });
export const COLUMNS = Object.freeze([
  col('hexId', 'text'),
  col('type', 'text', { valuesKey: 'SdrDecoderSarsat.types' }),
  col('country', 'country'),
  col('protocol', 'text', { valuesKey: 'SdrDecoderSarsat.protocols' }),
  col('lat', 'num'),
  col('lon', 'num'),
  col('freq', 'hz'),
  col('count', 'int'),
  col('last', 'time'),
  col('flags', 'text', { valuesKey: 'SdrDecoderSarsat.flags' }),
]);

const hann = (i, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);

export function createDecoder({ rateHz = 120_000, now = () => Date.now() } = {}) {
  let rate = rateHz;
  let cap = 0;
  let mask = 0;
  let ringI = null;
  let ringQ = null;
  let total = 0;
  let scanned = 0;
  let t0Ms = null;
  let pending = [];
  let recent = [];
  const fft = FFT.ofLength(WINDOW);
  fft.setWindow(hann);
  const wr = new Float32Array(WINDOW);
  const wi = new Float32Array(WINDOW);
  const outR = new Float32Array(WINDOW);
  const outI = new Float32Array(WINDOW);
  const power = new Float32Array(WINDOW);
  const sample = new Float32Array(128);

  const rows = [];
  const list = [];
  const byHex = new Map();
  let dropped = 0;
  const stats = { messages: 0, bursts: 0, syncFail: 0, bchFail: 0, parseFail: 0, corrected: 0, merged: 0 };
  let seq = 0;
  let dirty = true;
  let view = null;

  function configure(newRate) {
    rate = newRate;
    cap = 2 ** Math.ceil(Math.log2(Math.max(65_536, rate * 2.2)));
    mask = cap - 1;
    ringI = new Float32Array(cap);
    ringQ = new Float32Array(cap);
    total = 0;
    scanned = 0;
    t0Ms = null;
    pending = [];
    recent = [];
  }
  configure(Number.isFinite(rateHz) && rateHz > 0 ? rateHz : 120_000);

  const msAt = abs => t0Ms + (abs / rate) * 1000;

  function push(I, Q, n) {
    let from = 0;
    if (n > cap) from = n - cap;
    for (let i = from; i < n; i++) {
      let a = I[i];
      let b = Q[i];
      if (!(a > -1e6 && a < 1e6)) a = 0;
      if (!(b > -1e6 && b < 1e6)) b = 0;
      const at = (total + i) & mask;
      ringI[at] = a;
      ringQ[at] = b;
    }
    total += n;
  }

  function scanWindow(a) {
    const at = a & mask;
    if (at + WINDOW <= cap) {
      wr.set(ringI.subarray(at, at + WINDOW));
      wi.set(ringQ.subarray(at, at + WINDOW));
    } else {
      for (let i = 0; i < WINDOW; i++) {
        wr[i] = ringI[(a + i) & mask];
        wi[i] = ringQ[(a + i) & mask];
      }
    }
    fft.transform(wr, wi, outR, outI);
    const binHz = rate / WINDOW;
    const kLo = Math.ceil(DC_HZ / binHz);
    const kHi = Math.min(WINDOW / 2 - 2, Math.floor(BAND_HZ / binHz));
    // The noise level: the median of 128 in-band bins, both sides of the centre.
    for (let i = 0; i < 128; i++) {
      const j = kLo + Math.floor(((i & 63) * (kHi - kLo)) / 64);
      const k = i < 64 ? j : WINDOW - j;
      sample[i] = outR[k] * outR[k] + outI[k] * outI[k];
    }
    sample.sort();
    const noise = sample[sample.length >> 1] / Math.LN2;
    if (!(noise > 0) || !Number.isFinite(noise)) return;
    const level = noise * THRESHOLD;
    for (let k = kLo - 1; k <= kHi + 1; k++) power[k] = outR[k] * outR[k] + outI[k] * outI[k];
    for (let k = WINDOW - kHi - 1; k <= WINDOW - kLo + 1; k++) power[k] = outR[k] * outR[k] + outI[k] * outI[k];
    const peaks = [];
    const look = (lo, hi) => {
      for (let k = lo; k <= hi; k++) {
        const p = power[k];
        if (p > level && p >= power[k - 1] && p > power[k + 1]) peaks.push(k);
      }
    };
    look(kLo, kHi);
    look(WINDOW - kHi, WINDOW - kLo);
    if (peaks.length === 0) return;
    peaks.sort((x, y) => power[y] - power[x]);
    const accepted = [];
    for (const k of peaks.slice(0, 12)) {
      const km1 = Math.log(power[k - 1] + 1e-30);
      const k0 = Math.log(power[k]);
      const kp1 = Math.log(power[k + 1] + 1e-30);
      const den = km1 - 2 * k0 + kp1;
      const delta = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (km1 - kp1)) / den)) : 0;
      const signed = (k < WINDOW / 2 ? k : k - WINDOW) + delta;
      const f = signed * binHz;
      if (accepted.some(o => Math.abs(o.f - f) < SEPARATION_HZ)) continue;
      accepted.push({ f, p: power[k] });
    }
    const end = a + WINDOW;
    for (const { f, p } of accepted) {
      const near = pending.find(c => Math.abs(c.f - f) < SEPARATION_HZ);
      if (near) {
        if (p > near.p) { near.f = f; near.p = p; }
        continue;
      }
      if (recent.some(r => Math.abs(r.f - f) < SEPARATION_HZ && end < r.until)) continue;
      if (pending.length >= MAX_PENDING) continue;
      pending.push({ f, p, a, b: end, readyAt: end + Math.ceil(READY_S * rate) });
    }
  }

  /**
   * A correction is believed only when the bits it flips were weak decisions:
   * noise that flips a bit leaves it near the threshold, while a word with
   * four or more errors that BCH "corrects" to another codeword flips bits
   * that were read with full confidence. The mean |d| of the flipped bits
   * must be under 0.6 of the median |d| of the word.
   */
  function plausible(result, raw, soft) {
    if (result.corrected === 0) return true;
    const len = result.data.length;
    const mags = Array.from(soft).sort((x, y) => x - y);
    const median = mags[len >> 1];
    let sum = 0;
    for (let i = 0; i < len; i++) if (result.data[i] !== raw[i]) sum += soft[i];
    return sum / result.corrected <= 0.6 * median;
  }

  function attempt(cand) {
    stats.bursts += 1;
    const from = Math.max(0, total - cap, cand.a - Math.round(LEAD_S * rate));
    const to = Math.min(total, cand.b + Math.round(TAIL_S * rate));
    const n = to - from;
    if (n < rate * 0.4) return;
    const I = new Float32Array(n);
    const Q = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const at = (from + i) & mask;
      I[i] = ringI[at];
      Q[i] = ringQ[at];
    }
    const found = demodBurst(I, Q, rate, cand.f);
    if (found.length === 0) { stats.syncFail += 1; return; }
    let sawBch = false;
    for (const res of found) {
      const bits = res.bits;
      const first = bch1(Array.from(bits.subarray(24, 106)));
      if (!first.ok || !plausible(first, bits.subarray(24, 106), res.soft.subarray(24, 106))) { sawBch = true; continue; }
      const frame = Uint8Array.from(bits);
      frame.set(first.data, 24);
      let corrected = first.corrected;
      const long = frame[24] === 1;
      let pdf2Ok = true;
      if (long) {
        if (frame.length < 144) { sawBch = true; continue; }
        const second = bch2(Array.from(bits.subarray(106, 144)));
        pdf2Ok = second.ok && plausible(second, bits.subarray(106, 144), res.soft.subarray(106, 144));
        if (pdf2Ok) { frame.set(second.data, 106); corrected += second.corrected; }
      }
      const word = res.selfTest ? [0, 1, 1, 0, 1, 0, 0, 0, 0] : [0, 0, 0, 1, 0, 1, 1, 1, 1];
      for (let i = 0; i < 15; i++) frame[i] = 1;
      for (let i = 0; i < 9; i++) frame[15 + i] = word[i];
      const parsed = parseBeacon(Array.from(frame.subarray(0, long ? 144 : 112)), { long, selfTest: res.selfTest, pdf2Ok });
      if (parsed.error) { stats.parseFail += 1; continue; }
      if (corrected > 0) stats.corrected += 1;
      const atMs = msAt(from + res.startSample);
      accept(parsed, res.selfTest, Math.round((CENTRE_HZ + cand.f + res.freqOffsetHz) / 10) * 10, atMs);
      return;
    }
    if (sawBch) stats.bchFail += 1;
    else stats.parseFail += 1;
  }

  function accept(parsed, selfTest, freqHz, atMs) {
    stats.messages += 1;
    const flags = selfTest ? 'selfTest' : parsed.test ? 'test' : 'none';
    const existing = byHex.get(parsed.hexId);
    if (existing && atMs - existing.lastMs <= MERGE_MS && atMs >= existing.lastMs - 1000) {
      existing.count += 1;
      existing.lastMs = atMs;
      existing.freqHz = freqHz;
      if (parsed.position) existing.position = parsed.position;
      stats.merged += 1;
      dirty = true;
      return;
    }
    const row = {
      key: `${parsed.hexId}@${Math.round(atMs)}#${seq++}`,
      hexId: parsed.hexId,
      type: parsed.beaconType,
      protocol: parsed.protocol,
      country: parsed.countryCode,
      position: parsed.position ?? null,
      freqHz,
      count: 1,
      lastMs: atMs,
      flags,
    };
    rows.push(row);
    byHex.set(row.hexId, row);
    const pos = row.position ? ` ${row.position.lat.toFixed(4)} ${row.position.lon.toFixed(4)}` : '';
    const text = `${row.hexId} ${row.type.toUpperCase()}${row.country ? ` ${row.country}` : ''}${pos}${flags === 'none' ? '' : ` ${flags === 'selfTest' ? 'SELF-TEST' : 'TEST'}`}`;
    const entry = { key: row.key, atMs, freqHz, text };
    list.push(entry);
    if (list.length > MAX_ROWS) { list.shift(); dropped += 1; }
    if (rows.length > MAX_ROWS) {
      const old = rows.shift();
      if (byHex.get(old.hexId) === old) byHex.delete(old.hexId);
    }
    dirty = true;
  }

  function build() {
    const newest = rows.slice().reverse();
    const tableRows = newest.map(r => Object.freeze({
      key: r.key,
      cells: Object.freeze({
        hexId: r.hexId,
        type: r.type,
        country: r.country,
        protocol: r.protocol,
        lat: r.position ? Math.round(r.position.lat * 1e5) / 1e5 : null,
        lon: r.position ? Math.round(r.position.lon * 1e5) / 1e5 : null,
        freq: r.freqHz,
        count: r.count,
        last: r.lastMs,
        flags: r.flags,
      }),
    }));
    const points = newest
      .filter(r => r.position)
      .map(r => ({ key: r.key, lat: r.position.lat, lon: r.position.lon, label: r.hexId, atMs: r.lastMs }));
    return Object.freeze({
      table: { columns: COLUMNS, rows: tableRows },
      map: { points, tracks: [] },
      list: { rows: list.slice(), dropped },
    });
  }

  return {
    process(block, blockRate, atMs) {
      if (!block || !(block.I instanceof Float32Array) || !(block.Q instanceof Float32Array)) return;
      if (Number.isFinite(blockRate) && blockRate > 0 && blockRate !== rate) configure(blockRate);
      const n = Math.min(block.I.length, block.Q.length);
      if (n === 0) return;
      if (Number.isFinite(atMs)) {
        if (t0Ms === null) t0Ms = atMs - (total / rate) * 1000;
        else if (Math.abs(atMs - msAt(total)) > 50) {
          // A gap or a jump: nothing straddles it.
          pending = [];
          recent = [];
          scanned = total + n;
          t0Ms = atMs - (total / rate) * 1000;
        }
      } else if (t0Ms === null) t0Ms = now() - (total / rate) * 1000;
      push(block.I, block.Q, n);
      if (scanned < total - cap) scanned = total - cap;
      while (total - scanned >= WINDOW) {
        scanWindow(scanned);
        scanned += WINDOW;
      }
      if (pending.length) {
        const keep = [];
        for (const cand of pending) {
          if (total >= cand.readyAt) {
            attempt(cand);
            recent.push({ f: cand.f, until: cand.b + Math.round(0.7 * rate) });
          } else keep.push(cand);
        }
        pending = keep;
      }
      if (recent.length > 16) recent = recent.slice(-16);
      recent = recent.filter(r => r.until > scanned);
    },
    snapshot() {
      if (!dirty && view) return view;
      dirty = false;
      view = build();
      return view;
    },
    stats() {
      return { ...stats };
    },
    setSettings() {},
    reset() {
      configure(rate);
      rows.length = 0;
      list.length = 0;
      byHex.clear();
      dropped = 0;
      dirty = true;
    },
    dispose() {
      rows.length = 0;
      list.length = 0;
      byHex.clear();
      ringI = null;
      ringQ = null;
      view = null;
    },
  };
}
