// App code, written for ATS Mini Controller (2026).
//
// IQ files for the browser specs:
// Playwright's setInputFiles takes { name, mimeType, buffer }, so each
// builder returns those, made in Node from the unit fixtures
// (tests/unit/helpers/iqFileFixtures.js, written from the public RIFF, RF64
// and SigMF spec texts) and the RDS signal generator
// (tests/unit/helpers/rdsSignal.js, written from EN 50067). Nothing here is
// read by the app.
//
// - workbenchWav({ seconds }): 4 s (by default) of cu8 at 1.024 MS/s centred on 145.000 MHz, with our
//   ICMT comment (so it opens with no dialog): an NFM transmission of a
//   1 kHz tone on 145.250 MHz keyed 1 s on / 1 s off, and a steady CW
//   carrier on 144.800 MHz.
// - rdsSigmf(): a ci16_le SigMF pair at 1.2 MS/s centred on 98.8 MHz with a
//   broadcast FM station on 99.000 MHz carrying RDS (PI 3201, PS
//   "RADIO 98").
// - gqrxBin(): 1 s of headerless cu8 named the way gqrx names its raw
//   files, so the dialog opens prefilled from the name.
//
// Each is built once per worker process and then shared (the two big ones
// take seconds on a loaded machine); treat the buffers as read-only.
import { ENCODE, chunk, fmtBody, icmtList, ourComment, sigmfMetaJson } from '../../tests/unit/helpers/iqFileFixtures.js';
import { fmModulator, rdsComposite, stationBits } from '../../tests/unit/helpers/rdsSignal.js';

export const WORKBENCH = Object.freeze({
  name: '145250000_NFM_20261024T080000Z.wav',
  rate: 1_024_000,
  seconds: 4,
  centreHz: 145_000_000,
  startedAt: '2026-10-24T08:00:00Z',
  nfmHz: 145_250_000,
  nfmKeying: Object.freeze({ onMs: 1000, offMs: 1000 }),
  cwHz: 144_800_000,
});

export const RDS_FILE = Object.freeze({
  base: 'rds-98800000',
  rate: 1_200_000,
  seconds: 3,
  centreHz: 98_800_000,
  stationHz: 99_000_000,
  ps: 'RADIO 98',
  pi: 0x3201,
  startedAt: '2026-10-24T08:30:00Z',
});

export const GQRX_FILE = Object.freeze({
  name: 'gqrx_20261024_080000_145000000_1024000_fc.bin',
  rate: 1_024_000,
  centreHz: 145_000_000,
});

const concat = parts => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

function once(build) {
  let value = null;
  return () => (value ??= build());
}

const ascii = text => Uint8Array.from(text, c => c.charCodeAt(0));

function riff(chunks) {
  const body = concat([ascii('WAVE'), ...chunks]);
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, body.length, true);
  return concat([ascii('RIFF'), size, body]);
}

/** A seeded uniform generator (the files are the same on every run). */
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) + 0.5) / 4294967296;
}

/** Workbench IQ: noise, the CW carrier, the keyed NFM tone. */
function workbenchIq(seconds = WORKBENCH.seconds) {
  const { rate, centreHz, nfmHz, nfmKeying, cwHz } = WORKBENCH;
  const n = rate * seconds;
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const u = rng(11);
  const noise = 0.004;
  const cw = { a: 10 ** (-30 / 20), w: (2 * Math.PI * (cwHz - centreHz)) / rate };
  const nfm = { a: 10 ** (-24 / 20), off: (2 * Math.PI * (nfmHz - centreHz)) / rate, dev: (2 * Math.PI * 3_000) / rate };
  let phase = 0;
  for (let i = 0; i < n; i++) {
    let re = noise * (u() + u() + u() - 1.5) * 2;
    let im = noise * (u() + u() + u() - 1.5) * 2;
    re += cw.a * Math.cos(cw.w * i);
    im += cw.a * Math.sin(cw.w * i);
    const ms = (i / rate) * 1000;
    phase += nfm.off + nfm.dev * Math.sin((2 * Math.PI * 1000 * i) / rate);
    if (ms % (nfmKeying.onMs + nfmKeying.offMs) < nfmKeying.onMs) {
      re += nfm.a * Math.cos(phase);
      im += nfm.a * Math.sin(phase);
    }
    I[i] = re;
    Q[i] = im;
  }
  return { I, Q };
}

const workbenchBySeconds = new Map();

/**
 * The workbench WAV; `seconds` (default WORKBENCH.seconds) makes a longer
 * one with the same carriers (one per length per worker). A burst needs a
 * file longer than the detector's 5 s warm-up, which every loop wrap
 * restarts (iq-workbench.spec.mjs).
 * @returns {{ name: string, mimeType: string, buffer: Buffer }}
 */
export function workbenchWav({ seconds = WORKBENCH.seconds } = {}) {
  if (!workbenchBySeconds.has(seconds)) {
    const { rate, centreHz, startedAt, name } = WORKBENCH;
    const { I, Q } = workbenchIq(seconds);
    const bytes = riff([
      chunk('fmt ', fmtBody({ tag: 1, channels: 2, rate, bits: 8 })),
      icmtList(ourComment({ centreHz, format: 'cu8', startedAt })),
      chunk('data', ENCODE.cu8(I, Q)),
    ]);
    workbenchBySeconds.set(seconds, { name, mimeType: 'audio/wav', buffer: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) });
  }
  return workbenchBySeconds.get(seconds);
}

/** @returns {{ name: string, mimeType: string, buffer: Buffer }[]} the meta, then the data */
export const rdsSigmf = once(() => {
  const { base, rate, seconds, centreHz, stationHz, startedAt } = RDS_FILE;
  const composite = rdsComposite(stationBits(), { rate, level: 0.06, pilot: 0.08, tone: 0.3 }).next(rate * seconds);
  const { I, Q } = fmModulator({ rate, deviationHz: 75_000, offsetHz: stationHz - centreHz }).next(composite);
  const data = ENCODE.cs16(I, Q);
  const meta = sigmfMetaJson({ datatype: 'ci16_le', rate, centreHz, datetime: startedAt });
  return [
    { name: `${base}.sigmf-meta`, mimeType: 'application/json', buffer: Buffer.from(meta) },
    { name: `${base}.sigmf-data`, mimeType: 'application/octet-stream', buffer: Buffer.from(data.buffer, data.byteOffset, data.byteLength) },
  ];
});

/** @returns {{ name: string, mimeType: string, buffer: Buffer }} */
export const gqrxBin = once(() => {
  const { rate, name } = GQRX_FILE;
  const u = rng(5);
  const I = new Float32Array(rate);
  const Q = new Float32Array(rate);
  for (let i = 0; i < rate; i++) {
    I[i] = 0.3 * Math.cos((2 * Math.PI * 100_000 * i) / rate) + 0.01 * (u() - 0.5);
    Q[i] = 0.3 * Math.sin((2 * Math.PI * 100_000 * i) / rate) + 0.01 * (u() - 0.5);
  }
  const bytes = ENCODE.cu8(I, Q);
  return { name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) };
});
