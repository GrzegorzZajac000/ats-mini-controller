'use client';

import { Camera, CirclePause, Crosshair, Ellipsis, Flag, Maximize, Minimize, MonitorCog, ScanLine, SlidersVertical, TrendingUp, ZoomIn, ZoomOut } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import IconButton from '@/ui/IconButton/IconButton';
import InfoTip from '@/ui/InfoTip/InfoTip';
import MenuButton from '@/ui/MenuButton/MenuButton';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useSdrPresentation } from '../useSdrPresentation';
import S from './SpectrumToolbar.module.scss';
import { useScanView } from './useScanView';
import { useSdrFormat } from '../useSdrFormat';

/**
 * The spectrum toolbar: title, the live
 * view info ("600 kHz of 2.4 MHz · RBW 293 Hz"), zoom, centre-on-VFO, peak
 * hold (mirrors the Display switch), markers, freeze, Auto range, PNG,
 * fullscreen. It wraps where the row does not fit (a 640 px tablet); the
 * view info wraps onto a second line rather than being cut.
 *
 * Every icon-only button shows its name as a visible label tip on hover
 * and keyboard focus (InfoTip's label variant; Freeze is a snowflake, not
 * the audio-pause glyph it was, and Markers a flag). In full screen the
 * last button leaves it ("Exit full screen (F)"; Escape does too).
 *
 * On a phone it is compact: the
 * short view info ("1.2 MHz · RBW 293 Hz": the capture's width is the
 * strip's Rate; the row stays one line at 360 and 375 px), then Zoom out, Zoom in, Centre on VFO and Freeze in view (the
 * single-pointer twins of pinch and pan, WCAG 2.5.1 / 2.5.7), and the rest
 * under "More spectrum tools", a disclosure list whose toggles say their
 * state in their names ("Peak hold, on": a list item has no aria-pressed),
 * with "Level range…" (the dB rail is not beside a phone's spectrum).
 *
 * On a tablet (at 834 px the whole set wrapped Full screen onto a row
 * of its own, 44 px of canvas lost) the title and the full view info stay,
 * with the same four plus Full screen in view; Peak hold, Markers, Auto
 * range and Save as PNG go under "More spectrum tools" (no "Level range…":
 * a tablet has the dB rail).
 *
 * "Display settings" opens the display settings in a dialog:
 * a button in the desktop row, "Display settings…" under More on a tablet
 * and a phone.
 */
/**
 * The three presentations draw different sets, so a resize or a page zoom
 * across 640 or 1280 px can remove the focused button (Peak hold goes into
 * More on a tablet). Focus that would land on <body> moves to the button of
 * the same name in the new set, else to "More spectrum tools" (WCAG 2.4.3).
 */
const nameOf = el => (el.getAttribute?.('aria-label') ?? el.textContent ?? '').trim();

function useToolbarFocusKept(ref, presentation) {
  const last = useRef(null);
  const shown = useRef(presentation);
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar) return undefined;
    const onFocusIn = event => {
      last.current = nameOf(event.target);
    };
    const onFocusOut = event => {
      // Focus that went somewhere else on purpose is not ours to bring back.
      if (event.relatedTarget && !bar.contains(event.relatedTarget)) last.current = null;
    };
    bar.addEventListener('focusin', onFocusIn);
    bar.addEventListener('focusout', onFocusOut);
    return () => {
      bar.removeEventListener('focusin', onFocusIn);
      bar.removeEventListener('focusout', onFocusOut);
    };
  }, [ref, presentation]);
  useLayoutEffect(() => {
    if (shown.current === presentation) return;
    shown.current = presentation;
    const bar = ref.current;
    const name = last.current;
    if (!bar || !name) return;
    // React may reuse the focused node for another button of the new set
    // (Peak hold's place holds Full screen on a tablet): a renamed node
    // counts as gone.
    const active = document.activeElement;
    const inBar = active && bar.contains(active);
    if (inBar && nameOf(active) === name) return;
    if (!inBar && active && active !== document.body && document.contains(active)) return;
    const buttons = [...bar.querySelectorAll('button')];
    const same = buttons.find(b => nameOf(b) === name);
    (same ?? buttons.find(b => nameOf(b) === bar.dataset.moreLabel) ?? buttons[0])?.focus();
  }, [ref, presentation]);
}

// An icon-only button with its name as a visible tip (label variant).
function Tipped({ label, ...props }) {
  return (
    <InfoTip variant="label" label={label}>
      <IconButton label={label} {...props} />
    </InfoTip>
  );
}

export default function SpectrumToolbar({ frozen, onFreeze, onSavePng, onFullscreen, onLevelRange, onDisplaySettings, viewInfo, viewInfoShort = viewInfo, fullscreen = false }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrSpectrum');
  const { service, settings } = useSdr();
  const presentation = useSdrPresentation();
  const phone = presentation === 'phone';
  const barRef = useRef(null);
  useToolbarFocusKept(barRef, presentation);
  const barProps = { ref: barRef, role: 'toolbar', 'aria-label': t('toolbar.label'), 'data-more-label': t('toolbar.more') };
  const scan = useScanView();
  const scanning = scan.state !== 'idle' && scan.fromHz !== null
    ? (scan.stepHz === null
      ? t('view.scanningSpan', { from: fmt.freqMhz(scan.fromHz), to: fmt.freqMhz(scan.toHz) })
      : t('view.scanning', { from: fmt.freqMhz(scan.fromHz), to: fmt.freqMhz(scan.toHz), step: fmt.compactHz(scan.stepHz) }))
    : null;

  const view = (
    <>
      <Tipped icon={ZoomOut} label={t('toolbar.zoomOut')} onClick={() => service.zoomSpectrum('out')} />
      <Tipped icon={ZoomIn} label={t('toolbar.zoomIn')} onClick={() => service.zoomSpectrum('in')} />
      <Tipped icon={Crosshair} label={t('toolbar.centre')} onClick={() => service.centreViewOnVfo()} />
    </>
  );
  // A circled pause: the display stands still. The snowflake
  // did not read as "freeze"; the circle sets it apart from an audio pause.
  const freeze = (
    <Tipped
      icon={CirclePause}
      label={t('toolbar.freeze')}
      pressed={frozen}
      onClick={onFreeze}
    />
  );
  // The display settings sit next to the spectrum (the rail
  // keeps Source, Radio, Audio). A dialog, so the button says so.
  const display = onDisplaySettings ? (
    <Tipped icon={MonitorCog} label={t('toolbar.display')} aria-haspopup="dialog" onClick={onDisplaySettings} />
  ) : null;
  const fullscreenLabel = t(fullscreen ? 'toolbar.exitFullscreen' : 'toolbar.fullscreen');
  const fullscreenIcon = fullscreen ? Minimize : Maximize;
  const stated = (key, on) => t(on ? 'toolbar.on' : 'toolbar.off', { tool: t(key) });
  // What a phone and a tablet keep under More, in the desktop row's order.
  const moreItems = [
    { id: 'peak', icon: TrendingUp, label: stated('toolbar.peakHold', settings.peakHold), onSelect: () => service.setPeakHold(!settings.peakHold) },
    { id: 'markers', icon: Flag, label: stated('toolbar.markers', settings.showMarkers), onSelect: () => service.setShowMarkers(!settings.showMarkers) },
    { id: 'auto', icon: ScanLine, label: t('toolbar.autoRange'), onSelect: () => service.setDbMode('auto') },
  ];
  const more = items => (
    <MenuButton iconOnly variant="ghost" icon={Ellipsis} label={t('toolbar.more')} align="end" items={items} />
  );

  if (phone) {
    return (
      <div {...barProps} className={`${S.toolbar} ${S.compact}`}>
        <span className={S.viewInfo}>{scanning ? `${viewInfoShort} · ${scanning}` : viewInfoShort}</span>
        {view}
        {freeze}
        {more([
          ...moreItems,
          // The dB range has no rail beside a phone's spectrum.
          ...(onLevelRange ? [{ id: 'levels', icon: SlidersVertical, label: t('levelRange'), onSelect: onLevelRange }] : []),
          ...(onDisplaySettings ? [{ id: 'display', icon: MonitorCog, label: t('toolbar.displayMore'), onSelect: onDisplaySettings }] : []),
          { id: 'png', icon: Camera, label: t('toolbar.savePng'), onSelect: onSavePng },
          { id: 'fullscreen', icon: fullscreenIcon, label: fullscreenLabel, onSelect: onFullscreen },
        ])}
      </div>
    );
  }

  if (presentation === 'tablet') {
    return (
      <div {...barProps} className={`${S.toolbar} ${S.tablet}`}>
        <span className={S.title}>{t('title')}</span>
        <span className={S.viewInfo}>{scanning ? `${viewInfo} · ${scanning}` : viewInfo}</span>
        {view}
        {freeze}
        <Tipped icon={fullscreenIcon} label={fullscreenLabel} onClick={onFullscreen} />
        {/* Under More, as on a phone: one more button in the row wrapped
            Full screen onto a line of its own at 834 px. */}
        {more([
          ...moreItems,
          { id: 'png', icon: Camera, label: t('toolbar.savePng'), onSelect: onSavePng },
          ...(onDisplaySettings ? [{ id: 'display', icon: MonitorCog, label: t('toolbar.displayMore'), onSelect: onDisplaySettings }] : []),
        ])}
      </div>
    );
  }

  return (
    <div {...barProps} className={S.toolbar}>
      <span className={S.title}>{t('title')}</span>
      <span className={S.viewInfo}>{scanning ? `${viewInfo} · ${scanning}` : viewInfo}</span>
      {view}
      <span className={S.divider} aria-hidden="true" />
      <Tipped
        icon={TrendingUp}
        label={t('toolbar.peakHold')}
        pressed={settings.peakHold}
        onClick={() => service.setPeakHold(!settings.peakHold)}
      />
      <Tipped
        icon={Flag}
        label={t('toolbar.markers')}
        pressed={settings.showMarkers}
        onClick={() => service.setShowMarkers(!settings.showMarkers)}
      />
      {freeze}
      <Button size="sm" onClick={() => service.setDbMode('auto')}>
        {t('toolbar.autoRange')}
      </Button>
      <span className={S.divider} aria-hidden="true" />
      <Tipped icon={Camera} label={t('toolbar.savePng')} onClick={onSavePng} />
      {display}
      <Tipped icon={fullscreenIcon} label={fullscreenLabel} onClick={onFullscreen} />
    </div>
  );
}

/** "1.2 MHz · RBW 293 Hz": the phone's view info. */
export function formatViewInfoShort(t, fmt, { viewWidthHz, rbwHz }) {
  return t('viewInfoShort', { span: fmt.compactHz(viewWidthHz), rbw: fmt.compactHz(rbwHz) });
}

/** "600 kHz of 2.4 MHz · RBW 293 Hz". */
export function formatViewInfo(t, fmt, { viewWidthHz, captureWidthHz, rbwHz }) {
  return t('viewInfo', {
    span: fmt.compactHz(viewWidthHz),
    capture: fmt.compactHz(captureWidthHz),
    rbw: fmt.compactHz(rbwHz),
  });
}
