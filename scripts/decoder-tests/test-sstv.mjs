// SSTV decoder verification: test pattern -> encode -> decode -> compare rows.

import SstvDecoder from '../../src/decoders/sstv/SstvDecoder.js';
import { SSTV_MODES, SSTV_VIS_BY_KEY } from '../../src/decoders/sstv/modes.js';
import { encodeSstv } from './lib/sstvEncode.mjs';
import { addNoise, pad } from './lib/gen.mjs';

const RATE = 12000;

/**
 * Test pattern: top half = 8 vertical color bars, bottom half = horizontal
 * R gradient + vertical G gradient + constant B. Exercises hard edges and
 * smooth ramps in every channel.
 */
export function makeTestPattern(width, height) {
  const bars = [
    [255, 255, 255], [255, 255, 0], [0, 255, 255], [0, 255, 0],
    [255, 0, 255], [255, 0, 0], [0, 0, 255], [0, 0, 0],
  ];
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      if (y < height / 2) {
        const bar = bars[Math.min(7, Math.floor((x / width) * 8))];
        rgb[i] = bar[0];
        rgb[i + 1] = bar[1];
        rgb[i + 2] = bar[2];
      } else {
        rgb[i] = Math.round((x / (width - 1)) * 255);
        rgb[i + 1] = Math.round((y / (height - 1)) * 255);
        rgb[i + 2] = 128;
      }
    }
  }
  return rgb;
}

function decodeImage(pcm, fixedModeKey = null) {
  const rows = new Map();
  let detected = null;
  let completed = false;
  const dec = new SstvDecoder({
    sampleRate: RATE,
    fixedModeKey,
    onLine: (y, rgbRow, mode) => {
      rows.set(y, rgbRow);
      detected = mode;
    },
    onComplete: () => { completed = true; },
  });
  const chunk = 4096;
  for (let i = 0; i < pcm.length; i += chunk) {
    dec.process(pcm.subarray(i, Math.min(i + chunk, pcm.length)));
  }
  return { rows, detected, completed };
}

function compare(source, rows, mode) {
  const { width, height } = mode;
  if (rows.size !== height) return { mae: Infinity, note: `${rows.size}/${height} rows` };
  let sum = 0;
  let count = 0;
  let worstRow = 0;
  let worstRowErr = 0;
  for (let y = 0; y < height; y++) {
    const row = rows.get(y);
    let rowErr = 0;
    // Skip 4 edge pixels on each side: the FM discriminator's low-pass
    // smears hard transitions across neighbouring pixels.
    for (let x = 4; x < width - 4; x++) {
      for (let c = 0; c < 3; c++) {
        const e = Math.abs(row[x * 3 + c] - source[(y * width + x) * 3 + c]);
        sum += e;
        rowErr += e;
        count++;
      }
    }
    if (rowErr > worstRowErr) {
      worstRowErr = rowErr;
      worstRow = y;
    }
  }
  return { mae: sum / count, worstRow };
}

function runCase(name, modeKey, { snrDb = null, fixed = null, required = true, tolerance = 12, seed = 3 } = {}) {
  const vis = SSTV_VIS_BY_KEY[modeKey];
  const mode = SSTV_MODES[vis];
  const source = makeTestPattern(mode.width, mode.height);
  let pcm = encodeSstv(source, { sampleRate: RATE, modeKey });
  pcm = pad(pcm, RATE, 0.4, 0.4);
  if (snrDb != null) pcm = addNoise(pcm, snrDb, seed);
  const { rows, detected, completed } = decodeImage(pcm, fixed);
  if (!completed || !detected) {
    return { name, required, pass: false, detail: 'no image decoded (VIS not detected?)' };
  }
  if (detected.key !== modeKey) {
    return { name, required, pass: false, detail: `mode mismatch: ${detected.key}` };
  }
  const { mae, worstRow, note } = compare(source, rows, mode);
  const pass = mae <= tolerance;
  return {
    name,
    required,
    pass,
    detail: `MAE ${mae.toFixed(2)} (tolerance ${tolerance}${note ? `, ${note}` : ''}, worst row ${worstRow})`,
  };
}

export default async function run() {
  const results = [];
  results.push(runCase('SSTV Martin M1 clean (VIS auto)', 'MARTIN_M1'));
  results.push(runCase('SSTV Martin M2 clean (VIS auto)', 'MARTIN_M2'));
  results.push(runCase('SSTV Scottie S1 clean (VIS auto)', 'SCOTTIE_S1'));
  results.push(runCase('SSTV Scottie S2 clean (VIS auto)', 'SCOTTIE_S2'));
  results.push(runCase('SSTV Martin M1 @ 20 dB SNR', 'MARTIN_M1', { snrDb: 20, tolerance: 16 }));
  results.push(runCase('SSTV Martin M1 @ 10 dB SNR (informational)', 'MARTIN_M1', { snrDb: 10, tolerance: 24, required: false }));
  results.push(runCase('SSTV Scottie S1 @ 10 dB SNR (informational)', 'SCOTTIE_S1', { snrDb: 10, tolerance: 24, required: false }));
  return results;
}
