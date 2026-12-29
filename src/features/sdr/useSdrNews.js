'use client';

// App code (not a port). The SDR news nobody pressed for, wherever the stick
// plays: the receiver page's WorkspaceBody and the content pages'
// dock call this one hook (the two never coexist: the dock is never on `/`).
//
//   sdrHfRecentred           the capture moved because the HF path cannot
//                            reach where it was (a Source switch, a connect
//                            with HF off below 24 MHz): an info toast
//   sdrHfAutoSwitched        a tune crossed 30 MHz and the HF path or the
//                            VFO's mode followed (SdrService#hfAutoCrossing):
//                            one polite toast per crossing
//   sdrRecordingAutoStopped  the recording engine stopped by itself (the
//                            time or size limit, a rate change, the USB test,
//                            the filter measurement, a failed write, the
//                            end of an IQ file being played) or a
//                            scheduled capture could not start: expected
//                            stops are polite, a failed write or a refused
//                            folder interrupts (recordingToast.js)
//   sdrRecordingPlayError    a finished audio recording will not play back
//                            (IQ files open as a source instead)
//
// A refused re-centre (`sdrRecenterFailed`) stays with SdrTuning, which is
// mounted wherever a re-centre can be asked for (the dock's panel included):
// a second listener here would toast it twice on the receiver page.
//
// Here, not in the Recording section or the dock's panel: those render only
// while open, and a listener there heard nothing while they were closed. The
// strip's RecAnnouncer says nothing after a failed write because this toast
// is the alert, so it must be mounted whenever the strip is.

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { VFO_MODE_LABELS } from '@/sdr/tuning';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { showRecordingToast } from './recordingToast';
import { useSdrFormat } from './useSdrFormat';

export default function useSdrNews() {
  const fmt = useSdrFormat();
  const ts = useTranslations('SdrSource');
  const tr = useTranslations('SdrRecording');
  const { toast: { showToast } } = useDeviceControlContext();
  useEffect(() => {
    const onRecentred = ({ centerHz }) => {
      showToast(ts('hf.recentred', { freq: fmt.compactHz(centerHz) }), 'info');
    };
    const onHfAuto = ({ band, mode }) => {
      const label = mode ? VFO_MODE_LABELS[mode] ?? mode.toUpperCase() : 'none';
      showToast(ts('hf.autoSwitch', { band, mode: label }), 'info', undefined, null, { live: 'polite' });
    };
    const onAuto = reason => showRecordingToast(showToast, tr(`auto.${reason}`), reason);
    // A finished recording the browser will not play back (its media promise
    // rejected, engine.play) is news, polite like the other refused actions.
    const onPlayError = () => showToast(tr('playError.audio'), 'warning', undefined, null, { live: 'polite' });
    eventBus.on('sdrHfRecentred', onRecentred);
    eventBus.on('sdrHfAutoSwitched', onHfAuto);
    eventBus.on('sdrRecordingAutoStopped', onAuto);
    eventBus.on('sdrRecordingPlayError', onPlayError);
    return () => {
      eventBus.off('sdrHfRecentred', onRecentred);
      eventBus.off('sdrHfAutoSwitched', onHfAuto);
      eventBus.off('sdrRecordingAutoStopped', onAuto);
      eventBus.off('sdrRecordingPlayError', onPlayError);
    };
  }, [showToast, ts, tr, fmt]);
}
