'use client';

import { MonitorCog, SlidersVertical } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import { formatUtcCompact } from '@/sdr/recording/fileNames';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useSdrPresentation } from '../useSdrPresentation';
import { useMarksFeed } from '../waterfallMarks';
import DisplayBody from '../SdrSettingsRail/DisplayBody';
import DbRange from './DbRange';
import FullscreenHeader from './FullscreenHeader';
import SpectrumScreen from './SpectrumScreen';
import SpectrumToolbar, { formatViewInfo, formatViewInfoShort } from './SpectrumToolbar';
import { useSdrFormat } from '../useSdrFormat';
import S from './SdrSpectrum.module.scss';

// A key action on the focused spectrum (or a tune from its actions menu) is
// announced once the keys stop: holding → is one announcement of where it
// ended, not one per step.
const ANNOUNCE_DEBOUNCE_MS = 400;
const ZERO_WIDTH = '\u200B';

/**
 * The Spectrum + waterfall section: toolbar
 * and screen. Owns the frozen flag, the two canvas refs (Save PNG
 * composites them), fullscreen, Escape (cancels an armed placement) and
 * the polite region the focused spectrum's keys and its actions menu's
 * "Tune here" speak through (never the wheel: a burst of notches is not a
 * status message). On a phone the stack is 308 px and the toolbar
 * compact (SpectrumToolbar).
 *
 * Full screen is the card's own: F, the F shortcut's
 * `sdrFullscreenRequest` and the toolbar button toggle it, Escape leaves
 * (the browser's). While this card is the fullscreen element it takes the
 * full-screen layout (the whole screen: toolbar, a read-only tuning header,
 * then the spectrum and waterfall sharing the rest by the split ratio), and
 * the page's own toast stack moves into it (`data-toast-host`:
 * ToastStack portals itself into a fullscreen element that asks),
 * its actions and live regions with it.
 * Without `data-sdr-fill` on its parent the stack keeps its clamp; with it
 * (the desktop frame) the card fills the parent and the stack the rest.
 *
 * The card also runs the waterfall marks' feed while it is mounted
 * (waterfallMarks.js): the burst detector on the display frames (not while
 * frozen), the scanner hits and the squelch openings.
 *
 * On a phone the card runs edge to edge (no border, radius or
 * side padding: the canvas spans the screen), and the dB range, which has
 * no rail beside the spectrum there, is "Level range…" in More spectrum
 * tools: a sheet with the same two handles (two fingers up or down on the
 * spectrum still move it).
 */
function LevelRangeSheet({ open, onClose }) {
  const t = useTranslations('SdrSpectrum');
  const { service } = useSdr();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('levelRangeTitle')}
      titleIcon={SlidersVertical}
      description={t('levelRangeHint')}
      variant="sheet"
      footer={<Button onClick={() => service.setDbMode('auto')}>{t('toolbar.autoRange')}</Button>}
    >
      <div className={S.levelRange}>{open && <DbRange />}</div>
    </Dialog>
  );
}

/**
 * The display settings, next to the spectrum they change:
 * the rail's former Display body in a dialog (a sheet on a phone). Mounted
 * only while open, so its readers (the auto range's 2 Hz value) sleep
 * otherwise. Inside the card, so it also opens over full screen (a modal
 * dialog is in the top layer, the card is the fullscreen element).
 */
function DisplaySettingsDialog({ open, onClose, phone }) {
  const t = useTranslations('SdrSpectrum');
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('displayTitle')}
      titleIcon={MonitorCog}
      variant={phone ? 'sheet' : 'center'}
      size="md"
    >
      {open && <DisplayBody />}
    </Dialog>
  );
}

export default function SdrSpectrum() {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrSpectrum');
  const { service, settings } = useSdr();
  const [frozen, setFrozen] = useState(false);
  const sectionRef = useRef(null);
  const stackRef = useRef(null);
  const specCanvasRef = useRef(null);
  const waterCanvasRef = useRef(null);
  const [spoken, setSpoken] = useState('');
  // This card is the document's fullscreen element (not some other one).
  const [fullscreen, setFullscreen] = useState(false);
  const [levelRange, setLevelRange] = useState(false);
  const [displaySettings, setDisplaySettings] = useState(false);
  const pendingRef = useRef({ kinds: [], timer: 0 });
  const phone = useSdrPresentation() === 'phone';
  useMarksFeed(frozen);

  const capture = service.captureWidthHz();
  const effFft = settings.lowCpu ? Math.max(1024, settings.fftSize >> 1) : settings.fftSize;
  const viewInfo = formatViewInfo(t, fmt, {
    viewWidthHz: settings.view.widthHz,
    captureWidthHz: capture,
    rbwHz: capture / effFft,
  });
  const viewInfoShort = formatViewInfoShort(t, fmt, { viewWidthHz: settings.view.widthHz, rbwHz: capture / effFft });

  useEffect(() => {
    const onKey = event => {
      // A handled Escape is someone else's: the frequency field's (it
      // abandons a typed entry), a menu's, a dialog's. Only a free one
      // cancels the armed placement.
      if (event.defaultPrevented) return;
      if (event.key === 'Escape' && service.armed) service.setArmed(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [service]);

  // The text is built when the keys stop, from the live VFO: the value the
  // radio ended on. The same text twice gets a zero-width space toggled, so
  // a press that changed nothing (the widest preset) is still answered.
  const announce = useCallback(kind => {
    const pending = pendingRef.current;
    if (!pending.kinds.includes(kind)) pending.kinds.push(kind);
    clearTimeout(pending.timer);
    pending.timer = setTimeout(() => {
      const vfo = service.getActiveVfo();
      const kinds = pending.kinds;
      pending.kinds = [];
      if (!vfo) return;
      const { centerHz, widthHz } = service.view;
      const say = {
        freq: () => t('announce.freq', { freq: fmt.freqMhzExact(vfo.freqHz) }),
        bw: () => t('announce.bw', { bw: fmt.compactHz(vfo.bandwidth) }),
        view: () => t('announce.view', {
          lo: fmt.freqMhzExact(centerHz - widthHz / 2),
          hi: fmt.freqMhzExact(centerHz + widthHz / 2),
        }),
      };
      const text = kinds.map(kind => say[kind]()).join('. ');
      setSpoken(prev => (prev.replaceAll(ZERO_WIDTH, '') === text && !prev.endsWith(ZERO_WIDTH) ? text + ZERO_WIDTH : text));
    }, ANNOUNCE_DEBOUNCE_MS);
  }, [service, t, fmt]);
  useEffect(() => {
    const pending = pendingRef.current;
    return () => clearTimeout(pending.timer);
  }, []);

  const toggleFreeze = useCallback(() => setFrozen(f => !f), []);
  const goFullscreen = useCallback(() => {
    const card = sectionRef.current;
    if (!card) return;
    // A refusal (no user activation, a browser without the API) leaves the
    // page as it is.
    if (document.fullscreenElement === card) document.exitFullscreen?.()?.catch?.(() => {});
    else card.requestFullscreen?.()?.catch?.(() => {});
  }, []);

  useEffect(() => {
    // The page's toast stack moves in and out of this card with full screen
    // (ToastStack, data-toast-host): its buttons are new elements, so a
    // focused one (Undo, "Use 1.8 MS/s") is focused again where it went.
    // Read before React moves it (its update lands after this event).
    const stackButtons = () => document.querySelectorAll('[data-toast-stack] button');
    let refocus = 0;
    const sync = () => {
      const at = [...stackButtons()].indexOf(document.activeElement);
      if (at >= 0) {
        cancelAnimationFrame(refocus);
        refocus = requestAnimationFrame(() => stackButtons()[at]?.focus());
      }
      setFullscreen(Boolean(sectionRef.current) && document.fullscreenElement === sectionRef.current);
    };
    // Escape leaves full screen (WCAG 2.1.2). The browser does that itself
    // on a real key; this is the same rule for an Escape that reaches the
    // page (a synthetic one, a browser that hands it on). On the window in
    // the capture phase, before a tip or a menu takes it for itself: like
    // the browser's, it leaves full screen whatever else the key does.
    const onEscape = event => {
      if (event.key !== 'Escape' || !sectionRef.current || document.fullscreenElement !== sectionRef.current) return;
      document.exitFullscreen?.()?.catch?.(() => {});
    };
    sync();
    document.addEventListener('fullscreenchange', sync);
    window.addEventListener('keydown', onEscape, true);
    return () => {
      cancelAnimationFrame(refocus);
      document.removeEventListener('fullscreenchange', sync);
      window.removeEventListener('keydown', onEscape, true);
    };
  }, []);

  // The shortcut engine's bridge (Z/F with the spectrum focused).
  useEffect(() => {
    eventBus.on('sdrFreezeToggle', toggleFreeze);
    eventBus.on('sdrFullscreenRequest', goFullscreen);
    return () => {
      eventBus.off('sdrFreezeToggle', toggleFreeze);
      eventBus.off('sdrFullscreenRequest', goFullscreen);
    };
  }, [toggleFreeze, goFullscreen]);

  const savePng = () => {
    const spec = specCanvasRef.current;
    const water = waterCanvasRef.current;
    if (!spec || !water || spec.width === 0) return;
    const out = document.createElement('canvas');
    out.width = Math.max(spec.width, water.width);
    out.height = spec.height + water.height;
    const ctx = out.getContext('2d');
    // No 2d context or encoder (jsdom, or a browser that refused the
    // canvas): nothing to save, and no crash.
    if (!ctx || typeof out.toBlob !== 'function') return;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(spec, 0, 0);
    ctx.drawImage(water, 0, spec.height);
    out.toBlob(blob => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `sdr-spectrum-${formatUtcCompact(new Date())}.png`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }, 'image/png');
  };

  return (
    <div
      ref={sectionRef}
      className={[S.spectrum, fullscreen && S.fullscreen, phone && !fullscreen && S.edge].filter(Boolean).join(' ')}
      data-sdr-spectrum=""
      data-toast-host=""
    >
      <SpectrumToolbar
        frozen={frozen}
        onFreeze={toggleFreeze}
        onSavePng={savePng}
        onFullscreen={goFullscreen}
        onLevelRange={() => setLevelRange(true)}
        onDisplaySettings={() => setDisplaySettings(true)}
        viewInfo={viewInfo}
        viewInfoShort={viewInfoShort}
        fullscreen={fullscreen}
      />
      {fullscreen && <FullscreenHeader />}
      <div ref={stackRef} className={S.stack} data-testid="sdr-spectrum-stack">
        <SpectrumScreen
          specCanvasRef={specCanvasRef}
          waterCanvasRef={waterCanvasRef}
          frozen={frozen}
          stackRef={stackRef}
          viewInfo={viewInfo}
          onAnnounce={announce}
        />
      </div>
      <VisuallyHidden role="status" data-testid="sdr-spectrum-announcer">{spoken}</VisuallyHidden>
      <DisplaySettingsDialog open={displaySettings} onClose={() => setDisplaySettings(false)} phone={phone} />
      {phone && <LevelRangeSheet open={levelRange} onClose={() => setLevelRange(false)} />}
    </div>
  );
}
