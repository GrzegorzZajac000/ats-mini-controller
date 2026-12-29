// App code, written for ATS Mini Controller (2026).
//
// What an IQ file's NAME says about it,
// when its metadata does not: naming facts, observed from file
// names and documentation, never from another program's parser.
//
// - Ours: "{freq}_{mode}_{utc}" (src/sdr/recording/fileNames.js, the
//   default template, e.g. 145500000_NFM_20260928T124307Z.wav). {freq} is
//   the ACTIVE VFO's frequency, not the capture centre, so it is only an
//   approximate centre, and it seeds VFO A and its mode.
// - Hz / kHz / MHz tokens between underscores ("…_7050000Hz_IQ.wav",
//   "…_7050kHz_RF.wav", "noaa_137.1MHz_pass.cu8"): the centre.
// - A compact date with a Z, "_20161220_202430Z_": the start, in UTC.
// - gqrx's raw recordings, "gqrx_<yyyymmdd>_<hhmmss>_<freq>_<rate>_fc.raw":
//   the centre and the rate. Its time names no zone, so no start is taken.
//
// Pure, plain Node.

import { VFO_MODE_MORE, VFO_MODE_ORDER } from '../../tuning.js';

const MODES = new Set([...VFO_MODE_ORDER, ...VFO_MODE_MORE]);

const OURS = /^(\d{4,11})_([A-Z]+)_(\d{8})T(\d{6})Z/;
const GQRX = /^gqrx_(\d{8})_(\d{6})_(\d{4,11})_(\d{4,8})_fc(?:$|[._])/;
const TOKEN = /(?:^|_)(\d+(?:\.\d+)?)(MHz|kHz|Hz)(?=_|$)/g;
const UTC_STAMP = /(?:^|_)(\d{8})_(\d{6})Z(?=_|$)/;
const SCALE = Object.freeze({ Hz: 1, kHz: 1e3, MHz: 1e6 });

/** The name without its folder and extension (".sigmf-data" counts as one). */
function stem(name) {
  const base = String(name ?? '').split(/[\\/]/).pop();
  return base.replace(/\.sigmf-(?:data|meta)$/i, '').replace(/\.[A-Za-z0-9]{1,6}$/, '');
}

/** "yyyymmdd" + "hhmmss" as ISO UTC, or null for a date that does not exist. */
function utcOf(date, time) {
  const [y, mo, d] = [date.slice(0, 4), date.slice(4, 6), date.slice(6, 8)].map(Number);
  const [h, mi, s] = [time.slice(0, 2), time.slice(2, 4), time.slice(4, 6)].map(Number);
  const ms = Date.UTC(y, mo - 1, d, h, mi, s);
  const back = new Date(ms);
  if (y < 1990 || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || h > 23 || mi > 59 || s > 59) return null;
  return back.toISOString();
}

/**
 * @param {string} name
 * @returns {{ hint: { vfoHz?: number, mode?: string }, centreHz?: number, centreFrom?: 'name'|'gqrx',
 *   centreApprox?: boolean, sampleRate?: number, rateFrom?: 'gqrx', startedAt?: string }}
 */
export function hintsFromName(name) {
  const text = stem(name);
  const out = { hint: {} };

  const ours = OURS.exec(text);
  if (ours) {
    const hz = Number(ours[1]);
    const startedAt = utcOf(ours[3], ours[4]);
    if (hz > 0 && startedAt) {
      out.centreHz = hz;
      out.centreFrom = 'name';
      out.centreApprox = true;
      out.startedAt = startedAt;
      out.hint.vfoHz = hz;
      const mode = ours[2].toLowerCase();
      if (MODES.has(mode)) out.hint.mode = mode;
      return out;
    }
  }

  const gqrx = GQRX.exec(text);
  if (gqrx) {
    const hz = Number(gqrx[3]);
    const rate = Number(gqrx[4]);
    if (hz > 0 && rate > 0) {
      out.centreHz = hz;
      out.centreFrom = 'gqrx';
      out.centreApprox = false;
      out.sampleRate = rate;
      out.rateFrom = 'gqrx';
      return out;
    }
  }

  for (const m of text.matchAll(TOKEN)) {
    // Hz tokens are whole numbers; kHz and MHz may carry a fraction.
    if (m[2] === 'Hz' && m[1].includes('.')) continue;
    const hz = Math.round(Number(m[1]) * SCALE[m[2]]);
    if (hz > 0) {
      out.centreHz = hz;
      out.centreFrom = 'name';
      out.centreApprox = false;
      break;
    }
  }

  const stamp = UTC_STAMP.exec(text);
  if (stamp) {
    const startedAt = utcOf(stamp[1], stamp[2]);
    if (startedAt) out.startedAt = startedAt;
  }
  return out;
}
