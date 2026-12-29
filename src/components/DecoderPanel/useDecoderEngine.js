'use client';

// Audio + decoder wiring for the DecoderPanel. Owns the AudioContext,
// the capture AudioWorklet, an AnalyserNode (for the waterfall) and the
// active decoder instance. All heavy decoder code is imported dynamically
// so it stays out of the startup bundle together with the panel itself.
//
// Text is accumulated in a ref and flushed to React state at most twice
// per second — the decoded-text area is an aria-live region, and a slow
// flush keeps screen readers from being flooded (WCAG 4.1.3 friendly).

import { useState, useEffect, useRef, useCallback } from 'react';

const TEXT_FLUSH_MS = 700;
const TEXT_CAP = 20000;
const STATS_MS = 500;
const FT8_SLOT_MS = 15000;

export default function useDecoderEngine({ active, audioStreamRef, mode, settings, sstvCanvasRef }) {
  const [audioState, setAudioState] = useState('none'); // none | starting | running
  const [sampleRate, setSampleRate] = useState(0);
  const [text, setText] = useState('');
  const [stats, setStats] = useState({});
  const analyserRef = useRef(null);

  const ctxRef = useRef(null);
  const textRef = useRef('');
  const textDirtyRef = useRef(false);
  const onPcmRef = useRef(null);
  const statsRef = useRef({});

  const appendText = useCallback(fragment => {
    if (!fragment) return;
    let next = textRef.current + fragment;
    if (next.length > TEXT_CAP) next = next.slice(next.length - TEXT_CAP);
    textRef.current = next;
    textDirtyRef.current = true;
  }, []);

  const clearText = useCallback(() => {
    textRef.current = '';
    textDirtyRef.current = false;
    setText('');
  }, []);

  // ---- Audio graph -------------------------------------------------------
  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    let ctx = null;
    let workletNode = null;
    let source = null;
    let pollTimer = null;
    // The stream the graph is currently built around (null = not running).
    let liveStream = null;
    let busy = false;
    let failed = false;

    const teardown = () => {
      if (workletNode) workletNode.port.onmessage = null;
      analyserRef.current = null;
      ctxRef.current = null;
      if (ctx) ctx.close();
      ctx = null;
      workletNode = null;
      source = null;
      liveStream = null;
      setAudioState('none');
      setSampleRate(0);
    };

    const start = async stream => {
      try {
        setAudioState('starting');
        ctx = new AudioContext();
        ctxRef.current = ctx;
        await ctx.audioWorklet.addModule('/decoder-capture-worklet.js');
        if (cancelled) {
          ctx.close();
          return;
        }
        await ctx.resume();
        source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 4096;
        analyser.smoothingTimeConstant = 0.4;
        source.connect(analyser);
        analyserRef.current = analyser;

        workletNode = new AudioWorkletNode(ctx, 'decoder-capture', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
        });
        source.connect(workletNode);
        // Pull the worklet through the graph without audible output.
        const sink = ctx.createGain();
        sink.gain.value = 0;
        workletNode.connect(sink);
        sink.connect(ctx.destination);
        workletNode.port.onmessage = event => {
          if (onPcmRef.current) onPcmRef.current(event.data);
        };

        setSampleRate(ctx.sampleRate);
        setAudioState('running');
        liveStream = stream;
      } catch {
        failed = true;
        setAudioState('none');
      }
    };

    // The SoundPopup flow may be completed while the panel is already open,
    // so poll for the stream instead of requiring a fixed order. The poll
    // keeps running afterwards: the audio drawer can stop capture or switch
    // input device, which replaces the MediaStream the graph was built on.
    // The poll starts async (timeout 0) so the effect body itself sets no state.
    const poll = async () => {
      pollTimer = null;
      const stream = audioStreamRef.current;
      if (liveStream) {
        if (stream !== liveStream || !liveStream.active) teardown();
      } else if (!busy) {
        if (stream && stream.active) {
          busy = true;
          await start(stream);
          busy = false;
        } else {
          setAudioState('none');
        }
      }
      if (!cancelled && !failed) pollTimer = setTimeout(poll, 700);
    };
    pollTimer = setTimeout(poll, 0);

    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
      teardown();
    };
  }, [active, audioStreamRef]);

  // ---- Decoder instance --------------------------------------------------
  const { cwPitch, rttyBaud, rttyShift, rttyCenter, rttyReverse } = settings;
  useEffect(() => {
    if (!active || audioState !== 'running' || !sampleRate) return undefined;
    let disposed = false;
    let decoder = null;
    let ft8Buffers = [];
    let ft8BufferedSamples = 0;
    let ft8Slot = Math.floor(Date.now() / FT8_SLOT_MS);
    let ft8Busy = false;
    let sstvLines = 0;
    let sstvModeName = null;
    let sstvComplete = false;

    const setup = async () => {
      if (mode === 'cw') {
        const { default: CwDecoder } = await import('@/decoders/CwDecoder.js');
        if (disposed) return;
        decoder = new CwDecoder({ sampleRate, pitch: cwPitch });
        onPcmRef.current = pcm => {
          appendText(decoder.process(pcm));
          statsRef.current = { snrDb: decoder.snrDb, wpm: decoder.wpm };
        };
      } else if (mode === 'rtty') {
        const { default: RttyDecoder } = await import('@/decoders/RttyDecoder.js');
        if (disposed) return;
        decoder = new RttyDecoder({
          sampleRate,
          baud: rttyBaud,
          shift: rttyShift,
          centerFreq: rttyCenter,
          reverse: rttyReverse,
        });
        onPcmRef.current = pcm => {
          appendText(decoder.process(pcm));
          statsRef.current = { snrDb: decoder.snrDb };
        };
      } else if (mode === 'sstv') {
        const { default: SstvDecoder } = await import('@/decoders/sstv/SstvDecoder.js');
        if (disposed) return;
        decoder = new SstvDecoder({
          sampleRate,
          onLine: (y, rgbRow, sstvMode) => {
            sstvLines = y + 1;
            sstvModeName = sstvMode.name;
            const canvas = sstvCanvasRef.current;
            if (!canvas) return;
            if (canvas.width !== sstvMode.width || canvas.height !== sstvMode.height) {
              canvas.width = sstvMode.width;
              canvas.height = sstvMode.height;
              sstvComplete = false;
            }
            const c2d = canvas.getContext('2d');
            const row = c2d.createImageData(sstvMode.width, 1);
            for (let x = 0; x < sstvMode.width; x++) {
              row.data[x * 4] = rgbRow[x * 3];
              row.data[x * 4 + 1] = rgbRow[x * 3 + 1];
              row.data[x * 4 + 2] = rgbRow[x * 3 + 2];
              row.data[x * 4 + 3] = 255;
            }
            c2d.putImageData(row, 0, y);
          },
          onComplete: () => {
            sstvComplete = true;
          },
        });
        onPcmRef.current = pcm => {
          decoder.process(pcm);
          statsRef.current = {
            sstvState: decoder.state,
            sstvMode: sstvModeName,
            sstvLine: sstvLines,
            sstvTotal: decoder.mode ? decoder.mode.height : null,
            sstvComplete,
          };
        };
      } else if (mode === 'ft8') {
        const { decodeFt8 } = await import('@/decoders/ft8/decode.js');
        if (disposed) return;
        onPcmRef.current = pcm => {
          ft8Buffers.push(pcm);
          ft8BufferedSamples += pcm.length;
          const slot = Math.floor(Date.now() / FT8_SLOT_MS);
          statsRef.current = {
            ft8SlotProgress: (Date.now() % FT8_SLOT_MS) / FT8_SLOT_MS,
            ft8Busy,
          };
          if (slot === ft8Slot) return;
          ft8Slot = slot;
          // Slot rolled over: decode the collected window off the hot path.
          const buffers = ft8Buffers;
          const total = ft8BufferedSamples;
          ft8Buffers = [];
          ft8BufferedSamples = 0;
          if (ft8Busy || total < sampleRate * 13) return;
          ft8Busy = true;
          setTimeout(() => {
            try {
              const window = new Float32Array(total);
              let off = 0;
              for (const b of buffers) {
                window.set(b, off);
                off += b.length;
              }
              const results = decodeFt8(window, sampleRate);
              if (!disposed && results.length > 0) {
                const time = new Date().toISOString().slice(11, 19);
                appendText(results
                  .map(r => `${time}  ${Math.round(r.freqHz).toString().padStart(4)} Hz  ${r.text}\n`)
                  .join(''));
              }
            } finally {
              ft8Busy = false;
            }
          }, 30);
        };
      }
    };
    setup();

    return () => {
      disposed = true;
      onPcmRef.current = null;
      if (decoder && typeof decoder.flush === 'function') {
        appendText(decoder.flush());
      }
      statsRef.current = {};
    };
  }, [active, audioState, sampleRate, mode, cwPitch, rttyBaud, rttyShift, rttyCenter, rttyReverse, appendText, sstvCanvasRef]);

  // Live CW pitch changes without resetting the decoder would be nicer, but
  // recreating on settings change (above) keeps the logic simple and the
  // decoder adapts within a second anyway.

  // ---- Rate-limited text + stats flush ----------------------------------
  useEffect(() => {
    if (!active) return undefined;
    const textTimer = setInterval(() => {
      if (textDirtyRef.current) {
        textDirtyRef.current = false;
        setText(textRef.current);
      }
    }, TEXT_FLUSH_MS);
    const statsTimer = setInterval(() => {
      setStats({ ...statsRef.current });
    }, STATS_MS);
    return () => {
      clearInterval(textTimer);
      clearInterval(statsTimer);
    };
  }, [active]);

  return { audioState, sampleRate, analyserRef, text, stats, clearText };
}
