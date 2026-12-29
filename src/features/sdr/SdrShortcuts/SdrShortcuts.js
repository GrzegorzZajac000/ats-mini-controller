'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { SDR_STATUS } from '@/sdr/SdrService';
import { STEP_OPTIONS_HZ, VFO_MODE_LABELS } from '@/sdr/tuning';
import { useSdr } from '../SdrProvider/SdrProvider';
import { toastStartRefusal } from '../recordingToast';
import { guardPlayback } from '../SdrPlayback/playbackToast';
import ShortcutsDialog from './ShortcutsDialog';
import { useSdrFormat } from '../useSdrFormat';
import { useDecodersAvailable } from '../useDecodersAvailable';

const MODE_KEYS = { n: 'nfm', w: 'wfm', a: 'am', u: 'usb', l: 'lsb', k: 'cw', x: 'raw' };
// A file session's transport keys: K plays or pauses, J and L jump
// 10 s back and forward. They take K (CW) and L (LSB) only while a file
// plays: the Mode list still has both, and a stick session keeps its keys.
const SKIP_SEC = 10;

const EDITABLE = 'input, textarea, select, [contenteditable="true"]';
// Anything modal on screen owns the keyboard: a native <dialog> (the ⌘K
// palette, the editors) and a phone sheet, a `div role="dialog"` that is
// aria-modal while it is open (MobileSheet; a hidden one owns nothing).
const MODAL_OPEN = 'dialog[open], [role="dialog"][aria-modal="true"]:not([hidden])';
// Space/Enter must not double as key shortcuts where they already act.
const ACTIVABLE = 'button, a, input, select, textarea, [contenteditable="true"], [role="button"], [role="switch"], [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"]';

/**
 * The workspace shortcut engine:
 * one window keydown listener while streaming, the
 * shortcuts dialog above it. Rules: modifiers opt out (⌘K/Ctrl+K belong
 * to search), a handled key (defaultPrevented) wins over ours, an open
 * modal owns every key, text fields take no shortcuts, the spectrum keys
 * (+ − 0 P Z M F) need focus inside the spectrum section. R records or
 * stops (the same session as the VFO bar's Record, the rail's Start/Stop and
 * the Output row's Stop); a refused start says why in a toast (polite unless
 * the write failed: recordingToast.js), a start or a save toasts nothing (the
 * strip announces both), and a held R starts once. While a frequency is being
 * typed the field keeps every printable key (FreqSpinbutton), so R, a mode
 * letter or Space never fire mid-entry. S opens the side panel on the
 * Scanner tab and puts focus there (sdrOpenSidePanel; a held S opens it
 * once). D opens the Output bar's Decoders tab and puts focus on it, only
 * while the registry has a decoder to offer
 * (without one D does nothing); its line in the "Audio and tools" group
 * of SdrShortcuts.json, after S, carries `decoders: true` and is shown on the
 * same rule (ShortcutsDialog). In a file session K = play/pause and
 * J / L = −10 / +10 s instead of CW and LSB; this engine runs on the
 * receiver page only (the dock has none), so they never act on a guide.
 */
export default function SdrShortcuts() {
  const fmt = useSdrFormat();
  const { any: decoders } = useDecodersAvailable();
  const tr = useTranslations('SdrRecording');
  const tp = useTranslations('SdrPlayback');
  const { status, activeVfo, service, settings, vfos } = useSdr();
  const { toast: { showToast } } = useDeviceControlContext();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const show = () => setOpen(true);
    eventBus.on('sdrOpenShortcuts', show);
    return () => eventBus.off('sdrOpenShortcuts', show);
  }, []);

  useEffect(() => {
    const streaming = status === SDR_STATUS.RUNNING
      || status === SDR_STATUS.STOPPING
      || status === SDR_STATUS.ERROR;
    if (!streaming) return undefined;

    const stepVfo = delta => {
      const at = vfos.findIndex(v => v.id === activeVfo.id);
      const next = vfos[(at + delta + vfos.length) % vfos.length];
      if (next) service.requestVfo(next.id);
    };
    const stepSize = delta => {
      const at = STEP_OPTIONS_HZ.indexOf(activeVfo.stepHz);
      const next = STEP_OPTIONS_HZ[Math.min(STEP_OPTIONS_HZ.length - 1, Math.max(0, at + delta))];
      if (next !== undefined) service.setVfoStep(activeVfo.id, next);
    };
    const bookmarkHere = () => {
      service.addBookmark({
        freqHz: activeVfo.freqHz,
        mode: activeVfo.mode,
        name: `${fmt.freqMhz(activeVfo.freqHz)} ${VFO_MODE_LABELS[activeVfo.mode]}`,
      });
    };

    const onKeyDown = event => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.defaultPrevented) return;
      if (document.querySelector(MODAL_OPEN)) return;
      const target = event.target;
      const inSpectrum = !!target?.closest?.('[data-sdr-spectrum]');

      if (inSpectrum && !target?.closest?.(EDITABLE)) {
        const spectrumKey = event.key.toLowerCase();
        if (event.key === '+' || event.key === '=') {
          event.preventDefault();
          service.zoomSpectrum('in');
          return;
        }
        if (event.key === '-') {
          event.preventDefault();
          service.zoomSpectrum('out');
          return;
        }
        if (event.key === '0') {
          event.preventDefault();
          service.resetView();
          return;
        }
        if (spectrumKey === 'p') {
          service.setPeakHold(!settings.peakHold);
          return;
        }
        if (spectrumKey === 'z') {
          eventBus.emit('sdrFreezeToggle');
          return;
        }
        if (spectrumKey === 'm') {
          service.setArmed('marker');
          return;
        }
        if (spectrumKey === 'f') {
          eventBus.emit('sdrFullscreenRequest');
          return;
        }
      }

      if (target?.closest?.(EDITABLE)) return;
      const letter = event.key.length === 1 ? event.key.toLowerCase() : event.key;

      // Asked of the service at the press: a file that is lost or closed
      // gives the letters back to the modes.
      if ((letter === 'k' || letter === 'j' || letter === 'l') && service.getPlaybackState?.()) {
        if (letter === 'k') {
          // A held K would play, pause, play…
          if (event.repeat) return;
          guardPlayback(showToast, tp, 'play', () => service.togglePlayback());
          return;
        }
        guardPlayback(showToast, tp, 'seek', () => service.skipPlayback(letter === 'j' ? -SKIP_SEC : SKIP_SEC));
        return;
      }
      if (MODE_KEYS[letter]) {
        service.setVfoMode(activeVfo.id, MODE_KEYS[letter]);
        return;
      }
      if (letter === 'c') {
        service.centreViewOnVfo();
        return;
      }
      if (letter === 'b') {
        bookmarkHere();
        return;
      }
      if (letter === 'r') {
        // A held R auto-repeats: without this it would start, stop, start…
        // (and, without a folder, download a file at every stop).
        if (event.repeat) return;
        service.toggleRecording().then(
          result => toastStartRefusal(showToast, tr, result),
          () => toastStartRefusal(showToast, tr, null),
        );
        return;
      }
      if (letter === 's') {
        if (event.repeat) return;
        eventBus.emit('sdrOpenSidePanel', { tab: 'scanner' });
        return;
      }
      if (letter === 'd' && decoders) {
        if (event.repeat) return;
        eventBus.emit('sdrOpenOutput', { tab: 'decoders' });
        return;
      }
      if (event.key === '?') {
        setOpen(true);
        return;
      }
      if (event.key === '[') {
        event.preventDefault();
        stepSize(-1);
        return;
      }
      if (event.key === ']') {
        event.preventDefault();
        stepSize(1);
        return;
      }
      if (event.key === 'PageUp') {
        event.preventDefault();
        stepVfo(-1);
        return;
      }
      if (event.key === 'PageDown') {
        event.preventDefault();
        stepVfo(1);
        return;
      }
      if (event.key === ' ' && !target?.closest?.(ACTIVABLE)) {
        event.preventDefault();
        service.setVfoMuted(activeVfo.id, !activeVfo.muted);
        return;
      }
      if (event.key === 'Enter' && !target?.closest?.(ACTIVABLE)) {
        event.preventDefault();
        document.querySelector('[data-sdr-freq]')?.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [status, activeVfo, service, settings.peakHold, vfos, showToast, tr, tp, fmt, decoders]);

  return <ShortcutsDialog open={open} onClose={() => setOpen(false)} />;
}
