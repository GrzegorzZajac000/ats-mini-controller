'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, PanelLeftClose, Radio, SlidersHorizontal, Usb, Volume2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { VFO_MODE_LABELS } from '@/sdr/tuning';
import MobileSheet, { useInMobileSheet } from '@/features/controller/MobileSheet/MobileSheet';
import { DEVICE_FAMILY_RTL_SDR, readDeviceFamily } from '@/shell/deviceFamilyStore';
import IconButton from '@/ui/IconButton/IconButton';
import Tabs, { panelId, tabId } from '@/ui/Tabs/Tabs';
import cx from '@/ui/cx';
import { useSdr } from '../SdrProvider/SdrProvider';
import useNonModalOverlay from '../useNonModalOverlay';
import { SurfaceShownProvider } from '../surfaceShown';
import { useSdrCapabilities } from '../useSdrCapabilities';
import AudioBody from './AudioBody';
import RadioBody from './RadioBody';
import PreferencesDialog from './PreferencesDialog';
import SourceBody from './SourceBody';
import { isFileCaps } from '../sdrFile';
import { useSdrFormat } from '../useSdrFormat';
import S from './SdrSettingsRail.module.scss';

const SECTIONS = [
  { id: 'source', icon: Usb },
  { id: 'radio', icon: Radio },
  { id: 'audio', icon: Volume2 },
];
// Display and Recording left the rail: their bodies
// (DisplayBody, RecordingBody, still exported from this folder) open beside
// what they set, the spectrum's toolbar and the VFO bar's Record button.
const SECTION_IDS = new Set(SECTIONS.map(s => s.id));
/** The three sections, in order, with their icons (the strips' shortcuts). */
export const SETTINGS_SECTIONS = SECTIONS;
/** The rail's <aside> id (`aria-controls` of its toggles). */
export const SETTINGS_RAIL_ID = 'sdr-settings-rail';
// The phone's sheet answers this view (viewStore; the tablet's overlay too).
const SHEET_VIEWS = Object.freeze(['settings']);
// The phone sheet's tablist ids (Tabs: `sdr-settings-tab-source`, …).
const TABS_ID = 'sdr-settings';

// The open section outlives the rail's remount (the language switch remounts
// the [locale] layout): on a phone it is the sheet's selected tab, which
// must not jump back to Source under an open sheet. `last` is the section
// shown last, the phone's tab when the accordion has none open (a phone
// always shows one). Leaving RTL-SDR for the ATS family forgets both, as
// the workspace forgets its rails.
const SECTION_DEFAULT = 'source';
const remembered = { section: SECTION_DEFAULT, last: SECTION_DEFAULT };
function useForgetSectionOnLeave() {
  useEffect(() => () => {
    if (readDeviceFamily() !== DEVICE_FAMILY_RTL_SDR) Object.assign(remembered, { section: SECTION_DEFAULT, last: SECTION_DEFAULT });
  }, []);
}

/**
 * The label of the output the user picked, or null for the system default
 * (and while the list is still loading). Looks the list up again whenever
 * the choice or the set of devices changes.
 */
function useOutputName(service, deviceId, numbered) {
  const [name, setName] = useState(null);
  // The label builder is a fresh closure every render; the effect reads the
  // latest through a ref so only the device and its id restart the lookup.
  const numberedRef = useRef(numbered);
  useEffect(() => {
    numberedRef.current = numbered;
  });
  useEffect(() => {
    if (deviceId === 'default') return undefined;
    let live = true;
    const load = async () => {
      const list = (await service.listAudioOutputs()).filter(o => o.deviceId !== 'default');
      const index = list.findIndex(o => o.deviceId === deviceId);
      if (live) setName(index < 0 ? null : (list[index].label || numberedRef.current(index + 1)));
    };
    load();
    globalThis.navigator?.mediaDevices?.addEventListener?.('devicechange', load);
    return () => {
      live = false;
      globalThis.navigator?.mediaDevices?.removeEventListener?.('devicechange', load);
    };
  }, [service, deviceId]);
  return deviceId === 'default' ? null : name;
}

/**
 * The Radio summary, two items: the mode, then the squelch threshold
 * while the squelch is on (the stored whole dB, as the VFO bar's field shows
 * it), else the AGC; RAW and IQ have no AGC, so their width.
 */
function radioSummary(t, vfo, fmt) {
  const mode = VFO_MODE_LABELS[vfo.mode] ?? vfo.mode;
  if (vfo.squelchEnabled) {
    const thr = vfo.squelchOpenOn === 'snr'
      ? t('summary.snr', { v: fmt.plus(vfo.squelchSnrDb, 0) })
      : fmt.dbfs(vfo.squelchDbfs);
    return t('summary.radioSquelch', { mode, thr });
  }
  if (vfo.mode === 'raw' || vfo.mode === 'iq') return t('summary.radio', { mode, bw: fmt.compactHz(vfo.bandwidth) });
  return t('summary.radioAgc', { mode, agc: t(`summary.agc.${vfo.agcPreset}`) });
}

/**
 * A section request (`{ id, n }`, a new object each time; `id` null for
 * "whichever is open"): open that section and, once the rail is shown, put
 * focus on its trigger. Asking again for the open section must still move
 * focus, hence the object rather than the id. Returns the open section and
 * its setter.
 */
function useSectionRequest(section, open, railRef) {
  // A remembered section the rail no longer has (Display, Recording once)
  // falls back to the default.
  const [openSection, setOpenSection] = useState(SECTION_IDS.has(remembered.section) || remembered.section === null ? remembered.section : SECTION_DEFAULT);
  useEffect(() => {
    remembered.section = openSection;
    if (openSection) remembered.last = openSection;
  }, [openSection]);
  // Adjusted while rendering (React's pattern for state that follows a
  // prop), so the effect below already sees the section open.
  const [applied, setApplied] = useState(section);
  if (section !== applied) {
    setApplied(section);
    // A request for a section the rail does not have opens nothing.
    if (section?.id && SECTION_IDS.has(section.id)) setOpenSection(section.id);
  }
  const focused = useRef(null);
  useEffect(() => {
    // A request made while the rail is hidden (a tablet's overlay waiting for
    // its Back to land) is kept until the rail shows.
    if (!section || !open || focused.current === section) return;
    focused.current = section;
    const id = (SECTION_IDS.has(section.id) ? section.id : null) ?? openSection ?? SECTIONS[0].id;
    // A phone's sheet has no triggers: the sheet takes focus itself.
    railRef.current?.querySelector(`[data-sdr-rail-trigger="${id}"]`)?.focus();
  }, [section, open, openSection, railRef]);
  return [openSection, setOpenSection];
}

/**
 * The left rail: a card with a header and five
 * disclosures, one open at a time (VS Code pattern). A collapsed section
 * shows a live summary of at most two items, wrapping under its title, never
 * cut. The card scrolls as one: the open section's body has
 * no scroll box of its own (no nested scroll).
 *
 * One element in every presentation (a remounted Source body would
 * cancel a running filter measurement): `presentation` 'rail' (desktop, the
 * 280 px column) or 'overlay' (tablet, a 320 px non-modal card beside the
 * strip) or 'sheet' (phone, the modal sheet "Receiver settings",
 * MobileSheet, open with the view `settings` while the stick streams,
 * `open`; the header goes, the sheet has its title, and the five
 * disclosures' triggers give way to a tablist at the top, one section shown,
 * its body the tabpanel); closed or collapsed, it stays mounted and
 * `hidden`, so its open section and its body survive. The sheet's element
 * wraps the card in every presentation (`display: contents` above 640 px)
 * and the card keeps frame → (header | tablist) → sections → [trigger,
 * body] at the same positions, so a rotation never remounts a body.
 * `section`: a request from a strip shortcut, the Radio view or ⌘K (see
 * useSectionRequest). `dismiss`: the overlay's close rules
 * (useNonModalOverlay: `onClose`, `openerRef`, `fallback`, `exempt`), null
 * where the rail is no overlay.
 */
export default function SdrSettingsRail({ presentation = 'rail', open = true, section = null, onCollapse, dismiss = null }) {
  const t = useTranslations('SdrWorkspace');
  // The Preferences dialog sits OUTSIDE the card and its
  // sheet: it opens from Radio tools and ⌘K whether the rail is shown,
  // collapsed or a closed phone sheet, and a modal <dialog> under a hidden
  // ancestor would draw nothing while still blocking the page. A closed
  // <dialog> has no box, so it takes no cell of the workspace grid.
  return (
    <>
      <MobileSheet
        views={SHEET_VIEWS}
        title={t('rail.sheetTitle')}
        connected={presentation === 'sheet' && open}
        className={S.sheetFrame}
      >
        <RailCard presentation={presentation} open={open} section={section} onCollapse={onCollapse} dismiss={dismiss} />
      </MobileSheet>
      <PreferencesDialog />
    </>
  );
}

/**
 * The tablet overlay's place: fixed under the status strip
 * (16 px below it), level with the settings strip when that sits lower (the
 * page not scrolled), 16 px from the strip's end edge. Measured when it opens
 * and on every resize and scroll (batched to a frame): the chrome's own
 * sticky positions decide where its bottom is.
 */
function useOverlayPlace(railRef, active) {
  useLayoutEffect(() => {
    const rail = railRef.current;
    if (!active || !rail) return undefined;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const bar = document.querySelector('[data-testid="sdr-status-bar"]')?.getBoundingClientRect();
      const strip = document.querySelector('[data-testid="sdr-settings-strip"]')?.getBoundingClientRect();
      const under = Math.max(0, bar ? bar.bottom : 0) + GAP_PX;
      const top = strip ? Math.max(under, strip.top) : under;
      rail.style.setProperty('--sdr-overlay-top', `${Math.round(top)}px`);
      if (strip) rail.style.setProperty('--sdr-overlay-left', `${Math.round(strip.right + GAP_PX)}px`);
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener('resize', later);
    window.addEventListener('scroll', later, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', later);
      window.removeEventListener('scroll', later);
    };
  }, [railRef, active]);
}
const GAP_PX = 16;

/**
 * A tab of the phone sheet's section tablist: the icon over the
 * strip's short word, five equal tabs that never scroll. The name is the
 * section's full title when that starts with the short word ("Record" →
 * "Recording"), else the short word itself (pl "Zapis" for "Nagrywanie"):
 * either way the visible words begin the name (WCAG 2.5.3).
 */
function sheetTab(section, t) {
  const Icon = section.icon;
  const short = t(`rail.short.${section.id}`);
  const full = t(`section.${section.id}`);
  return {
    value: section.id,
    ariaLabel: full !== short && full.toLowerCase().startsWith(short.toLowerCase()) ? full : undefined,
    label: (
      <>
        <Icon className={S.sheetTabIcon} aria-hidden="true" />
        <span className={S.sheetTabLabel}>{short}</span>
      </>
    ),
  };
}

function RailCard({ presentation, open, section, onCollapse, dismiss }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrWorkspace');
  const ta = useTranslations('SdrAudio');
  const tsrc = useTranslations('SdrSource');
  const { activeVfo, service, settings } = useSdr();
  const caps = useSdrCapabilities();
  const railRef = useRef(null);
  const [openSection, setOpenSection] = useSectionRequest(section, open, railRef);
  useForgetSectionOnLeave();
  const overlay = presentation === 'overlay';
  // In the phone's sheet: no header (the sheet has the title and the close
  // button), a tablist instead of the triggers, always one section shown.
  const inSheet = useInMobileSheet();
  if (inSheet && openSection === null) setOpenSection(SECTION_IDS.has(remembered.last) ? remembered.last : SECTION_DEFAULT);
  const { onKeyDown, onBlur } = useNonModalOverlay({ ...dismiss, open: open && !!dismiss, panelRef: railRef });
  useOverlayPlace(railRef, overlay && open);

  // The audio summary names an output only when the user picked one: the
  // browser does not name the default device, and "System default" would
  // just repeat the select.
  const outputName = useOutputName(service, settings.outputDeviceId, n => ta('out.numbered', { n }));

  // Source says at most two things: the rate and the gain,
  // or the rate and the HF path while the capture's centre sits on one (the
  // receiver's own ranges say which, useSdrCapabilities).
  // A centre of 0 Hz is no capture yet (the service's idle value).
  const centre = settings.captureCenterHz;
  const hfPath = centre > 0 ? caps.ranges.find(r => r.path && centre >= r.fromHz && centre <= r.toHz)?.path : undefined;
  const summaries = {
    // A recording has no gain and no HF path: its rate and that it is a file.
    source: isFileCaps(caps) ? tsrc('file.summary', { rate: fmt.rate(settings.sampleRate) }) : t('summary.source', {
      rate: fmt.rate(settings.sampleRate),
      gain: hfPath
        ? t(`summary.hf.${hfPath === 'upconverter' ? 'upconverter' : 'direct'}`)
        : settings.gainMode === 'manual' ? t('summary.gainDb', { gain: fmt.number(settings.gain, 1) }) : t('summary.gainAuto'),
    }),
    radio: radioSummary(t, activeVfo, fmt),
    audio: outputName
      ? t('summary.audioOut', { v: settings.volume, out: outputName })
      : t('summary.audio', { v: settings.volume, filter: t(`summary.filter.${settings.audioFilter}`) }),
  };
  const bodies = {
    source: <SourceBody />,
    radio: <RadioBody />,
    audio: <AudioBody />,
  };

  return (
    <SurfaceShownProvider value={open}>
      {/* Inside the phone's sheet the dialog is the container: no second
          landmark, no second name. */}
      <aside
        ref={railRef}
        id={SETTINGS_RAIL_ID}
        role={inSheet ? 'none' : undefined}
        aria-label={inSheet ? undefined : overlay ? t('rail.overlayLabel') : t('rail.title')}
        className={cx(S.rail, overlay && S.overlay, inSheet && S.inSheet)}
        data-testid="sdr-settings-rail"
        data-presentation={presentation}
        data-sdr-surface=""
        data-motion={overlay ? '' : undefined}
        hidden={!open || undefined}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
      >
        {inSheet ? (
          <Tabs
            label={t('rail.sheetTitle')}
            idBase={TABS_ID}
            value={openSection}
            onChange={setOpenSection}
            className={S.sheetTabs}
            tabs={SECTIONS.map(s => sheetTab(s, t))}
          />
        ) : (
          <div className={S.header}>
            <SlidersHorizontal className={S.headerIcon} aria-hidden="true" />
            <h2 className={S.title}>{t('rail.title')}</h2>
            {/* None on a phone (the sheet closes itself). */}
            {onCollapse && (
              <IconButton
                icon={PanelLeftClose}
                label={t('rail.toggle')}
                aria-expanded={open}
                aria-controls={SETTINGS_RAIL_ID}
                onClick={onCollapse}
                className={S.collapse}
                data-sdr-rail-collapse=""
              />
            )}
          </div>
        )}
        {SECTIONS.map(section => {
          const Icon = section.icon;
          const open = openSection === section.id;
          const body = bodies[section.id];
          const regionId = `sdr-sec-${section.id}`;
          return (
            <div key={section.id} className={cx(S.section, open && S.sectionOpen)}>
              {/* The trigger's slot: empty in the sheet (its tab is the switch). */}
              {!inSheet && (
                <button
                  type="button"
                  className={cx(S.trigger, open && S.open)}
                  aria-expanded={open}
                  aria-controls={regionId}
                  data-sdr-rail-trigger={section.id}
                  onClick={() => setOpenSection(open ? null : section.id)}
                >
                  <ChevronDown className={cx(S.chevron, open && S.chevronOpen)} aria-hidden="true" />
                  <Icon className={S.sectionIcon} aria-hidden="true" />
                  <span className={S.sectionTitle}>{t(`section.${section.id}`)}</span>
                  {!open && <span className={S.summary}>{summaries[section.id]}</span>}
                </button>
              )}
              {/* The same element in every presentation: a region under its
                  disclosure, the selected tab's panel in the sheet. */}
              {open && (
                <div
                  role={inSheet ? 'tabpanel' : 'region'}
                  id={inSheet ? panelId(TABS_ID, section.id) : regionId}
                  aria-labelledby={inSheet ? tabId(TABS_ID, section.id) : undefined}
                  aria-label={inSheet ? undefined : t(`section.${section.id}`)}
                  tabIndex={inSheet ? 0 : undefined}
                  className={S.body}
                >
                  {body}
                </div>
              )}
            </div>
          );
        })}
      </aside>
    </SurfaceShownProvider>
  );
}
