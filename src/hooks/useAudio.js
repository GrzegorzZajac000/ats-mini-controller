'use client';
import { useState, useRef, useEffect, useCallback } from 'react';
import { t } from '@/i18n/t';

// Line-in from the radio is a clean audio signal — the voice-call DSP
// (echo cancellation / noise suppression / auto gain) only degrades it, so
// it's disabled. Stereo is requested; the retry drops to permissive audio
// when a device rejects the exact constraints.
const captureConstraints = deviceId => ({
  audio: {
    deviceId: deviceId ? { exact: deviceId } : undefined,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: 2,
  },
});

export default function useAudio() {
  const [showSoundPopup, setShowSoundPopup] = useState(false);
  const [micError, setMicError] = useState('');
  // True while a live capture stream exists — gates the record button and the
  // in/out device selectors.
  const [audioActive, setAudioActive] = useState(false);
  const [inputDevices, setInputDevices] = useState([]);
  const [outputDevices, setOutputDevices] = useState([]);
  const [inputId, setInputId] = useState('');
  // '' = the browser/system default output (setSinkId('')).
  const [outputId, setOutputId] = useState('');
  const [outputSupported] = useState(
    () => typeof window !== 'undefined'
      && typeof window.HTMLMediaElement !== 'undefined'
      && 'setSinkId' in window.HTMLMediaElement.prototype
  );
  const audioRef = useRef(null);
  const audioStreamRef = useRef(null);
  // Read inside stream callbacks so re-attaching a stream can re-apply the
  // chosen sink without stale-closure issues.
  const outputIdRef = useRef('');

  useEffect(() => {
    return () => {
      if (audioStreamRef.current) {
        audioStreamRef.current.getTracks().forEach(track => track.stop());
        audioStreamRef.current = null;
      }
    };
  }, []);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setInputDevices(devices.filter(d => d.kind === 'audioinput'));
      setOutputDevices(devices.filter(d => d.kind === 'audiooutput'));
    } catch { /* labels just stay empty */ }
  }, []);

  // Point the monitor element at the chosen output sink. Errors are surfaced
  // (a stale/absent device id, or a browser refusal) instead of swallowed, so
  // "I picked my headphones but hear nothing" is diagnosable.
  const applySink = useCallback(async id => {
    const el = audioRef.current;
    if (!el || typeof el.setSinkId !== 'function') return;
    try {
      await el.setSinkId(id || '');
      setMicError('');
    } catch {
      setMicError(t('audio.outputFailed'));
    }
  }, []);

  // Route a fresh capture stream into state + the monitor element and wire the
  // external-loss listener (the audio cable is independent of serial).
  // `requestedId` is the device the user asked for — the select reflects that
  // choice even when the track reports a different id.
  const attachStream = useCallback((stream, requestedId) => {
    if (audioStreamRef.current && audioStreamRef.current !== stream) {
      audioStreamRef.current.getTracks().forEach(track => track.stop());
    }
    audioStreamRef.current = stream;
    setAudioActive(true);
    const track = stream.getAudioTracks()[0];
    const settings = track && track.getSettings ? track.getSettings() : {};
    setInputId(requestedId || settings.deviceId || '');
    if (track) {
      // External loss (device unplugged) fires 'ended'; the guard keeps a
      // stale listener from a replaced stream from flipping the flag off
      // after a new stream went live.
      track.addEventListener('ended', () => {
        if (audioStreamRef.current === stream) setAudioActive(false);
      });
    }
    if (audioRef.current) {
      audioRef.current.srcObject = stream;
      audioRef.current.play().catch(() => setMicError(t('audio.playbackBlocked')));
      // srcObject changed — re-assert the chosen sink on the element.
      applySink(outputIdRef.current);
    }
  }, [applySink]);

  const acquire = useCallback(async deviceId => {
    setMicError('');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(captureConstraints(deviceId));
    } catch {
      // Exact device / stereo rejected — retry permissively before giving up.
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: deviceId ? { deviceId: { exact: deviceId } } : true,
        });
      } catch {
        setMicError(t('audio.micPermissionDenied'));
        return false;
      }
    }
    attachStream(stream, deviceId);
    // Labels are only populated once permission is granted.
    await refreshDevices();
    return true;
  }, [attachStream, refreshDevices]);

  const selectInput = useCallback(id => acquire(id || undefined), [acquire]);

  const selectOutput = useCallback(id => {
    setOutputId(id);
    outputIdRef.current = id;
    return applySink(id);
  }, [applySink]);

  const openSoundPopup = useCallback(() => setShowSoundPopup(true), []);

  // Cancelling the popup only closes it now; a live capture (started earlier)
  // keeps running. Stopping audio is an explicit action in the audio panel.
  const closeSoundPopup = useCallback(() => {
    setShowSoundPopup(false);
    setMicError('');
  }, []);

  const stopAudio = useCallback(() => {
    if (audioStreamRef.current) {
      audioStreamRef.current.getTracks().forEach(track => track.stop());
      audioStreamRef.current = null;
    }
    if (audioRef.current) audioRef.current.srcObject = null;
    setAudioActive(false);
    setMicError('');
  }, []);

  const handleSoundContinue = useCallback(async () => {
    const ok = await acquire(inputId || undefined);
    if (ok) setShowSoundPopup(false);
  }, [acquire, inputId]);

  // Keep the device lists current while audio is live (BT headset connects,
  // USB card unplugged, …) so the output selector can target new hardware.
  useEffect(() => {
    if (!audioActive || !navigator.mediaDevices?.addEventListener) return undefined;
    const onChange = () => refreshDevices();
    navigator.mediaDevices.addEventListener('devicechange', onChange);
    return () => navigator.mediaDevices.removeEventListener('devicechange', onChange);
  }, [audioActive, refreshDevices]);

  return {
    showSoundPopup, micError, audioRef,
    // Live MediaStream ref for consumers that tap the audio (DecoderPanel).
    audioStreamRef,
    audioActive,
    inputDevices, outputDevices, inputId, outputId, outputSupported,
    openSoundPopup, closeSoundPopup, handleSoundContinue,
    selectInput, selectOutput, stopAudio,
  };
}
