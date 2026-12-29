'use client';

import { useEffect, useRef, useState } from 'react';
import { looksLikeMic, onlyBuiltIn, realInputs } from '@/bridge/host/audioInput';
import { generatePassword, validatePassword } from '@/bridge/password';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import { shareAvailability } from '../shareAvailability';
import useInputLevel from '../useInputLevel';

/**
 * The Share dialog's form and readiness:
 *   radio   connected, status frames with a volume
 *   audio   a live capture input; warns when only built-in microphones exist,
 *           when the chosen input looks like a microphone (`micLike`: a hint,
 *           Windows names line-in interfaces "Microphone (…)" too), when the
 *           level stays silent for 3 s, or when it clips
 *   password generated (16 Crockford base32) or the host's own, validated;
 *           a new one is generated when the stage returns from 'active' to
 *           'setup' (after Stop), so a share never reuses the last password
 *   control "Guests can control the radio", off by default
 * `blocked` names what keeps "Start sharing" unavailable: 'radio' | 'audio' |
 * 'password' | null. A line-in at radio volume 0 is silent until the ramp,
 * so silence alone never blocks; silence with only built-in microphones does.
 * A microphone-like label never blocks.
 */
export default function useShareSetup(open, stage, error, dialogOpen) {
  const { deviceStatus, device, versionLabel, capabilities, detection } = useDeviceStatusContext();
  const { serial, audio } = useDeviceControlContext();
  const [mode, setMode] = useState('generated');
  const [generated, setGenerated] = useState(() => generatePassword());
  const [own, setOwn] = useState('');
  const [ownError, setOwnError] = useState(null);
  const [picked, setPicked] = useState(false);
  const [control, setControl] = useState(false);
  const [seenStage, setSeenStage] = useState(stage);
  const asked = useRef(false);
  const startedHere = useRef(false);

  // Adjusted during render (not in an effect): Stop returns the stage from
  // active to setup, and the copy promises a new password for a new share.
  if (stage !== seenStage) {
    setSeenStage(stage);
    if (seenStage === 'active' && stage === 'setup') {
      setGenerated(generatePassword());
      setOwn('');
      setOwnError(null);
      setMode('generated');
    }
    setPicked(false);
  }

  // Opening the dialog starts the capture (and the permission prompt) once.
  // Closing the DIALOG (not leaving the setup view for starting) re-arms the ask.
  // Once sharing is active the capture belongs to the share, not to us.
  // After an audio error the user re-picks the input; nothing asks by itself.
  useEffect(() => {
    if (!dialogOpen) { asked.current = false; return; }
    if (stage === 'active') { startedHere.current = false; return; }
    if (!open || audio.audioActive || asked.current || error === 'audio') return;
    asked.current = true;
    startedHere.current = true;
    audio.selectInput(audio.inputId || undefined);
  }, [dialogOpen, open, stage, error, audio]);

  const level = useInputLevel(audio.audioStreamRef, audio.audioActive, open, audio.inputId);
  // Before permission and after a denial there are no inputs: unknown, not "built-in only".
  const inputsKnown = audio.audioActive && realInputs(audio.inputDevices).length > 0;
  const builtInOnly = inputsKnown && onlyBuiltIn(audio.inputDevices);
  const micLike = !builtInOnly && looksLikeMic(audio.inputDevices, audio.inputId);
  const { reason } = shareAvailability({
    mobile: false,
    connected: serial.connected,
    identityConfirmed: Boolean(detection?.identityConfirmed),
    deviceId: device?.id,
    statusStream: capabilities?.statusStream,
    hasStatus: Boolean(deviceStatus),
    volume: deviceStatus?.volume,
  });
  const radioOk = reason === null;
  const audioOk = audio.audioActive && !(builtInOnly && level.silent);
  const audioWarn = audio.audioActive && (builtInOnly || micLike || level.silent || level.clipping);
  const ownResult = validatePassword(own);
  const passwordOk = mode === 'generated' || ownResult.ok;
  const blocked = !radioOk ? 'radio' : !audioOk ? 'audio' : !passwordOk ? 'password' : null;

  return {
    radio: {
      ok: radioOk, transport: serial.transport, version: versionLabel ?? '—', name: device?.id === 'monster' ? 'Monster' : 'Official',
      reason, connected: reason !== 'noRadio',
    },
    audio: {
      ok: audioOk, warn: audioWarn, builtInOnly, micLike, level, micError: audio.micError || null,
      blank: !audio.audioActive || (error === 'audio' && !picked),
      inputs: realInputs(audio.inputDevices), inputId: audio.inputId, active: audio.audioActive,
      select: id => { setPicked(true); audio.selectInput(id || undefined); },
    },
    password: {
      mode, generated, own, password: mode === 'generated' ? generated : own,
      error: mode === 'own' ? ownError : null,
      regenerate: () => setGenerated(generatePassword()),
      useOwn: () => { setMode('own'); setOwnError(null); },
      useGenerated: () => setMode('generated'),
      // The alert text changes only on blur or a Start attempt, not on every keystroke.
      setOwn: value => { setOwn(value); if (validatePassword(value).ok) setOwnError(null); },
      check: () => setOwnError(mode === 'own' && !ownResult.ok ? ownResult : null),
    },
    // Cancel / close without sharing: stop a capture this dialog started.
    release: () => {
      if (!startedHere.current) return;
      startedHere.current = false;
      audio.stopAudio();
    },
    control, setControl,
    blocked,
  };
}
