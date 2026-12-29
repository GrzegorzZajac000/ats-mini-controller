'use client';
import { useState, useRef, useEffect, useCallback } from 'react';
import eventBus from '@/class/EventBus';
import { t } from '@/i18n/t';

const TICK_MS = 500;
const FLUSH_TIMEOUT_MS = 500;

/**
 * Saves a finished recording. Tries the File System Access API first (real
 * "Save as" dialog); it needs transient user activation, which auto-finalized
 * recordings (audio device lost) don't have — those fall through to a plain
 * anchor download, as do non-supporting browsers.
 * @async
 * @param {Blob} blob - Assembled recording
 * @param {string} filename - Suggested filename
 * @param {string} mimeType - e.g. 'audio/mpeg'
 * @param {string} extension - e.g. 'mp3'
 * @returns {Promise<boolean>} false when the user cancelled the picker
 */
const saveRecordingBlob = async (blob, filename, mimeType, extension) => {
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: 'Audio', accept: { [mimeType]: [`.${extension}`] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return true;
    } catch (err) {
      if (err && err.name === 'AbortError') return false; // user cancelled
      // SecurityError (no user activation) etc. — use the anchor fallback.
    }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return true;
};

/**
 * Records the radio audio stream (the getUserMedia stream owned by useAudio)
 * to an MP3 or WAV file. PCM is captured with an AudioWorklet and encoded
 * incrementally in small chunks, so long recordings never hold raw Float32
 * audio in memory. The encoder module (and lamejs) is dynamically imported
 * when recording starts — it stays out of the startup bundle.
 * @param {Object} audioStreamRef - Ref holding the live MediaStream (from useAudio)
 * @param {Function} showToast - Toast dispatcher from useToast
 * @returns {Object} Recording state + stable start/stop handlers
 */
export default function useAudioRecording(audioStreamRef, showToast) {
  const [isRecording, setIsRecording] = useState(false);
  const [recordFormat, setRecordFormat] = useState('mp3');
  const [recordElapsedSec, setRecordElapsedSec] = useState(0);
  const [recordBytes, setRecordBytes] = useState(0);
  const sessionRef = useRef(null);
  // Synchronous re-entrancy guard: sessionRef is only set after several
  // awaits, so a double-click could otherwise start two capture graphs.
  const startingRef = useRef(false);
  // Latest finalize impl for timer/track callbacks (avoids re-arming them).
  const finalizeRef = useRef(null);
  // Last status frame — read at record start for the auto filename. Kept
  // through serial disconnects: the audio cable is independent of serial, so
  // the last known frequency/mode is still the best available label.
  const statusRef = useRef(null);

  useEffect(() => {
    const onStatus = data => { statusRef.current = data; };
    eventBus.on('serialLog', onStatus);
    return () => eventBus.off('serialLog', onStatus);
  }, []);

  // A closed tab cannot finalize the MP3/WAV — warn before unload.
  useEffect(() => {
    if (!isRecording) return undefined;
    const onBeforeUnload = e => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isRecording]);

  // Unmount: tear the graph down without saving (nothing to await here).
  useEffect(() => () => {
    const s = sessionRef.current;
    if (s) {
      clearInterval(s.timer);
      try { s.ctx.close(); } catch { /* already closed */ }
      sessionRef.current = null;
    }
  }, []);

  const finalize = useCallback(async auto => {
    const s = sessionRef.current;
    if (!s || s.finishing) return;
    s.finishing = true;
    clearInterval(s.timer);
    s.track.removeEventListener('ended', s.onEnded);
    if (auto) showToast(t('audio.recordingAutoStopped'), 'info', 5000);

    // Ask the worklet for its buffered tail, then tear the graph down.
    try {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, FLUSH_TIMEOUT_MS);
        s.onFlushed = () => {
          clearTimeout(timer);
          resolve();
        };
        s.node.port.postMessage('flush');
      });
    } catch { /* keep what was captured */ }
    s.finished = true; // ignore any late worklet messages
    try {
      s.source.disconnect();
      s.node.disconnect();
    } catch { /* graph may already be gone */ }
    try { await s.ctx.close(); } catch { /* already closed */ }

    sessionRef.current = null;
    setIsRecording(false);
    setRecordElapsedSec(0);
    setRecordBytes(0);

    try {
      const { parts } = s.encoder.finish();
      const blob = new Blob(parts, { type: s.encoder.mimeType });
      const saved = await saveRecordingBlob(
        blob, s.filename, s.encoder.mimeType, s.encoder.extension
      );
      if (saved) {
        showToast(t('audio.recordingSaved', { filename: s.filename }), 'success', 6000);
      } else {
        showToast(t('audio.recordingSaveCancelled'), 'info', 5000);
      }
    } catch {
      showToast(t('audio.recordingSaveFailed'), 'error', 6000);
    }
  }, [showToast]);

  useEffect(() => {
    finalizeRef.current = finalize;
  }, [finalize]);

  const startRecording = useCallback(async () => {
    if (sessionRef.current || startingRef.current) return;
    const stream = audioStreamRef.current;
    const track = stream && stream.getAudioTracks().find(tr => tr.readyState === 'live');
    if (!track) {
      showToast(t('audio.recordingNoAudio'), 'error', 5000);
      return;
    }

    startingRef.current = true;
    let ctx = null;
    try {
      const [{ createEncoder, buildRecordingFilename }, { WORKLET_NAME, getRecorderWorkletUrl }] =
        await Promise.all([
          import('@/functions/audioEncoding'),
          import('@/functions/recorderWorklet'),
        ]);

      const settings = track.getSettings ? track.getSettings() : {};
      const channels = Math.min(2, Math.max(1, settings.channelCount || 1));
      // Fixed 48 kHz (Chrome resamples the stream): MP3 only allows MPEG
      // sample rates, and some output devices default to 96/192 kHz.
      ctx = new AudioContext({ sampleRate: 48000 });
      await ctx.audioWorklet.addModule(getRecorderWorkletUrl());
      const encoder = await createEncoder(recordFormat, { channels, sampleRate: ctx.sampleRate });
      const source = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, WORKLET_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: channels,
        channelCountMode: 'explicit',
        processorOptions: { channels },
      });

      const session = {
        ctx, source, node, track, encoder,
        filename: buildRecordingFilename(statusRef.current, encoder.extension),
        bytes: 0,
        finishing: false,
        finished: false,
        startedAt: Date.now(),
        onEnded: () => finalizeRef.current(true),
        onFlushed: null,
      };

      node.port.onmessage = e => {
        const data = e.data;
        if (!data || session.finished) return;
        if (data.done) {
          if (session.onFlushed) session.onFlushed();
          return;
        }
        if (data.buffers) session.bytes = encoder.encode(data.buffers);
      };

      await ctx.resume();
      source.connect(node);
      // The worklet writes no output (silence), but connecting it keeps the
      // graph pulled so process() is guaranteed to run.
      node.connect(ctx.destination);

      track.addEventListener('ended', session.onEnded);
      session.timer = setInterval(() => {
        setRecordElapsedSec(Math.floor((Date.now() - session.startedAt) / 1000));
        setRecordBytes(session.bytes);
        // A programmatic track.stop() (Cancel in the sound popup) fires no
        // 'ended' event, so poll readyState as well.
        if (session.track.readyState === 'ended') finalizeRef.current(true);
      }, TICK_MS);

      sessionRef.current = session;
      setIsRecording(true);
      setRecordElapsedSec(0);
      setRecordBytes(0);
    } catch {
      if (ctx) {
        try { await ctx.close(); } catch { /* already closed */ }
      }
      showToast(t('audio.recordingStartFailed'), 'error', 6000);
    } finally {
      startingRef.current = false;
    }
  }, [audioStreamRef, recordFormat, showToast]);

  const stopRecording = useCallback(() => finalize(false), [finalize]);

  return {
    isRecording,
    recordFormat,
    setRecordFormat,
    recordElapsedSec,
    recordBytes,
    startRecording,
    stopRecording,
  };
}
