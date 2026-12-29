'use client';
import { useState, useRef, useEffect, useCallback } from 'react';
import eventBus from '@/class/EventBus';
import { isDemo } from '@/demo/demoState';
import { parseConfigQuery, buildConfigQuery, describeConfig } from '@/functions/shareConfig';
import { applyRadioParams } from '@/functions/applyRadioConfig';
import { t } from '@/i18n/t';

// Shareable-config URLs (?f=7355&mode=AM&bw=…). On load a config in the query
// string becomes a pending banner the user applies after connecting; the
// "Share" button builds the same URL from the live device state.
//
// Params are read from window.location.search once on mount (not via
// useSearchParams — that forces a Suspense boundary that would collapse the
// prerendered home page). The URL is left untouched after a successful apply
// so the link stays shareable/bookmarkable.

export default function useShareConfig({ connected, deviceStatus, tuneToFreqHz, cancelTuning, showToast, profile }) {
  const [pendingConfig, setPendingConfig] = useState(null);
  const [applying, setApplying] = useState(false);
  const [applyStatus, setApplyStatus] = useState('');
  const abortRef = useRef(false);

  // Live status read at call time so the callbacks stay referentially stable
  // (same pattern as useTuning) — Home hands them to memoized children.
  const deviceStatusRef = useRef(deviceStatus);
  useEffect(() => { deviceStatusRef.current = deviceStatus; }, [deviceStatus]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const cfg = parseConfigQuery(window.location.search);
    if (cfg) {
      // One-time client-only read of the URL (SSR has no window); setting
      // state from the effect is intentional, not derived render state.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPendingConfig(cfg);
    }
  }, []);

  const dismissPending = useCallback(() => {
    abortRef.current = true;
    setPendingConfig(null);
  }, []);

  const cancelApply = useCallback(() => {
    abortRef.current = true;
    // Also abort an in-flight tune (phase 1) — it runs on useTuning's own
    // abort ref, which our local one doesn't reach.
    cancelTuning?.();
  }, [cancelTuning]);

  const applyPending = useCallback(async () => {
    if (applying) return;
    const cfg = pendingConfig;
    if (!cfg) return;
    if (!connected) {
      showToast(t('shareConfig.connectToApply'), 'warning');
      return;
    }
    if (!deviceStatusRef.current) {
      showToast(t('shareConfig.noStatusRetry'), 'error');
      return;
    }

    setApplying(true);
    setApplyStatus(t('shareConfig.tuning'));
    abortRef.current = false;
    try {
      // 1. Frequency + mode via the proven tuner (band switch, mode, grid snap).
      // No capture yet: the knobs below come first, then one screenshot.
      const tune = await tuneToFreqHz(cfg.freqHz, cfg.mode || null, { screenshot: false });
      if (abortRef.current) return;
      // tuneToFreqHz toasts its own failure; a 'partial' (reached-but-not-exact)
      // still lands close enough to apply the remaining knobs.
      if (!tune.ok && tune.reason !== 'partial') return;
      // A partial that stopped on a known cause (another band, another mode,
      // a cascade that hit its press cap) is not "close enough": the knobs
      // below would land on a radio that is not where the link says. The
      // tune's own toast gave the cause; this one says what was skipped.
      if (!tune.ok && tune.stopReason) {
        showToast(t('shareConfig.stoppedAfterTune'), 'warning', 7000);
        return;
      }

      // 2. Remaining knobs, after the tune settled.
      await applyRadioParams(
        cfg,
        () => deviceStatusRef.current,
        abortRef,
        msg => setApplyStatus(msg),
        profile,
      );
      if (abortRef.current) return;

      // One screenshot to refresh the display (no-op if auto-screenshot is off).
      eventBus.emit('autoScreenshotRequest');
      showToast(t('shareConfig.applied'), 'success');
      setPendingConfig(null); // hide the banner; URL is kept by design
    } catch (err) {
      if (err.message !== 'Apply cancelled') {
        showToast(t('shareConfig.applyFailed', { message: err.message }), 'error', 7000);
      }
    } finally {
      setApplying(false);
      setApplyStatus('');
    }
  }, [applying, pendingConfig, connected, tuneToFreqHz, showToast, profile]);

  // In the demo there is no radio whose sound a retune would change under
  // someone: a link's frequency applies by itself, once.
  const hasStatus = Boolean(deviceStatus);
  const autoAppliedRef = useRef(false);
  useEffect(() => {
    if (!pendingConfig || !connected || !hasStatus || !isDemo() || autoAppliedRef.current) return;
    autoAppliedRef.current = true;
    applyPending();
  }, [pendingConfig, connected, hasStatus, applyPending]);

  const shareCurrentConfig = useCallback(async () => {
    const status = deviceStatusRef.current;
    if (!status) {
      showToast(t('shareConfig.noStatusToShare'), 'warning');
      return;
    }
    const query = buildConfigQuery(status);
    const url = `${window.location.origin}${window.location.pathname}?${query}`;
    try {
      await navigator.clipboard.writeText(url);
      showToast(t('shareConfig.linkCopied'), 'success');
    } catch {
      // Clipboard blocked (permissions/insecure context): put it in the address
      // bar so the user can copy it manually.
      try { window.history.replaceState(null, '', `?${query}`); } catch { /* noop */ }
      showToast(t('shareConfig.copyFailed'), 'warning', 7000);
    }
  }, [showToast]);

  return {
    pendingConfig,
    pendingSummary: pendingConfig ? describeConfig(pendingConfig) : '',
    applying,
    applyStatus,
    applyPending,
    cancelApply,
    dismissPending,
    shareCurrentConfig,
  };
}
