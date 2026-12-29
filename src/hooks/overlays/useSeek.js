'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { formatFrequency } from '@/const/bands';
import { isSsbMode } from '@/const/modes';
import seekStation from '@/functions/seekStation';
import { t as translate } from '@/i18n/t';

export const SEEK_DEFAULT_THRESHOLDS = {
  FM: { rssi: 5, snr: 2 },
  AM: { rssi: 10, snr: 3 },
};

/**
 * Software seek (the firmware's Seek menu, done from the app): steps through
 * the band until RSSI and SNR both reach their thresholds. Shared by the
 * current UI's SeekPanel, the redesign's SeekDialog and the cockpit; moved
 * here unchanged from SeekPanel.js.
 *
 * `rssiThreshold` / `snrThreshold` are strings: empty means the mode's
 * default. `status` is the outcome text for the owner's live region; it is
 * cleared when `active` turns false (the dialog closed).
 */
export default function useSeek({ active = true, deviceStatus, showToast, profile }) {
  const [seeking, setSeeking] = useState(false);
  const [status, setStatus] = useState('');
  const [progress, setProgress] = useState(null);
  // The station the last seek stopped on: `{ status, utc }`, or null.
  const [found, setFound] = useState(null);
  const [rssiThreshold, setRssiThreshold] = useState('');
  const [snrThreshold, setSnrThreshold] = useState('');
  const abortRef = useRef(false);

  const mode = deviceStatus?.mode;
  const isSSB = isSsbMode(mode);
  const defaults = SEEK_DEFAULT_THRESHOLDS[mode] || SEEK_DEFAULT_THRESHOLDS.AM;

  useEffect(() => {
    if (!active) {
      abortRef.current = false;
      // Reset transient seek UI when the owner closes (reacting to the
      // `active` prop change), not derived render state.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setProgress(null);
      setStatus('');
      setFound(null);
    }
  }, [active]);

  const runSeek = useCallback(async direction => {
    if (!deviceStatus) {
      showToast(translate('SeekPanel.toast.deviceStatusUnavailable'), 'error');
      return;
    }
    if (isSSB) {
      showToast(translate('SeekPanel.toast.ssbNotSupported'), 'error');
      return;
    }

    setSeeking(true);
    setStatus(translate('SeekPanel.status.seeking', { direction }));
    setProgress(null);
    setFound(null);
    abortRef.current = false;

    const opts = {
      direction,
      initialStatus: deviceStatus,
      abortRef,
      onProgress: data => setProgress(data),
      profile,
    };
    const rssi = parseInt(rssiThreshold, 10);
    const snr = parseInt(snrThreshold, 10);
    if (Number.isFinite(rssi)) opts.rssiThreshold = rssi;
    if (Number.isFinite(snr)) opts.snrThreshold = snr;

    try {
      const result = await seekStation(opts);
      if (result.found) {
        setFound({
          status: { frequencyHz: result.frequencyHz, mode: result.mode, bandName: result.band, rssi: result.rssi, snr: result.snr },
          utc: Date.now(),
        });
        setStatus(translate('SeekPanel.status.found', {
          freq: formatFrequency(result.frequencyHz),
          rssi: result.rssi,
          snr: result.snr,
          steps: result.steps,
        }));
        showToast(translate('SeekPanel.toast.found', { freq: formatFrequency(result.frequencyHz) }), 'success');
      } else {
        setStatus(result.reason || translate('SeekPanel.status.noStationFound'));
      }
    } catch (err) {
      if (err.message === 'Seek cancelled') {
        setStatus(translate('SeekPanel.status.cancelled'));
      } else {
        setStatus(translate('SeekPanel.status.error', { message: err.message }));
        showToast(translate('SeekPanel.toast.error', { message: err.message }), 'error', 8000);
      }
    } finally {
      setSeeking(false);
    }
  }, [deviceStatus, isSSB, rssiThreshold, snrThreshold, showToast, profile]);

  const stopSeek = useCallback(() => {
    abortRef.current = true;
    setStatus(translate('SeekPanel.status.stopping'));
  }, []);

  // For a closing owner: a running seek stops at its next step.
  const abortSeek = useCallback(() => {
    abortRef.current = true;
  }, []);

  return {
    seeking, status, progress, found, mode, isSSB, defaults,
    rssiThreshold, setRssiThreshold, snrThreshold, setSnrThreshold,
    runSeek, stopSeek, abortSeek,
  };
}
