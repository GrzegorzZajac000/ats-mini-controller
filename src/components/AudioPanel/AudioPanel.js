'use client';

import { memo, useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { Circle, Volume2, Mic, Headphones } from 'lucide-react';
import useAudioRecording from '@/hooks/useAudioRecording';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import useDemo from '@/demo/useDemo';
import { useBridgeState } from '@/shell/bridgeStore';
import S from './AudioPanel.module.scss';

// mm:ss (h:mm:ss past an hour) for the live recording readout.
const formatElapsed = totalSec => {
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const mmss = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return h > 0 ? `${h}:${mmss}` : mmss;
};

// Device labels are only populated after mic permission; fall back to a
// numbered placeholder so the option is never blank.
const deviceLabel = (device, index, fallback) =>
  device.label || `${fallback} ${index + 1}`;

// The Audio side panel's body (the controller's SidePanel draws the title
// and close). `audio` comes from the control context (shared with the sound
// and decoder dialogs, which must see the SAME MediaStream, not a second,
// out-of-sync copy — see DeviceControlContext.js's own comment).
//
// `useAudioRecording()` is called HERE, not through the shared control
// context: it runs a 500 ms interval updating `recordElapsedSec`/
// `recordBytes` while a recording is in progress, and bundling that into
// DeviceControlContext's `value` would re-render EVERY consumer of the
// context (all nine dashboard sections, all zero-prop, so `memo()` cannot
// help) twice a second during a recording. AudioPanel is this hook's only
// real consumer, so call the hook where it is actually used (Terminal.js
// does the same for its own log state). `audio.audioStreamRef` still comes
// from context — a ref's identity never changes, so sharing it between the
// `audio` domain there and this hook call here is safe: both read/write the
// same underlying MediaStream ref.
function AudioPanel() {
  const t = useTranslations('AudioPanel');
  const tl = useTranslations('Bridge.lock');
  const ts = useTranslations('Controller.status');
  // The simulated radio has no sound: say so instead of asking for a microphone.
  const demo = useDemo();
  const { serial, audio, toast: toastApi } = useDeviceControlContext();
  const connected = serial.connected;
  // While the radio is shared its capture input feeds the guests: it stays
  // as it is (the bridge holds its own copy of the track).
  // Once the sound card is lost (audioLost) the host picks an input again.
  // aria-disabled, not disabled: the select stays focusable and says why.
  const { active: sharing, audioLost, tabMuted } = useBridgeState();
  const inputLocked = sharing && !audioLost;
  const {
    audioRef, audioStreamRef, audioActive, micError, openSoundPopup: onOpenSound, stopAudio: onStopAudio,
    inputDevices, outputDevices, inputId, outputId, outputSupported,
    selectInput: onSelectInput, selectOutput: onSelectOutput,
  } = audio;
  const {
    isRecording, recordFormat, setRecordFormat, recordElapsedSec, recordBytes,
    startRecording: onStartRecording, stopRecording: onStopRecording,
  } = useAudioRecording(audioStreamRef, toastApi.showToast);
  const recordSize = recordBytes >= 1024 * 1024
    ? t('sizeMB', { value: (recordBytes / (1024 * 1024)).toFixed(1) })
    : t('sizeKB', { value: Math.round(recordBytes / 1024) });

  // "Mute this tab" (the host's sharing panel): the element's own `muted`
  // property, never the stream, so the guests' clone is untouched. Set after
  // every attach too (a new stream or a remounted panel keeps the mute).
  useEffect(() => {
    const el = audioRef.current;
    if (el) el.muted = tabMuted;
  }, [audioRef, tabMuted, audioActive]);

  const content = (
    <div className={S.panelContent}>
      {/* The monitor element: plays the captured stream out to the chosen
          sink (setSinkId) so radio audio is heard on BT/speakers, not the
          line-in. Stays mounted while the panel is closed. */}
      <audio ref={audioRef} autoPlay className={S.srOnly} />

      {!audioActive ? (
        <>
          <button
            type="button"
            className={S.triggerBtn}
            disabled={!connected}
            aria-disabled={demo || undefined}
            aria-describedby={demo ? 'audio-demo' : undefined}
            onClick={demo ? undefined : onOpenSound}
          >
            <Volume2 size={16} aria-hidden="true" /> {t('connectSound')}
          </button>
          {demo && <p id="audio-demo" className={S.unsupported}>{ts('demoUnavailable')}</p>}
        </>
      ) : (
        <div className={S.controls}>
    <label className={S.field}>
      <span className={S.fieldLabel}>
        <Mic size={14} aria-hidden="true" /> {t('inputLabel')}
      </span>
      <select
        className={S.select}
        value={inputId}
        onChange={e => { if (!inputLocked) onSelectInput(e.target.value); }}
        disabled={isRecording}
        aria-disabled={inputLocked || undefined}
        aria-describedby={inputLocked ? 'audio-input-sharing' : undefined}
      >
        {inputDevices.length === 0 && (
          <option value={inputId}>{t('deviceCurrent')}</option>
        )}
        {inputDevices.map((d, i) => (
          <option key={d.deviceId || i} value={d.deviceId}>
            {deviceLabel(d, i, t('inputFallback'))}
          </option>
        ))}
      </select>
    </label>
    {inputLocked && <span id="audio-input-sharing" className={S.unsupported}>{tl('audioInput')}</span>}

    <label className={S.field}>
      <span className={S.fieldLabel}>
        <Headphones size={14} aria-hidden="true" /> {t('outputLabel')}
      </span>
      {outputSupported ? (
        <select
          className={S.select}
          value={outputId}
          onChange={e => onSelectOutput(e.target.value)}
        >
          <option value="">{t('outputDefault')}</option>
          {outputDevices.map((d, i) => (
            <option key={d.deviceId || i} value={d.deviceId}>
              {deviceLabel(d, i, t('outputFallback'))}
            </option>
          ))}
        </select>
      ) : (
        <span className={S.unsupported}>{t('outputUnsupported')}</span>
      )}
    </label>

    <div className={S.recordRow}>
      {/* One toggle element (not two swapped buttons) so keyboard focus
          is kept across the record→stop transition (SC 2.4.3). */}
      <button
        type="button"
        className={`${S.recordBtn} ${isRecording ? S.recording : ''}`}
        onClick={isRecording ? onStopRecording : onStartRecording}
        title={isRecording ? t('stopRecordingTitle') : t('recordTitle')}
      >
        {isRecording ? (
          <>
            <span className={S.recDot} aria-hidden="true" />
            {t('stopRecording')}
            <span className={S.recMeta}>
              {t('recordingMeta', {
                time: formatElapsed(recordElapsedSec),
                size: recordSize,
              })}
            </span>
          </>
        ) : (
          <>
            <Circle size={14} aria-hidden="true" /> {t('record')}
          </>
        )}
      </button>
      <select
        className={S.select}
        value={recordFormat}
        onChange={e => setRecordFormat(e.target.value)}
        disabled={isRecording}
        aria-label={t('recordFormat')}
        title={t('recordFormat')}
      >
        <option value="mp3">MP3</option>
        <option value="wav">WAV</option>
      </select>
    </div>

        <button
          type="button"
          className={S.stopAudioBtn}
          onClick={onStopAudio}
          disabled={isRecording}
        >
          {t('disconnect')}
        </button>
      </div>
      )}

      {micError && (
        <p className={S.error} role="alert">{micError}</p>
      )}
    </div>
  );

  return content;
}

// Memoized: audio/recording state changes drive it, unrelated Home state
// (terminal logs, status frames) should not.
export default memo(AudioPanel);
