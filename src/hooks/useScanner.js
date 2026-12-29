'use client';

import { useState, useRef, useCallback, useEffect } from 'react';
import eventBus from '@/class/EventBus';
import { meetsSignalThreshold } from '@/functions/seekStation';
import { t } from '@/i18n/t';

const DEFAULT_DWELL_MS = 5000;
const SAMPLE_WINDOW_MS = 800;   // sample this long after the first frame to catch a peak
const SAMPLE_TIMEOUT_MS = 2000; // give up waiting for any frame after this
const NO_FRAME_ABORT = 3;    // consecutive frameless checks → stop (device asleep / logging off)

/**
 * Sample serialLog frames and return the peak { rssi, snr }.
 * Waits for the first frame, then keeps the best (rssi+snr) seen over a short
 * window; hard-stops at timeoutMs so a silent device can't hang the scan.
 * @param {number} windowMs
 * @param {number} timeoutMs
 * @returns {Promise<{rssi:number, snr:number}>}
 */
function sampleSignal(windowMs, timeoutMs) {
  return new Promise(resolve => {
    let best = null;
    let gotFrame = false;
    let windowTimer = null;
    const finish = () => {
      clearTimeout(windowTimer);
      clearTimeout(hardTimer);
      eventBus.off('serialLog', onLog);
      resolve(best ? { rssi: best.rssi, snr: best.snr, gotFrame } : { rssi: 0, snr: 0, gotFrame });
    };
    const onLog = data => {
      gotFrame = true;
      const rssi = Number(data?.rssi) || 0;
      const snr = Number(data?.snr) || 0;
      if (!best || rssi + snr > best.rssi + best.snr) best = { rssi, snr };
      if (windowTimer == null) windowTimer = setTimeout(finish, windowMs);
    };
    const hardTimer = setTimeout(finish, timeoutMs);
    eventBus.on('serialLog', onLog);
  });
}

export default function useScanner({ tuneToFreqHz, showToast }) {
  const [scanning, setScanning] = useState(false);
  const [phase, setPhase] = useState('idle');
  const [progress, setProgress] = useState(null);
  const [current, setCurrent] = useState(null);
  const [live, setLive] = useState(null);
  const [found, setFound] = useState(null);
  const [dwellRemaining, setDwellRemaining] = useState(0);
  const [foundCount, setFoundCount] = useState(0);
  const [eibiStationCount, setEibiStationCount] = useState(0);

  const abortRef = useRef(false);
  const dwellCtrlRef = useRef(null); // { settle(action) } for the active dwell/pause wait
  const eibiFilteredRef = useRef([]);
  const runningRef = useRef(false);

  // Track the latest filtered EiBi list published by EibiTab.
  useEffect(() => {
    const onFiltered = list => {
      const arr = Array.isArray(list) ? list : [];
      eibiFilteredRef.current = arr;
      setEibiStationCount(arr.length);
    };
    eventBus.on('eibi:filtered', onFiltered);
    return () => eventBus.off('eibi:filtered', onFiltered);
  }, []);

  const getEibiFiltered = useCallback(() => eibiFilteredRef.current, []);

  // Dwell countdown: resolves 'auto' at 0, or the action a button settles with.
  const dwellCountdown = useCallback(dwellMs => new Promise(resolve => {
    let remaining = Math.ceil(dwellMs / 1000);
    setDwellRemaining(remaining);
    const iv = setInterval(() => {
      remaining -= 1;
      setDwellRemaining(remaining);
      if (remaining <= 0) settle('auto');
    }, 1000);
    const settle = action => {
      clearInterval(iv);
      if (dwellCtrlRef.current) {
        dwellCtrlRef.current = null;
        resolve(action);
      }
    };
    dwellCtrlRef.current = { settle };
  }), []);

  // Paused wait: no countdown; resolves on the next button action.
  const pausedWait = useCallback(() => new Promise(resolve => {
    setDwellRemaining(0);
    const settle = action => {
      if (dwellCtrlRef.current) {
        dwellCtrlRef.current = null;
        resolve(action);
      }
    };
    dwellCtrlRef.current = { settle };
  }), []);

  const runScan = useCallback(async (list, dwellMs) => {
    let strong = 0;
    let anyFrame = false;
    let noFrameStreak = 0;
    let stalled = false;
    try {
      for (let i = 0; i < list.length; i++) {
        if (abortRef.current) break;
        const entry = list[i];
        setProgress({ index: i + 1, total: list.length });
        setCurrent(entry);
        setFound(null);
        setLive(null);
        setPhase('tuning');

        let outcome;
        try {
          // No auto-capture per step: the signal sample below reads status
          // frames, which a capture silences.
          outcome = await tuneToFreqHz(entry.freqHz, entry.mode, { screenshot: false });
        } catch {
          outcome = { ok: false };
        }
        if (abortRef.current) break;
        if (!outcome || !outcome.ok) continue; // out of band / busy / tune error → skip

        setPhase('checking');
        const sig = await sampleSignal(SAMPLE_WINDOW_MS, SAMPLE_TIMEOUT_MS);
        if (abortRef.current) break;
        if (sig.gotFrame) {
          anyFrame = true;
          noFrameStreak = 0;
        } else {
          noFrameStreak += 1;
          if (noFrameStreak >= NO_FRAME_ABORT) { stalled = true; break; }
        }
        setLive({ rssi: sig.rssi, snr: sig.snr });

        if (meetsSignalThreshold(entry.mode, sig.rssi, sig.snr)) {
          strong += 1;
          setFoundCount(strong);
          setFound({ ...entry, rssi: sig.rssi, snr: sig.snr });
          setPhase('dwelling');
          let action = await dwellCountdown(dwellMs);
          if (action === 'stop') break;
          if (action === 'stay') {
            setPhase('paused');
            action = await pausedWait();
            if (action === 'stop') break;
            // 'resume' → fall through to next entry
          }
          // 'auto' or 'resume' → continue
        }
      }
    } finally {
      const completed = !abortRef.current;
      runningRef.current = false;
      setPhase('idle');
      setScanning(false);
      setCurrent(null);
      setFound(null);
      setLive(null);
      setProgress(null);
      setDwellRemaining(0);
      if (completed) {
        if (stalled) {
          showToast(t('scanner.scanStopped'), 'error', 8000);
        } else if (!anyFrame) {
          showToast(t('scanner.noStatusFrames'), 'error', 8000);
        } else {
          showToast(t('scanner.scanComplete', { count: strong }), 'success');
        }
      }
    }
  }, [tuneToFreqHz, dwellCountdown, pausedWait, showToast]);

  const start = useCallback((list, opts = {}) => {
    if (runningRef.current) return;
    if (!Array.isArray(list) || list.length === 0) {
      showToast(t('scanner.nothingToScan'), 'error');
      return;
    }
    runningRef.current = true;
    abortRef.current = false;
    setFoundCount(0);
    setScanning(true);
    runScan(list, opts.dwellMs || DEFAULT_DWELL_MS);
  }, [runScan, showToast]);

  const stay = useCallback(() => { dwellCtrlRef.current?.settle('stay'); }, []);
  const resume = useCallback(() => { dwellCtrlRef.current?.settle('resume'); }, []);
  const stop = useCallback(() => {
    abortRef.current = true;
    dwellCtrlRef.current?.settle('stop');
  }, []);

  return {
    scanning, phase, progress, current, live, found, dwellRemaining, foundCount,
    eibiStationCount,
    start, stay, resume, stop, getEibiFiltered,
  };
}
