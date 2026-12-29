// App code (not a port). L1 acceptance scaffolding (the probe pattern of
// sdrDecoderStorage.test.js): what an L1 run must leave untouched, and a
// feeder that puts a generator's carrier (decoderSignals.js) on the fake
// radio's IQ, used with pocsag / acars and real traffic; it imports
// nothing from src/sdr/decoders.
import { vi } from 'vitest';
import { createDigitalModulator } from './decoderSignals.js';

/** Both Web Storages, keys sorted, as one string (byte-for-byte comparison). */
export function storageSnapshot() {
  const read = storage => Object.fromEntries(Array.from({ length: storage.length }, (_, i) => storage.key(i)).sort().map(k => [k, storage.getItem(k)]));
  return JSON.stringify({ local: read(localStorage), session: read(sessionStorage) });
}

/**
 * Spies for everything an L1 run must not do: write a Storage, open
 * IndexedDB, make a Blob URL (an export or a download). `check()` returns
 * the findings (an empty array is clean, the storage snapshot unchanged);
 * `restore()` puts URL.createObjectURL back (vi.restoreAllMocks does the rest).
 */
export function watchL1Writes() {
  const before = storageSnapshot();
  const setItem = vi.spyOn(Storage.prototype, 'setItem');
  const idb = globalThis.indexedDB ? vi.spyOn(globalThis.indexedDB, 'open') : null;
  const savedUrl = URL.createObjectURL;
  const blobUrl = vi.fn(() => 'blob:l1');
  URL.createObjectURL = blobUrl;
  return {
    check() {
      const findings = [];
      if (storageSnapshot() !== before) findings.push('storage changed');
      if (setItem.mock.calls.length > 0) findings.push(`setItem ×${setItem.mock.calls.length} (${setItem.mock.calls.map(c => c[0]).join(', ')})`);
      if (idb && idb.mock.calls.length > 0) findings.push('indexedDB.open');
      if (blobUrl.mock.calls.length > 0) findings.push('URL.createObjectURL');
      return findings;
    },
    restore() {
      URL.createObjectURL = savedUrl;
    },
  };
}

/**
 * Feed `seconds` of a generator carrier (a decoderSignals.js spec: `fsk2`,
 * `amMsk`, `ppm` …) to a fake radio as IQ blocks, mixed to `offsetHz` from
 * the capture centre at `dbfs`, plus white noise at `noiseDbfs` (seeded).
 * Blocks of `block` samples; `radio.emit({ type: 'samples', I, Q })` each.
 */
export function feedCarrier(radio, { carrier, offsetHz = 0, dbfs = -20, noiseDbfs = -70, seconds = 1, block = 16_384, seed = 11 }) {
  const rate = radio.getSampleRate();
  const mod = createDigitalModulator(carrier);
  const a = 10 ** (dbfs / 20);
  const sigma = Math.sqrt(10 ** (noiseDbfs / 10) / 2);
  let s = seed >>> 0;
  const uniform = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) + 0.5) / 4294967296;
  const gauss = () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
  const re = new Float32Array(block);
  const im = new Float32Array(block);
  const total = Math.round(rate * seconds);
  for (let n = 0; n < total; n += block) {
    const len = Math.min(block, total - n);
    mod.render(re, im, len, rate, n / rate);
    const I = new Float32Array(len);
    const Q = new Float32Array(len);
    for (let k = 0; k < len; k++) {
      const ph = (2 * Math.PI * offsetHz * (n + k)) / rate;
      const c = Math.cos(ph);
      const sn = Math.sin(ph);
      I[k] = a * (re[k] * c - im[k] * sn) + sigma * gauss();
      Q[k] = a * (re[k] * sn + im[k] * c) + sigma * gauss();
    }
    radio.emit({ type: 'samples', I, Q });
  }
}
