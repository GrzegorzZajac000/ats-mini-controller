'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import config from '@/const/config';
import BAND_FREQUENCY_RANGES, { formatFrequency, getBandRange } from '@/const/bands';
import { getBandwidthTable, getStepTable } from '@/const/scanParams';
import latLonToGrid4 from '@/functions/latLonToGrid4';
import { saveSpectrumCsv } from '@/functions/saveSpectrum';
import { dxcToScanEntries, potaToScanEntries, pskToScanEntries } from '@/functions/scanEntries';
import { buildEibiMarkers, buildSpotMarkers, combineMarkers } from '@/functions/spectrumMarkers';
import spectrumScan from '@/functions/spectrumScan';
import spotToRadioMode from '@/functions/spotToRadioMode';
import useEibi from '@/hooks/useEibi';
import useGeolocation from '@/hooks/useGeolocation';
import usePskLive from '@/hooks/usePskLive';
import useSpotsFeed from '@/hooks/useSpotsFeed';
import { t as translate } from '@/i18n/t';

const LABELS_STORAGE_KEY = 'ats-spectrum-labels';
export const LEGEND_KINDS = ['eibi', 'pota', 'dxc', 'psk'];

// Upper bound on the pre-scan preview grid. The chart and the marker layout
// are linear in point count and the preview is rebuilt on every form edit, so
// very wide range / tiny step combinations fall back to "no preview until you
// press Start" (a sweep that long is hours of scanning anyway).
const PREVIEW_MAX_POINTS = 20000;
const FREQ_UNIT = 'MHz';
const MULT = 1000000;

/**
 * The spectrum scanner's state and actions, without any chart: the form (band,
 * range, mode, step, bandwidth), the sweep (spectrumScan over the serial
 * link, one RSSI per grid point, repeated until stopped), the station label
 * overlay (EiBi on air now, POTA, DX cluster, PSK Reporter near the visitor)
 * and the tune/export actions. SpectrumTab draws the bars (drawSpectrum.js).
 */
export default function useSpectrumScan({ connected, deviceStatus, firmwareType, profile, showToast, tuneToFreqHz }) {
  // Settings
  const [band, setBand] = useState('');
  const [startFreq, setStartFreq] = useState('');
  const [endFreq, setEndFreq] = useState('');
  const [selectedStep, setSelectedStep] = useState('');
  const [selectedBw, setSelectedBw] = useState(0);
  const [selectedMode, setSelectedMode] = useState('');

  // Scan state
  const [scanning, setScanning] = useState(false);
  const [scanData, setScanData] = useState([]);
  const [sweepCount, setSweepCount] = useState(0);
  const [scanStatus, setScanStatus] = useState('');
  const [currentScanIdx, setCurrentScanIdx] = useState(-1);
  const abortRef = useRef(false);
  const scanDataRef = useRef([]);
  // Coalesce chart updates to one per animation frame — data points arrive at
  // status-frame rate, and a full array copy + chart rebuild per point is
  // O(N²) work over a sweep.
  const flushScheduled = useRef(false);
  const lastIndexRef = useRef(-1);

  // Station labels overlay (EiBi + spots) — visible by default, persisted.
  const [showLabels, setShowLabelsState] = useState(() => {
    try {
      return typeof window === 'undefined' || window.localStorage.getItem(LABELS_STORAGE_KEY) !== 'false';
    } catch {
      return true;
    }
  });

  const bandInfo = useMemo(() => (band ? getBandRange(band, firmwareType) : null), [band, firmwareType]);
  const bandMode = bandInfo?.defaultMode || null;
  const stepOptions = useMemo(() => (bandMode ? getStepTable(bandMode) : []), [bandMode]);
  const bwOptions = useMemo(() => (bandMode ? getBandwidthTable(bandMode) : []), [bandMode]);
  const modeOptions = useMemo(() => (bandInfo ? bandInfo.modes : []), [bandInfo]);

  // Auto-populate when band changes
  useEffect(() => {
    if (band && bandInfo) {
      // Seed editable form fields from the selected band. They remain
      // user-editable afterwards, so they can't be computed during render;
      // re-initializing them on band change is intentional.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setStartFreq((bandInfo.min / MULT).toFixed(3));
      setEndFreq((bandInfo.max / MULT).toFixed(3));
      const steps = getStepTable(bandInfo.defaultMode);
      const midStep = steps[Math.floor(steps.length / 2)];
      setSelectedStep(midStep.label);
      setSelectedBw(0);
      setSelectedMode(bandInfo.defaultMode);
    }
  }, [band, bandInfo]);

  const totalPoints = useMemo(() => {
    if (!startFreq || !endFreq || !selectedStep) return 0;
    const startHz = parseFloat(startFreq) * MULT;
    const endHz = parseFloat(endFreq) * MULT;
    const step = stepOptions.find(s => s.label === selectedStep);
    if (!step || endHz <= startHz) return 0;
    return Math.floor((endHz - startHz) / step.hz) + 1;
  }, [startFreq, endFreq, selectedStep, stepOptions]);

  // Frequency grid implied by the current form (no sweep needed). Seeding the
  // chart from it makes the axis, the station markers and the stations-in-range
  // list appear as soon as a band is picked.
  const previewGrid = useMemo(() => {
    if (totalPoints < 2 || totalPoints > PREVIEW_MAX_POINTS) return null;
    const step = stepOptions.find(s => s.label === selectedStep);
    if (!step) return null;
    return { startHz: Math.round(parseFloat(startFreq) * MULT), stepHz: step.hz, count: totalPoints };
  }, [totalPoints, startFreq, selectedStep, stepOptions]);

  // Re-seed only when the configured grid actually changes — keying on
  // `scanning` instead would wipe a finished sweep's own results the moment it
  // ends. The form is disabled mid-sweep, so the grid can't change then.
  const seededGridRef = useRef(null);
  useEffect(() => {
    if (scanning) return;
    const signature = previewGrid
      ? `${previewGrid.startHz}:${previewGrid.stepHz}:${previewGrid.count}`
      : '';
    if (seededGridRef.current === signature) return;
    seededGridRef.current = signature;
    const empty = previewGrid
      ? Array.from({ length: previewGrid.count }, (_, i) => ({
        frequency: previewGrid.startHz + i * previewGrid.stepHz,
        rssi: null,
      }))
      : [];
    scanDataRef.current = empty;
    setScanData(empty);
  }, [previewGrid, scanning]);

  const validate = useCallback(() => {
    if (!band) return translate('SpectrumScanner.toast.selectBandRequired');
    if (!bandInfo) return translate('SpectrumScanner.toast.invalidBand');
    const startHz = parseFloat(startFreq) * MULT;
    const endHz = parseFloat(endFreq) * MULT;
    if (isNaN(startHz) || isNaN(endHz)) return translate('SpectrumScanner.toast.invalidFrequencies');
    if (endHz <= startHz) return translate('SpectrumScanner.toast.endMustExceedStart');
    if (startHz < bandInfo.min) return translate('SpectrumScanner.toast.startBelowMinimum', { min: formatFrequency(bandInfo.min) });
    if (endHz > bandInfo.max) return translate('SpectrumScanner.toast.endAboveMaximum', { max: formatFrequency(bandInfo.max) });
    if (!selectedStep) return translate('SpectrumScanner.toast.selectStepRequired');
    if (totalPoints < 2) return translate('SpectrumScanner.toast.rangeTooNarrow');
    return null;
  }, [band, bandInfo, startFreq, endFreq, selectedStep, totalPoints]);

  const startScan = useCallback(async () => {
    const error = validate();
    if (error) { showToast(error, 'error'); return; }
    if (!connected || !deviceStatus) {
      showToast(translate('SpectrumScanner.toast.deviceNotConnected'), 'error');
      return;
    }

    const startHz = Math.round(parseFloat(startFreq) * MULT);
    const endHz = Math.round(parseFloat(endFreq) * MULT);
    const step = stepOptions.find(s => s.label === selectedStep);

    setScanning(true);
    setSweepCount(0);
    setScanStatus(translate('SpectrumScanner.status.startingScan'));
    setCurrentScanIdx(-1);
    abortRef.current = false;

    const numPoints = Math.floor((endHz - startHz) / step.hz) + 1;
    const emptyData = Array.from({ length: numPoints }, (_, i) => ({
      frequency: startHz + i * step.hz,
      rssi: null,
    }));
    scanDataRef.current = emptyData;
    setScanData([...emptyData]);

    try {
      await spectrumScan({
        startFreqHz: startHz,
        endFreqHz: endHz,
        stepHz: step.hz,
        stepLabel: step.label,
        targetBandKey: band,
        targetMode: selectedMode,
        targetBwIdx: selectedBw,
        initialStatus: deviceStatus,
        firmwareType,
        profile,
        abortRef,
        onDataPoint: ({ rssi, index }) => {
          if (index >= 0 && index < scanDataRef.current.length) {
            scanDataRef.current[index] = { ...scanDataRef.current[index], rssi };
            lastIndexRef.current = index;
            if (!flushScheduled.current) {
              flushScheduled.current = true;
              requestAnimationFrame(() => {
                flushScheduled.current = false;
                setScanData([...scanDataRef.current]);
                setCurrentScanIdx(lastIndexRef.current);
              });
            }
          }
        },
        onStatus: msg => setScanStatus(msg),
        onSweepStart: num => {
          setSweepCount(num);
          setScanStatus(translate('SpectrumScanner.status.sweepInProgress', { num }));
          // Do NOT reset chart data — keep previous sweep visible,
          // new values will overwrite as they arrive.
        },
      });
    } catch (err) {
      if (err.message !== 'Scan cancelled') {
        showToast(translate('SpectrumScanner.toast.scanError', { message: err.message }), 'error', 8000);
      }
    } finally {
      setScanning(false);
      setCurrentScanIdx(-1);
      const stoppingMsg = translate('SpectrumScanner.status.stopping');
      setScanStatus(prev => (prev === stoppingMsg ? translate('SpectrumScanner.status.scanStopped') : prev));
    }
  }, [band, startFreq, endFreq, selectedStep, selectedMode, selectedBw, connected, deviceStatus, firmwareType, profile, showToast, stepOptions, validate]);

  const stopScan = useCallback(() => {
    abortRef.current = true;
    setScanStatus(translate('SpectrumScanner.status.stopping'));
  }, []);

  // Abort any in-flight sweep when the body unmounts (tab switch / modal close).
  useEffect(() => () => { abortRef.current = true; }, []);

  // ── Export ─────────────────────────────────────────────────────────
  const hasData = useMemo(() => scanData.some(d => d.rssi != null), [scanData]);
  const exportBase = useCallback(() => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    return `ats-spectrum-${band || 'scan'}-${stamp}`;
  }, [band]);
  const exportCsv = useCallback(() => saveSpectrumCsv(scanDataRef.current, exportBase()), [exportBase]);

  // ── Station markers (EiBi + spots) ─────────────────────────────────
  // Labels depend only on the frequency grid, which is fixed for a sweep —
  // memoize on the grid signature so per-point flushes skip the rebuild.
  const gridKey = scanData.length > 0
    ? `${scanData.length}:${scanData[0].frequency}:${scanData[scanData.length - 1].frequency}`
    : '';
  const grid = useMemo(() => {
    if (scanData.length < 2) return null;
    const startHz = scanData[0].frequency;
    const stepHz = scanData[1].frequency - scanData[0].frequency;
    if (stepHz <= 0) return null;
    return { startHz, stepHz, endHz: scanData[scanData.length - 1].frequency };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gridKey]);

  // Data sources fetch/stream only while there is a grid to overlay on and
  // labels are shown; they stop when the Spectrum tab unmounts.
  const labelsActive = showLabels && grid !== null;
  const eibi = useEibi();
  const potaFeed = useSpotsFeed('/api/pota', config.spots.potaRefreshMs, labelsActive);
  const dxcFeed = useSpotsFeed('/api/dxc', config.spots.dxcRefreshMs, labelsActive);
  const geo = useGeolocation();
  const grid4 = useMemo(
    () => (geo.location ? latLonToGrid4(geo.location.latitude, geo.location.longitude) : null),
    [geo.location]
  );
  const psk = usePskLive(grid4, labelsActive);

  // Minute tick keeps the EiBi "on air now" filter current without
  // recomputing markers per render (status frames arrive at ~2 Hz).
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    if (!labelsActive) return undefined;
    const id = setInterval(() => setNowTick(Date.now()), 60_000);
    return () => clearInterval(id);
  }, [labelsActive]);

  // Markers recompute only when scan grid / EiBi data / spots / clock change —
  // never per animation frame (per-point flushes keep gridKey stable).
  const markers = useMemo(() => {
    if (!labelsActive) return [];
    const now = new Date(nowTick);
    return combineMarkers([
      buildEibiMarkers(eibi.stations, grid, now),
      buildSpotMarkers(potaToScanEntries(potaFeed.data, spotToRadioMode), 'pota', grid),
      buildSpotMarkers(dxcToScanEntries(dxcFeed.data, spotToRadioMode), 'dxc', grid),
      buildSpotMarkers(pskToScanEntries(psk.spots, spotToRadioMode), 'psk', grid),
    ], grid);
  }, [labelsActive, grid, eibi.stations, potaFeed.data, dxcFeed.data, psk.spots, nowTick]);

  const legendKinds = useMemo(() => LEGEND_KINDS.filter(kind => markers.some(m => m.kind === kind)), [markers]);

  const setShowLabels = useCallback(value => {
    setShowLabelsState(value);
    try {
      window.localStorage.setItem(LABELS_STORAGE_KEY, String(value));
    } catch {
      // localStorage unavailable — in-session toggle still works.
    }
  }, []);

  // Tuning from the chart or the station list reuses the shared runTune engine
  // (useTuning.tuneToFreqHz), which reports the outcome through toasts itself.
  // Disabled mid-sweep — a tune would fight the sweep's own command stream.
  const clickable = connected && !scanning && grid !== null && typeof tuneToFreqHz === 'function';
  const tuneMarker = useCallback(marker => {
    if (clickable && marker) tuneToFreqHz(marker.freqHz, marker.mode);
  }, [clickable, tuneToFreqHz]);
  const tuneIndex = useCallback(index => {
    if (!clickable) return;
    const data = scanDataRef.current;
    const point = data[Math.min(data.length - 1, Math.max(0, index))];
    if (point?.frequency) tuneToFreqHz(point.frequency);
  }, [clickable, tuneToFreqHz]);

  // Option value = table key (spectrumScan resolves it against BAND_ORDER),
  // label = the name the radio shows, with the firmware-effective range.
  const bandEntries = useMemo(
    () => Object.keys(BAND_FREQUENCY_RANGES).map(key => [key, getBandRange(key, firmwareType)]),
    [firmwareType]
  );

  const normalizeFreq = setter => e => {
    const v = parseFloat(e.target.value);
    if (!isNaN(v)) setter(v.toFixed(3));
  };

  return {
    freqUnit: FREQ_UNIT,
    band, setBand, bandEntries, bandMode,
    startFreq, setStartFreq, endFreq, setEndFreq, normalizeFreq,
    selectedStep, setSelectedStep, stepOptions,
    selectedBw, setSelectedBw, bwOptions,
    selectedMode, setSelectedMode, modeOptions,
    totalPoints, scanning, scanData, scanDataRef, sweepCount, scanStatus, currentScanIdx,
    startScan, stopScan,
    hasData, exportBase, exportCsv,
    showLabels, setShowLabels, grid, markers, legendKinds,
    clickable, tuneMarker, tuneIndex,
  };
}
