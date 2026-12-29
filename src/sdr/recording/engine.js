// The recording engine: capture sessions the service owns (Start/Stop
// in the Recording section, the active row in Output → Recordings).
// A session writes one file per stream (audio, IQ, or both as two list
// entries sharing the session): to the picked folder when there is
// one (streamed, header rewritten on stop), or to memory with an
// auto-download on stop when there is none (the Downloads fallback).
// Two honest limits live here: IQ needs a folder (288 MB/min cannot
// sit in memory — an auto-stop after ~40 s would be a trap, so start
// refuses instead), and memory audio caps at MEMORY_CAP_BYTES with an
// auto-stop. A third stop is the container's own: a WAV cannot describe
// more than writer.maxFrames (4 GiB of data), so a sink stops there
// with the last block cut to fit. The squelch gate pauses AUDIO only:
// IQ is a continuous sample stream and a gap would corrupt every tool
// that reads it. A file states one sample rate, so a rate change stops
// an IQ capture (handleSampleRateChange) rather than mislabel it.
// Two clocks: `now` (performance.now in the app) paces progress ticks,
// `wallNow` (Date.now by default) is the one schedules and the SigMF
// start time use, since a schedule's start is a UTC wall-clock time.
// All browser seams (folder, timers except setTimeout, Audio,
// object URLs) arrive as constructor deps, so the suite drives the
// engine without a DOM, a radio or a clock. A finished IQ capture is
// not played here any more (the old path paused the stick and
// borrowed its chain): finishedSource() hands its files and what the
// capture knew to the service, which opens them as a file source. IQ
// WAV and RF64 headers name their centre in a RIFF ICMT comment,
// written when the capture goes live. App code, not a port.

import { MAX_NAME_TRIES, captureExtensions, suffixedBase } from './fileNames.js';
import { createIqWriter, createPcmWriter, iqComment, sigmfMeta } from './writers.js';
import { sigmfDatatype } from '../sources/formats.js';

export const MEMORY_CAP_BYTES = 200 * 1024 * 1024;
export const PROGRESS_INTERVAL_MS = 1000;
// setTimeout keeps its delay in a signed 32-bit int: longer delays
// fire at once in browsers (and after 1 ms in Node, with a warning),
// so a schedule further out waits in chunks of at most this.
export const MAX_TIMER_MS = 2 ** 31 - 1;

const AUDIO_LABELS = { wav16: 'WAV 16-bit', wav32f: 'WAV 32-bit float' };
const IQ_LABELS = { 'wav-u8': 'IQ · WAV u8', 'wav-s16': 'IQ · WAV s16', rf64: 'IQ · RF64', sigmf: 'IQ · SigMF' };
// The IQ containers whose header carries the ICMT comment, with the
// payload format the comment states; SigMF states its own in the meta.
const COMMENTED_IQ = Object.freeze({ 'wav-u8': 'cu8', 'wav-s16': 'cs16', rf64: 'cs16' });
const IQ_CONTAINERS = Object.freeze({ 'wav-u8': 'wav', 'wav-s16': 'wav', rf64: 'rf64', sigmf: 'sigmf' });
// The playback deps of the removed IQ path. A caller that still
// passes them gets them dropped, so nothing here can reach them.
const REMOVED_DEPS = Object.freeze(['pauseRadio', 'resumeRadio', 'feedSamples', 'onExternalPlayback']);

/**
 * Device rates are real numbers: the stick reports the rate it really
 * runs at, a fraction of a hertz off the requested one, and a rate from
 * a <select> may be a string. Within 1 Hz counts as the same rate.
 */
function sameRate(a, b) {
  return Math.abs(Number(a) - Number(b)) < 1;
}

/**
 * Is `name` taken in the folder? getFileHandle without { create } is
 * the File System Access API's existence test: NotFoundError means
 * free, TypeMismatchError a folder of that name (taken). Anything else
 * (a revoked handle) propagates to start()'s folderDenied/writeError.
 */
async function nameTaken(folder, name) {
  try {
    await folder.getFileHandle(name);
    return true;
  } catch (error) {
    if (error?.name === 'NotFoundError') return false;
    if (error?.name === 'TypeMismatchError') return true;
    throw error;
  }
}

/**
 * The ICMT text, or none when the centre is not a value the grammar can
 * state: a capture never fails for its comment (the file then carries
 * only its name hint, as an older recording does).
 */
function commentFor(centreHz, format, startedAt) {
  try {
    return iqComment({ centreHz, format, startedAt });
  } catch {
    return '';
  }
}

/** A File named `name` holding what getFile() returned (a File or a Blob). */
function asFile(blob, name) {
  if (typeof File !== 'undefined' && blob instanceof File && blob.name === name) return blob;
  return new File([blob], name, { type: blob?.type ?? '' });
}

function concat(chunks, total) {
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

export class RecordingEngine {
  constructor(deps) {
    // The writer factories are deps so a suite can shrink maxFrames
    // without feeding 4 GiB; the app passes neither.
    this.deps = {
      memoryCapBytes: MEMORY_CAP_BYTES,
      wallNow: () => Date.now(),
      createIqWriter,
      createPcmWriter,
      ...deps,
    };
    for (const key of REMOVED_DEPS) delete this.deps[key];
    this.session = null;
    // A session whose files are still opening: not live yet (no
    // samples), but a second start is busy and a rate change counts.
    this.starting = null;
    this.finished = new Map();
    this.schedTimer = null;
    this.schedEntry = null;
    this.playingId = null;
    this.player = null;
    this.playerUrl = null;
  }

  now() {
    return this.deps.now();
  }

  wallNow() {
    return this.deps.wallNow();
  }

  get active() {
    return this.session !== null;
  }

  /** A session runs or is still opening its files: start() refuses with 'busy'. */
  get busy() {
    return this.session !== null || this.starting !== null;
  }

  /**
   * Start a capture. Returns { ok: true } or { ok: false, reason } —
   * 'busy' (a session runs or is starting), 'iqNeedsFolder' (IQ without
   * a folder), 'folderDenied' (the picker handle refused us),
   * 'writeError', 'rateChanged' (the device rate moved while the files
   * were opening: the IQ header would state the wrong rate).
   * The list entries are added only once the files are open and the
   * rate holds, so a refused start leaves no 'active' row behind.
   * `sampleFormat` is the source's native format (capabilities
   * .sampleFormat, sources/formats.js): a SigMF capture stores and names
   * that datatype; an RTL stick's cu8 is the default. The WAV and RF64
   * containers keep their own layout.
   */
  async start({ fileBase, mode, audioFormat, iqFormat, gate = false, stopAfterMin = 0, sampleFormat = 'cu8' }) {
    if (this.busy) return { ok: false, reason: 'busy' };
    const wantAudio = mode === 'audio' || mode === 'both';
    const wantIq = mode === 'iq' || mode === 'both';
    const folder = this.deps.getFolder();
    if (wantIq && !folder) return { ok: false, reason: 'iqNeedsFolder' };
    const session = {
      gate: gate && wantAudio,
      paused: false,
      sinks: [],
      stopTimer: null,
      lastProgressAt: 0,
      // A rate handleSampleRateChange announced while the files opened.
      announcedRate: null,
      // Folder names this session picked (see freeBase).
      names: new Set(),
    };
    this.starting = session;
    try {
      if (wantAudio) {
        const rate = this.deps.getAudioRate();
        await this.openSink(session, {
          kind: 'audio', fileBase, extensions: captureExtensions('audio'), rate,
          writer: this.deps.createPcmWriter({ format: audioFormat, sampleRate: rate }),
          label: AUDIO_LABELS[audioFormat] ?? 'WAV',
          folder,
        });
      }
      if (wantIq) {
        const rate = this.deps.getSampleRate();
        // Throws for an unknown format, before any file is opened.
        const datatype = sigmfDatatype(sampleFormat);
        await this.openSink(session, {
          kind: 'iq', fileBase, extensions: captureExtensions('iq', iqFormat), rate,
          writer: this.deps.createIqWriter({ format: iqFormat, sampleRate: rate, datatype }),
          label: IQ_LABELS[iqFormat] ?? 'IQ',
          folder, iqFormat, datatype, sampleFormat,
        });
      }
    } catch (error) {
      this.starting = null;
      await this.abandon(session);
      const denied = error?.name === 'NotAllowedError' || error?.name === 'SecurityError';
      return { ok: false, reason: denied ? 'folderDenied' : 'writeError' };
    }
    // The capture starts at the end of this call: samples flow from the
    // next feed on. The SigMF meta describes sample 0, so its time and
    // centre are taken here, not when the file is finalised, and
    // everything it says is known now, so it goes to disk now: a capture
    // that dies mid-way (tab closed, USB gone) still leaves a valid
    // .sigmf-data + .sigmf-meta pair. It is the last wait, BEFORE the list
    // rows: the stream may end during it (addEntry then refuses and the
    // start is abandoned, no row left 'active' over a dead stream), and a
    // rate change announced during it still counts (`starting` holds
    // until here). An IQ WAV or RF64 header names the same centre and
    // time in its ICMT comment, so its writer is built again with it
    // here and its header goes to disk now, before any sample: the
    // header's length (and the WAV's size limit) is the commented one
    // from the first byte, and stop rewrites it at the same offsets.
    try {
      const startedAt = new Date(this.wallNow()).toISOString();
      const centerHz = this.deps.getCenterHz();
      for (const sink of session.sinks) {
        sink.startedAt = startedAt;
        sink.centerHz = centerHz;
        if (sink.kind === 'iq' && Object.hasOwn(COMMENTED_IQ, sink.iqFormat)) {
          sink.writer = this.deps.createIqWriter({
            format: sink.iqFormat,
            sampleRate: sink.rate,
            datatype: sink.datatype,
            comment: commentFor(centerHz, COMMENTED_IQ[sink.iqFormat], startedAt),
          });
          if (sink.stream) await sink.stream.write({ type: 'write', position: 0, data: sink.writer.header(0) });
        }
        if (sink.metaHandle) await this.writeSigMFMeta(sink);
      }
    } catch {
      this.starting = null;
      await this.abandon(session);
      return { ok: false, reason: 'writeError' };
    }
    this.starting = null;
    // From here to going live nothing waits, except to abandon. A throw
    // (a dep, the list) must not leave the open files so.
    try {
      // The rate may have moved during the awaits. Both checks, because
      // the service may announce a change before the device switches
      // (getSampleRate still old) or switch without a word (only the
      // live rate tells).
      const iq = session.sinks.find(s => s.kind === 'iq');
      if (iq && ((session.announcedRate !== null && !sameRate(session.announcedRate, iq.rate))
        || !sameRate(this.deps.getSampleRate(), iq.rate))) {
        await this.abandon(session);
        return { ok: false, reason: 'rateChanged' };
      }
      for (const sink of session.sinks) {
        sink.entryId = this.deps.addEntry({ fileName: sink.fileName, format: sink.label, kind: sink.kind }).id;
      }
    } catch {
      // A row added before the throw is finished empty, never left
      // 'active' (failSession does the same).
      for (const sink of session.sinks) {
        if (sink.entryId) this.deps.finishEntry(sink.entryId, { durationSec: 0, bytes: 0 });
      }
      await this.abandon(session);
      return { ok: false, reason: 'writeError' };
    }
    this.session = session;
    if (stopAfterMin > 0) {
      session.stopTimer = setTimeout(() => {
        this.stop(session.sinks[0]?.entryId).then(() => this.deps.onAutoStop('time'));
      }, stopAfterMin * 60000);
    }
    return { ok: true };
  }

  /**
   * The first base ("name", "name (2)" … "name (99)") whose every
   * extension is free in the folder and not already picked by this
   * session. The template's name can repeat (a second capture in the
   * same second, or audio + WAV IQ in 'both' mode, which share an
   * extension), and getFileHandle(name, { create: true }) opens an
   * existing file as happily as a new one: its writable then replaces
   * the user's data on close. Extensions and suffixes come from
   * fileNames.js, which the Recording preview reads too.
   */
  async freeBase(session, folder, fileBase, extensions) {
    for (let n = 1; n <= MAX_NAME_TRIES; n++) {
      const base = suffixedBase(fileBase, n);
      const names = extensions.map(ext => `${base}.${ext}`);
      if (names.some(name => session.names.has(name))) continue;
      let free = true;
      for (const name of names) {
        if (await nameTaken(folder, name)) {
          free = false;
          break;
        }
      }
      if (free) {
        for (const name of names) session.names.add(name);
        return base;
      }
    }
    throw new Error(`No free file name for ${fileBase}`);
  }

  /**
   * Open one sink into the session. It joins session.sinks before the
   * first await, so abandon() also finds a file whose open failed
   * halfway. entryId comes later, once start() commits. In a folder
   * the sink only ever writes files it created itself: each one goes
   * into `createdFiles` the moment it exists, and only those names are
   * ever removed. A SigMF sink creates its .sigmf-meta here too, empty,
   * right after the data file: the name is then really ours. start()
   * writes its JSON once the capture goes live, through `metaHandle`,
   * and nothing after that creates a file.
   */
  async openSink(session, {
    kind, fileBase, extensions, rate, writer, label, folder, iqFormat = null, datatype = null, sampleFormat = null,
  }) {
    // `rate` is the rate the header states: finalise and progress use
    // it, never the live rate, which may have moved on by then.
    const sink = {
      kind, fileName: `${fileBase}.${extensions[0]}`, rate, writer, label, entryId: null, iqFormat, datatype, sampleFormat,
      stream: null, metaHandle: null, metaName: null, metaWritten: null, chunks: [], chunkBytes: 0, frames: 0, createdFiles: [],
    };
    session.sinks.push(sink);
    if (folder) {
      const base = await this.freeBase(session, folder, fileBase, extensions);
      sink.fileName = `${base}.${extensions[0]}`;
      const handle = await folder.getFileHandle(sink.fileName, { create: true });
      // The probe found no such name, so this call created the file.
      sink.createdFiles.push(sink.fileName);
      sink.fileHandle = handle;
      sink.stream = await handle.createWritable();
      // A commented IQ header waits for the centre and time it states:
      // start() writes it when the capture goes live, before any sample.
      if (!(kind === 'iq' && Object.hasOwn(COMMENTED_IQ, iqFormat))) {
        await sink.stream.write({ type: 'write', position: 0, data: writer.header(0) });
      }
      if (extensions[1]) {
        const metaName = `${base}.${extensions[1]}`;
        sink.metaHandle = await folder.getFileHandle(metaName, { create: true });
        sink.metaName = metaName;
        sink.createdFiles.push(metaName);
      }
    }
    return sink;
  }

  /** Remove a sink's files, but only the ones this engine created. */
  async removeOwnFile(folder, sink) {
    if (!folder || typeof folder.removeEntry !== 'function') return;
    for (const name of sink.createdFiles) {
      try { await folder.removeEntry(name); } catch { /* the file stays */ }
    }
  }

  /**
   * Undo a start that never went live: close what opened and remove
   * the files it created (best-effort, as cancel() does). They hold a
   * header and no samples. A name that was already taken is never
   * touched: the probe moved this capture to a free one.
   */
  async abandon(session) {
    const folder = this.deps.getFolder();
    for (const sink of session.sinks) {
      try { await sink.stream?.close(); } catch { /* teardown */ }
      await this.removeOwnFile(folder, sink);
    }
    if (session.stopTimer) clearTimeout(session.stopTimer);
  }

  sinkFor(kind) {
    return this.session?.sinks.find(s => s.kind === kind) ?? null;
  }

  /** Post-master mix in (stereo, or mono with right null). */
  feedAudio(left, right) {
    const sink = this.sinkFor('audio');
    if (!sink || !this.session) return;
    if (this.session.gate && !this.deps.isSquelchOpen()) {
      if (!this.session.paused) {
        this.session.paused = true;
        this.deps.setPaused(sink.entryId, true);
      }
      return;
    }
    if (this.session.paused) {
      this.session.paused = false;
      this.deps.setPaused(sink.entryId, false);
    }
    this.append(sink, sink.writer.encode(left, right ?? left), left.length);
  }

  /** Corrected device-rate IQ in (copied at once: USB buffers are borrowed). */
  feedIQ(I, Q) {
    const sink = this.sinkFor('iq');
    if (!sink || !this.session) return;
    this.append(sink, sink.writer.encode(I, Q), I.length);
  }

  append(sink, bytes, frames) {
    // The container's ceiling: a block that would cross maxFrames
    // lands only up to it (encoded bytes are frame-aligned), and the
    // session stops with the file full but valid.
    const room = sink.writer.maxFrames - sink.frames;
    const atLimit = frames >= room;
    if (atLimit) {
      frames = Math.max(0, room);
      bytes = bytes.subarray(0, frames * sink.writer.bytesPerFrame);
    }
    sink.frames += frames;
    if (sink.stream) {
      if (bytes.length > 0) {
        sink.stream.write({ type: 'write', data: bytes }).catch(() => this.failSession());
      }
    } else {
      sink.chunks.push(bytes);
      sink.chunkBytes += bytes.length;
      sink.headerLen = sink.writer.header(0).length;
      if (!atLimit && sink.chunkBytes + sink.headerLen > this.deps.memoryCapBytes) {
        this.stop(sink.entryId).then(() => this.deps.onAutoStop('size'));
        return;
      }
    }
    if (atLimit) {
      this.stop(sink.entryId).then(() => this.deps.onAutoStop('sizeLimit'));
      return;
    }
    const now = this.now();
    if (now - this.session.lastProgressAt >= PROGRESS_INTERVAL_MS) {
      this.session.lastProgressAt = now;
      this.emitProgress(sink);
    }
  }

  emitProgress(sink) {
    const headerLen = sink.stream ? sink.writer.header(0).length : (sink.headerLen ?? 0);
    const payload = sink.stream ? sink.frames * sink.writer.bytesPerFrame : sink.chunkBytes;
    this.deps.progressEntry(sink.entryId, {
      durationSec: Math.floor(sink.frames / sink.rate),
      bytes: headerLen + payload,
    });
  }

  /**
   * The device rate is about to change (or just did). A capture's
   * header states one rate for the whole file, so an IQ sink recorded
   * at another rate stops here, finalised at its own rate, and the
   * service hears 'rateChanged'. Audio is resampled to a fixed rate
   * and records on. A session still opening its files is told too: its
   * start() then refuses with 'rateChanged'. Rates compare as numbers
   * within 1 Hz; a non-number is no change. Resolves true when it
   * stopped a live session.
   */
  async handleSampleRateChange(newRate) {
    const rate = Number(newRate);
    if (!Number.isFinite(rate)) return false;
    if (this.starting) {
      this.starting.announcedRate = rate;
      return false;
    }
    const sink = this.sinkFor('iq');
    if (!sink || sameRate(sink.rate, rate)) return false;
    const stopped = await this.stop(sink.entryId);
    if (stopped) this.deps.onAutoStop('rateChanged');
    return stopped;
  }

  failSession() {
    // A streaming write died mid-capture (disk full, handle revoked):
    // close what we can and finish the entries with what landed.
    const session = this.session;
    if (!session) return;
    this.session = null;
    if (session.stopTimer) clearTimeout(session.stopTimer);
    for (const sink of session.sinks) {
      sink.stream?.close().catch(() => {});
      this.deps.finishEntry(sink.entryId, { durationSec: 0, bytes: 0 });
    }
    this.deps.onAutoStop('writeError');
  }

  /**
   * Stop a session by any of its entry ids (both mode shares one).
   * Folder files land on disk; memory files auto-download (the
   * Downloads fallback) and stay playable until discarded.
   *
   * The session ends at once; its files are finished after, one by one
   * (seconds for a big IQ file), so every row is marked saving first:
   * the controls show "Saving…" instead of a frozen timer meanwhile. A
   * file that cannot be finished (finalizeSink threw: a Blob too big
   * for memory, a header that will not build) never leaves its row
   * 'active', which would block every Record control for the session:
   * it is finished as failed, the other files are still finished, and
   * the write failure is reported once, as soon as it happens (before a
   * later file's row finishes, so the strip never says "saved" for a
   * session that lost a file). Resolves true; never rejects for a file.
   */
  async stop(id) {
    const session = this.session;
    if (!session || !session.sinks.some(s => s.entryId === id)) return false;
    this.session = null;
    if (session.stopTimer) clearTimeout(session.stopTimer);
    for (const sink of session.sinks) this.deps.setSaving?.(sink.entryId);
    let reported = false;
    for (const sink of session.sinks) {
      try {
        await this.finalizeSink(sink);
      } catch {
        this.abandonSink(sink);
        if (!reported) {
          reported = true;
          this.deps.onAutoStop('writeError');
        }
      }
    }
    return true;
  }

  /**
   * What is left of a sink whose finalize threw: its stream closed (best
   * effort) and its row finished as failed, unless the row was finished
   * already (a download that failed after it: the bytes are kept, and
   * Download tries again).
   */
  abandonSink(sink) {
    if (sink.finished) return;
    sink.finished = true;
    sink.chunks = [];
    try {
      sink.stream?.close().catch(() => {});
    } catch { /* teardown */ }
    try {
      this.deps.finishEntry(sink.entryId, {
        durationSec: Math.floor(sink.frames / sink.rate) || 0,
        bytes: 0,
        failed: true,
      });
    } catch { /* the list is the service's; nothing more to do here */ }
  }

  async finalizeSink(sink) {
    const rate = sink.rate;
    if (sink.stream) {
      try {
        await sink.stream.write({ type: 'write', position: 0, data: sink.writer.header(sink.frames) });
        await sink.stream.close();
      } catch { /* finalize best-effort; the file may be short */ }
      if (sink.iqFormat === 'sigmf') await this.writeSigMFMeta(sink);
      this.finished.set(sink.entryId, {
        kind: sink.kind,
        fileName: sink.fileName,
        fileHandle: sink.fileHandle ?? null,
        metaHandle: sink.metaHandle,
        metaName: sink.metaName,
        known: this.knownOf(sink),
      });
      this.deps.finishEntry(sink.entryId, {
        durationSec: Math.floor(sink.frames / rate),
        bytes: sink.writer.header(sink.frames).length + sink.frames * sink.writer.bytesPerFrame,
      });
      sink.finished = true;
      return;
    }
    const header = sink.writer.header(sink.frames);
    const blob = new Blob([header, ...sink.chunks], { type: 'audio/wav' });
    // The Blob holds the bytes now; keeping the chunks too would pin a
    // second copy (up to the 200 MB cap) until the file is discarded.
    sink.chunks = [];
    this.finished.set(sink.entryId, { kind: sink.kind, fileName: sink.fileName, blob, known: this.knownOf(sink) });
    this.deps.finishEntry(sink.entryId, {
      durationSec: Math.floor(sink.frames / rate),
      bytes: blob.size,
    });
    sink.finished = true;
    this.deps.downloadBlob(blob, sink.fileName);
  }

  /**
   * Write the .sigmf-meta that openSink created (empty) at start,
   * through the handle kept from then: no handle is opened here, so a
   * file of that name could only be ours. Called when the capture goes
   * live and again at stop, which rewrites it only when the text
   * differs from what is on disk (today nothing in it changes, so stop
   * writes only if the start-time write failed). Best-effort: a meta
   * that cannot be written never stops the capture.
   */
  async writeSigMFMeta(sink) {
    if (!sink.metaHandle) return;
    const text = sigmfMeta({
      sampleRate: sink.rate,
      centerHz: sink.centerHz,
      startedAt: sink.startedAt,
      datatype: sink.datatype ?? 'cu8',
      description: `ATS Mini Controller capture of ${sink.fileName}`,
    });
    if (text === sink.metaWritten) return;
    try {
      const stream = await sink.metaHandle.createWritable();
      await stream.write(text);
      await stream.close();
      sink.metaWritten = text;
    } catch { /* the data file stands alone; stop tries again */ }
  }

  /**
   * What an IQ capture knew when it started, kept with the finished
   * file so it reopens as a source with no dialog: the container, the
   * payload's sample format (the container's own for WAV and RF64, the
   * source's for SigMF), the rate the header states, the centre and the
   * time of sample 0. Null for audio.
   */
  knownOf(sink) {
    if (sink.kind !== 'iq') return null;
    return {
      container: IQ_CONTAINERS[sink.iqFormat] ?? null,
      sampleFormat: COMMENTED_IQ[sink.iqFormat] ?? sink.sampleFormat ?? 'cu8',
      sampleRate: sink.rate,
      centreHz: sink.centerHz,
      startedAt: sink.startedAt,
    };
  }

  /**
   * A finished IQ row as a file source (the Recordings row's "Open as
   * source"): `{ files, known }`, the data File first and, for SigMF, the
   * meta File after it, each named as on disk, plus a copy of knownOf().
   * Folder files are read back through the handles the capture kept
   * (getFile()), a Downloads file from its Blob. Null for an unknown,
   * discarded, audio or still-recording row, and when a file can no longer
   * be read (moved, changed on disk, the permission gone). Never rejects.
   */
  async finishedSource(id) {
    const file = this.finished.get(id);
    if (!file || file.kind !== 'iq' || !file.known) return null;
    try {
      const files = [];
      if (file.blob) {
        files.push(new File([file.blob], file.fileName, { type: file.blob.type }));
      } else if (file.fileHandle) {
        files.push(asFile(await file.fileHandle.getFile(), file.fileName));
      } else {
        return null;
      }
      if (file.known.container === 'sigmf') {
        if (!file.metaHandle) return null;
        files.push(asFile(await file.metaHandle.getFile(), file.metaName));
      }
      return { files, known: { ...file.known } };
    } catch {
      return null;
    }
  }

  getFinishedBlob(id) {
    return this.finished.get(id)?.blob ?? null;
  }

  /**
   * Abort a running session: no file, no finish, no download (Delete
   * on an active row). Folder partials are removed best-effort.
   */
  async cancel(id) {
    const session = this.session;
    if (!session || !session.sinks.some(s => s.entryId === id)) return false;
    this.session = null;
    if (session.stopTimer) clearTimeout(session.stopTimer);
    const folder = this.deps.getFolder();
    for (const sink of session.sinks) {
      try { await sink.stream?.close(); } catch { /* teardown */ }
      await this.removeOwnFile(folder, sink);
    }
    return true;
  }

  activeEntryIds() {
    return this.session ? this.session.sinks.map(s => s.entryId) : [];
  }

  /**
   * Play a finished audio file (toggles) through an element. An IQ row
   * does not play here: it opens as a file source instead
   * (finishedSource), so play(id) answers false for it.
   */
  async play(id) {
    const file = this.finished.get(id);
    if (!file || file.kind !== 'audio' || !file.blob) return false;
    if (this.playingId === id) {
      this.stopPlayback();
      return true;
    }
    this.stopPlayback();
    const url = this.deps.createUrl(file.blob);
    const player = this.deps.createAudio(url);
    this.player = player;
    this.playerUrl = url;
    // play() settles later: a browser that will not play it (no decoder,
    // an autoplay rule) rejects then. The row goes back to Play and the
    // user hears why, instead of an unhandled rejection under a Stop
    // face that plays nothing. A play() that our own Stop cut short (the
    // player is not this one any more) is no error.
    let playing;
    try {
      playing = player.play();
    } catch (error) {
      playing = Promise.reject(error);
    }
    Promise.resolve(playing).catch(() => {
      if (this.player !== player) return;
      this.stopPlayback();
      this.deps.onPlayError('audio');
    });
    this.playingId = id;
    this.deps.setPlaying(id, true);
    return true;
  }

  /** Stop the audio element playing a finished row, if any. */
  stopPlayback() {
    if (this.playingId) this.deps.setPlaying(this.playingId, false);
    this.playingId = null;
    try { this.player?.pause(); } catch { /* teardown */ }
    this.player = null;
    if (this.playerUrl) {
      this.deps.revokeUrl(this.playerUrl);
      this.playerUrl = null;
    }
  }

  /** Re-download a finished file (folder files are re-read). */
  async download(id) {
    const file = this.finished.get(id);
    if (!file) return false;
    if (file.blob) {
      this.deps.downloadBlob(file.blob, file.fileName);
      return true;
    }
    if (file.fileHandle) {
      try {
        const blob = await file.fileHandle.getFile();
        this.deps.downloadBlob(blob, file.fileName);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  /** Drop a finished file's bytes (the list entry is the service's). */
  discard(id) {
    if (this.playingId === id) this.stopPlayback();
    this.finished.delete(id);
  }

  /**
   * Arm a one-shot schedule entry: fires onScheduleFire at startUtc,
   * onScheduleExpired when the window has passed. Re-arming replaces
   * the pending one. The two "now" cases differ on purpose: a window
   * that has already ended expires SYNCHRONOUSLY, inside armSchedule;
   * a window that is open right now fires through a zero-delay timer,
   * on the next task, so the capture never starts inside the caller's
   * own re-arm.
   * Wall clock throughout (startUtc is UTC). A far start waits in
   * MAX_TIMER_MS chunks, and every wake re-reads the clock, so a
   * machine that slept through the window expires the entry instead
   * of starting a capture after its end. State is cleared before each
   * callback: the service re-arms its next entry from inside them.
   */
  armSchedule(entry) {
    this.disarmSchedule();
    const start = Date.parse(entry.startUtc);
    const end = start + entry.minutes * 60000;
    // `!(end > now)` also expires a NaN start or duration.
    if (!(end > this.wallNow())) {
      this.deps.onScheduleExpired(entry);
      return;
    }
    this.schedEntry = entry;
    const wake = () => {
      this.schedTimer = null;
      const now = this.wallNow();
      if (!(end > now)) {
        this.schedEntry = null;
        this.deps.onScheduleExpired(entry);
      } else if (start <= now) {
        this.schedEntry = null;
        this.deps.onScheduleFire(entry);
      } else {
        this.schedTimer = setTimeout(wake, Math.min(start - now, MAX_TIMER_MS));
      }
    };
    this.schedTimer = setTimeout(wake, Math.min(Math.max(0, start - this.wallNow()), MAX_TIMER_MS));
  }

  disarmSchedule() {
    if (this.schedTimer) clearTimeout(this.schedTimer);
    this.schedTimer = null;
    this.schedEntry = null;
  }
}
