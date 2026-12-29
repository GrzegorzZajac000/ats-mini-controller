// App code, written for ATS Mini Controller (2026).
//
// What the driver catalog's load() closure imports for an IQ file: the parsers and the source, in
// one lazy chunk, reached only through that import()
// (tests/unit/sdrDriverBoundary.test.js). The UI never imports this file:
// it asks SdrService.probeIqFile(), which loads the driver.
//
// Where the rate, the centre and the start come from, in order: the
// SigMF meta; our own ICMT comment; (an `auxi` chunk: not read);
// the file name (iqFileHints.js); the user. The probe reads at most
// the first 1 MiB of a WAV, the whole of a .sigmf-meta and nothing of a raw
// file: the samples are read by the source, block by block.

import { bytesPerSample } from '../formats.js';
import { SourceError } from '../sourceErrors.js';
import { IqFileSource } from './IqFileSource.js';
import { IQFILE_MAX_RATE, IQFILE_MIN_RATE } from './iqFileCapabilities.js';
import {
  RAW_DEFAULT_FORMAT, SIGMF_META_MAX_BYTES, WAV_PROBE_BYTES, looksLikeWav, parseOurComment, parseSigmfMeta, parseWavHeader, rateRefusal, rawFormatFor, isoOrNull,
} from './iqFileFormats.js';
import { hintsFromName } from './iqFileHints.js';

export { IqFileSource };

/**
 * @typedef {Object} IqFileProbe
 * @property {'wav'|'rf64'|'sigmf'|'raw'} container
 * @property {string} name                    the data file's name
 * @property {'cu8'|'cs8'|'cs16'|'cf32'|null} sampleFormat   raw: the extension's guess (editable)
 * @property {number|null} sampleRate         S/s; null = the user types it
 * @property {'wav'|'sigmf'|'comment'|'name'|'gqrx'|null} rateFrom
 * @property {number|null} centreHz           Hz; null = the user types it
 * @property {'sigmf'|'comment'|'auxi'|'name'|'gqrx'|null} centreFrom
 * @property {boolean} centreApprox           a guess (our own file name names the VFO, not the centre)
 * @property {boolean} centreChanges          SigMF with captures at several frequencies (the first is used)
 * @property {string|null} startedAt          ISO UTC of sample 0
 * @property {number|null} frames             complex samples in the data (null when the format is unknown)
 * @property {number|null} durationSec        frames / rate (null without both)
 * @property {number} sizeBytes               the data file's size
 * @property {boolean} complete               rate and centre from metadata: play without a dialog
 * @property {{ vfoHz?: number, mode?: string }} hint   our file name's VFO frequency and mode
 * @property {{ file: File|Blob, offset: number, bytes: number }} data   where the samples are
 */

/**
 * @typedef {Object} IqFileRefusal
 * @property {false} ok
 * @property {'notIq'|'unsupported'|'needsData'|'empty'|'unreadable'|'tooFast'|'tooSlow'} reason
 * @property {'channels'|'bits'|'float64'|'datatype'|'format'} [detail]   for 'unsupported'
 * @property {string} [datatype]              the SigMF datatype refused (detail 'datatype')
 * @property {number} [sampleRate]            for tooFast / tooSlow: the file's rate
 * @property {number} [limitHz]               for tooFast / tooSlow: the bound it crosses
 */

/**
 * Read what the chosen files are, without playing them: at most the first
 * 1 MiB of a WAV (to find `data`), the whole of a .sigmf-meta, nothing of a
 * raw file. Never throws: an unreadable file is `unreadable`.
 * @param {(File|Blob)[]} files   what the input gave (a SigMF pair is matched by base name)
 * @param {{ known?: { container: string, sampleFormat: string, sampleRate: number, centreHz: number, startedAt: string } }} [options]
 *   `known`: the recording engine's metadata for one of our own rows
 *   (finishedSource); fills rate, centre, format and start without reading names
 * @returns {Promise<{ ok: true, probe: IqFileProbe } | IqFileRefusal>}
 */
export async function probeIqFile(files, { known } = {}) {
  try {
    return await probe(Array.from(files ?? []), known ?? null);
  } catch {
    // A File whose bytes can no longer be read (moved, changed on disk).
    return { ok: false, reason: 'unreadable' };
  }
}

const META = /\.sigmf-meta$/i;
const DATA = /\.sigmf-data$/i;
const baseOf = name => String(name ?? '').replace(/\.sigmf-(?:data|meta)$/i, '');

const readBytes = async (file, from, to) => new Uint8Array(await file.slice(from, to).arrayBuffer());

async function probe(files, known) {
  const meta = files.find(f => META.test(f.name ?? ''));
  if (meta) {
    if (!(meta.size <= SIGMF_META_MAX_BYTES)) return { ok: false, reason: 'notIq' };
    const parsed = parseSigmfMeta(new TextDecoder().decode(await readBytes(meta, 0, meta.size)));
    if (!parsed.ok) return parsed;
    const others = files.filter(f => f !== meta);
    const data = (parsed.dataset && others.find(f => f.name === parsed.dataset))
      ?? others.find(f => DATA.test(f.name ?? '') && baseOf(f.name) === baseOf(meta.name))
      ?? (others.length === 1 ? others[0] : null);
    if (!data) return { ok: false, reason: 'needsData' };
    const offset = parsed.headerBytes;
    const bytes = Math.max(0, data.size - offset - parsed.trailingBytes);
    return finish({
      container: 'sigmf', file: data, offset, bytes, sampleFormat: parsed.sampleFormat,
      rate: parsed.sampleRate, rateFrom: parsed.sampleRate === null ? null : 'sigmf',
      centreHz: parsed.centreHz, centreFrom: parsed.centreHz === null ? null : 'sigmf',
      startedAt: parsed.startedAt, centreChanges: parsed.centreChanges,
    }, known);
  }
  const file = files[0];
  if (!file) return { ok: false, reason: 'notIq' };
  const head = await readBytes(file, 0, Math.min(file.size, WAV_PROBE_BYTES));
  const wavByName = /\.(?:wav|rf64)$/i.test(file.name ?? '');
  if (looksLikeWav(head) || wavByName) {
    const parsed = parseWavHeader(head, file.size);
    if (!parsed.ok) return parsed;
    const ours = parseOurComment(parsed.comment);
    return finish({
      container: parsed.container, file, offset: parsed.dataOffset, bytes: parsed.dataBytes, sampleFormat: parsed.sampleFormat,
      rate: parsed.sampleRate, rateFrom: 'wav', rateFixed: true,
      centreHz: ours?.centreHz ?? null, centreFrom: ours ? 'comment' : null,
      startedAt: ours?.startedAt ?? null, centreChanges: false,
    }, known);
  }
  const format = rawFormatFor(file.name) ?? (DATA.test(file.name ?? '') ? RAW_DEFAULT_FORMAT : null);
  if (!format) return { ok: false, reason: 'notIq' };
  return finish({
    container: 'raw', file, offset: 0, bytes: file.size, sampleFormat: format,
    rate: null, rateFrom: null, centreHz: null, centreFrom: null, startedAt: null, centreChanges: false,
  }, known);
}

const METADATA = new Set(['sigmf', 'comment', 'auxi']);

function finish(found, known) {
  const { file, offset, container } = found;
  let { sampleFormat, rate, rateFrom, centreHz, centreFrom, startedAt } = found;
  let centreApprox = false;
  const names = hintsFromName(file.name);
  if (known) {
    // Our own row: the engine's metadata, no guess from the name.
    sampleFormat = known.sampleFormat ?? sampleFormat;
    if (Number.isFinite(known.sampleRate) && known.sampleRate > 0) { rate = known.sampleRate; rateFrom = rateFrom ?? (container === 'sigmf' ? 'sigmf' : 'comment'); }
    if (Number.isFinite(known.centreHz)) { centreHz = known.centreHz; centreFrom = container === 'sigmf' ? 'sigmf' : 'comment'; }
    startedAt = isoOrNull(known.startedAt) ?? startedAt;
  } else {
    if (rate === null && Number.isFinite(names.sampleRate) && !rateRefusal(names.sampleRate)) {
      rate = names.sampleRate;
      rateFrom = names.rateFrom;
    }
    if (centreHz === null && Number.isFinite(names.centreHz)) {
      centreHz = names.centreHz;
      centreFrom = names.centreFrom;
      centreApprox = names.centreApprox === true;
    }
    startedAt = startedAt ?? names.startedAt ?? null;
  }
  if (rate !== null) {
    const refusal = rateRefusal(rate);
    if (refusal) return refusal;
  }
  const size = bytesPerSample(sampleFormat);
  const frames = Math.floor(found.bytes / size);
  if (frames < 1) return { ok: false, reason: 'empty' };
  return {
    ok: true,
    probe: {
      container,
      name: file.name ?? '',
      sampleFormat,
      sampleRate: rate,
      rateFrom,
      centreHz,
      centreFrom,
      centreApprox,
      centreChanges: found.centreChanges,
      startedAt,
      frames,
      durationSec: rate ? frames / rate : null,
      sizeBytes: file.size,
      complete: rate !== null && centreHz !== null && METADATA.has(centreFrom) && (rateFrom !== 'name' && rateFrom !== 'gqrx'),
      hint: known ? {} : names.hint,
      data: { file, offset, bytes: frames * size },
    },
  };
}

/**
 * A stopped IqFileSource over the probe's data. sampleRate, centreHz and
 * sampleFormat are the final values (the probe's, or what the user typed);
 * a rate outside IQFILE_MIN_RATE … IQFILE_MAX_RATE or an unknown format
 * throws SourceError('invalid').
 * @param {{ probe: IqFileProbe, sampleRate?: number, centreHz?: number, sampleFormat?: string,
 *   now?: () => number, setTimer?: (fn: Function, ms: number) => *, clearTimer?: (handle: *) => void }} options
 * @returns {import('./IqFileSource.js').IqFileSource}
 */
export function createSource({ probe, sampleRate = probe?.sampleRate, centreHz = probe?.centreHz, sampleFormat = probe?.sampleFormat, now, setTimer, clearTimer } = {}) {
  if (!probe?.data?.file) throw new SourceError('invalid', 'No file to play');
  if (!(Number.isFinite(sampleRate) && sampleRate >= IQFILE_MIN_RATE && sampleRate <= IQFILE_MAX_RATE)) {
    throw new SourceError('invalid', `A file rate must be ${IQFILE_MIN_RATE} … ${IQFILE_MAX_RATE} S/s`);
  }
  if (!(Number.isFinite(centreHz) && centreHz >= 0)) throw new SourceError('invalid', 'No centre frequency');
  let size;
  try {
    size = bytesPerSample(sampleFormat);
  } catch {
    throw new SourceError('invalid', `Unknown sample format: ${String(sampleFormat)}`);
  }
  const { file, offset } = probe.data;
  // A raw file read as another datatype has another frame count.
  const bytes = probe.container === 'raw' ? Math.floor((file.size - offset) / size) * size : probe.data.bytes;
  return new IqFileSource({
    file, offset, bytes, sampleFormat, sampleRate, centreHz, name: probe.name, now, setTimer, clearTimer,
  });
}
