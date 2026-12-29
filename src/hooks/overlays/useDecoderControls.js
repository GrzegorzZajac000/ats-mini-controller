'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import useDecoderEngine from '@/components/DecoderPanel/useDecoderEngine';

export const DECODER_MODES = ['cw', 'rtty', 'ft8', 'sstv'];
export const DECODER_MAX_FREQ = 3200;
export const RTTY_BAUDS = [45.45, 50, 75];
export const RTTY_SHIFTS = [170, 450, 850];

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');

const download = (blob, name) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
};

/**
 * Everything around the digital-mode decoder engine: the mode, its settings
 * (CW pitch, RTTY baud/shift/centre/reverse), the pinned text log, the
 * waterfall marker, copy/download/save. Shared by the current UI's
 * DecoderPanel and the redesign's DecoderDialog; moved here unchanged from
 * DecoderPanel.js. The engine runs only while `active`.
 */
export default function useDecoderControls({ active, audioStreamRef }) {
  const [mode, setMode] = useState('cw');
  const [cwPitch, setCwPitch] = useState(700);
  const [rttyBaud, setRttyBaud] = useState(45.45);
  const [rttyShift, setRttyShift] = useState(170);
  const [rttyCenter, setRttyCenter] = useState(2210);
  const [rttyReverse, setRttyReverse] = useState(false);
  const [copied, setCopied] = useState(false);

  const sstvCanvasRef = useRef(null);
  const textAreaRef = useRef(null);
  const pinnedRef = useRef(true);

  const engine = useDecoderEngine({
    active,
    audioStreamRef,
    mode,
    settings: { cwPitch, rttyBaud, rttyShift, rttyCenter, rttyReverse },
    sstvCanvasRef,
  });
  const { text } = engine;

  // Auto-scroll the text log unless the user scrolled up (pin behavior).
  useEffect(() => {
    const el = textAreaRef.current;
    if (el && pinnedRef.current) el.scrollTop = el.scrollHeight;
  }, [text]);

  const onTextScroll = useCallback(event => {
    const el = event.currentTarget;
    pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  }, []);

  const onPickFreq = useCallback(freq => {
    const clamped = Math.max(200, Math.min(DECODER_MAX_FREQ, freq));
    if (mode === 'cw') setCwPitch(clamped);
    else if (mode === 'rtty') setRttyCenter(clamped);
  }, [mode]);

  const copyText = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be unavailable; the download button still works.
    }
  }, [text]);

  const downloadText = useCallback(() => {
    download(new Blob([text], { type: 'text/plain' }), `decoded-${mode}-${stamp()}.txt`);
  }, [text, mode]);

  const saveSstvPng = useCallback(() => {
    const canvas = sstvCanvasRef.current;
    if (!canvas) return;
    canvas.toBlob(blob => {
      if (blob) download(blob, `sstv-${stamp()}.png`);
    });
  }, []);

  const markerFreq = mode === 'cw' ? cwPitch : mode === 'rtty' ? rttyCenter : null;

  return {
    ...engine,
    mode, setMode,
    cwPitch, setCwPitch, rttyBaud, setRttyBaud, rttyShift, setRttyShift,
    rttyCenter, setRttyCenter, rttyReverse, setRttyReverse,
    copied, sstvCanvasRef, textAreaRef, onTextScroll, onPickFreq,
    copyText, downloadText, saveSstvPng, markerFreq,
    running: engine.audioState === 'running',
  };
}
