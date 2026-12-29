'use client';

import { AudioLines, ChevronDown, ChevronUp, PictureInPicture2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import eventBus from '@/class/EventBus';
import { createPortal } from 'react-dom';
import useDocumentPip from '@/hooks/useDocumentPip';
import Button from '@/ui/Button/Button';
import IconButton from '@/ui/IconButton/IconButton';
import Tabs, { TabPanel } from '@/ui/Tabs/Tabs';
import { useSdr } from '../SdrProvider/SdrProvider';
import SdrTuning from '../SdrTuning/SdrTuning';
import { VfoActions, VfoModeRow } from '../SdrTuning/VfoBar';
import VolumeRow from '../SdrTuning/VolumeRow';
import SdrSpectrum from '../SdrSpectrum/SdrSpectrum';
import PlaybackBar from '../SdrPlayback/PlaybackBar';
import SdrTuneSheet from '../SdrTuneSheet/SdrTuneSheet';
import { useSdrPresentation } from '../useSdrPresentation';
import { useMarksCount } from '../waterfallMarks';
import { useDecodersAvailable } from '../useDecodersAvailable';
// The responsibility notice is hosted here, in the workspace chunk, not in the lazy
// Decoders tab: the tab's own chunk group importing @/ui/Dialog made
// Turbopack re-split the pages' shared chunks (+174 B gzip on /en and
// /en/guides, the shared-chunk re-split trap); the workspace already holds Dialog.
import LegalNoticeDialog from '../SdrDecoders/LegalNoticeDialog';
import EventsBody from './EventsBody';
import RdsBody from './RdsBody';
import RecordingsBody from './RecordingsBody';
import SignalsList from './SignalsList';
import { useSignalsCount } from './useSignalsInView';
import { tabId } from '@/ui/Tabs/Tabs';
import cx from '@/ui/cx';
import S from './SdrCenterColumn.module.scss';

// The tabs whose bodies exist. Signal history (before Recordings) is
// hidden until it is built (SdrWorkspace keeps its name,
// `output.history`). The design draws it; the product shows only what works.
// Events is the waterfall marks' text twin; its name lives in
// SdrOutput (`tabs.events`), the others' in SdrWorkspace. Decoders
// (after RDS) is there only while the registry has a decoder to offer
// (useDecodersAvailable); its name is SdrDecoders'.
const OUTPUT_TABS = ['signals', 'events', 'rds', 'recordings'];
const OUTPUT_TABS_DECODERS = ['signals', 'events', 'rds', 'decoders', 'recordings'];

// The Decoders tab's body: its own lazy chunk (the cards, the add menu, the
// notice and the views), mounted only while the tab is active. ONE inline
// dynamic(), no named loader, no prefetch (the radio-dock / bridge-host trap).
const DecodersTab = dynamic(() => import('../SdrDecoders/DecodersTab'), { ssr: false });

/**
 * The Output bar: collapsed,
 * the label with ghost tab buttons (Signals and Recordings carry live
 * counts) and the expand chevron; expanded, a real tablist with the PiP
 * pop-out, the collapse chevron and the tabpanel. The popped window mirrors
 * the active tab's body.
 *
 * Either way it is ONE row: the row's last cell holds
 * the chevron (and the pop-out), right-aligned on the first line; the tabs
 * wrap inside their own cell when the column is narrow, never pushing the
 * chevron onto a line of its own. On a desktop and a tablet it is open for
 * good (no chevron), its body at least 500 px tall, the
 * Signals and Events grids scrolling inside it.
 */
function OutputBar({ collapsible }) {
  const t = useTranslations('SdrWorkspace');
  const to = useTranslations('SdrOutput');
  const td = useTranslations('SdrDecoders');
  const { settings } = useSdr();
  const { any: decoders } = useDecodersAvailable();
  const outputTabs = decoders ? OUTPUT_TABS_DECODERS : OUTPUT_TABS;
  // "Decode here"'s frequency: where the add menu starts an iq decoder.
  const [decodeFreqHz, setDecodeFreqHz] = useState(null);
  // The responsibility notice the Decoders tab asked for: { name, doc, returnFocus,
  // onAccept } or null; `doc` is the window that asked.
  const [notice, setNotice] = useState(null);
  const [openState, setOpen] = useState(false);
  // On a desktop and a tablet the section is open for good
  // (no chevron); only the phone's Radio view keeps the collapsed bar.
  const open = collapsible ? openState : true;
  const [tabState, setTab] = useState('signals');
  // A tab that is no longer offered (the registry has no decoder) shows Signals.
  const tab = outputTabs.includes(tabState) ? tabState : 'signals';
  const signalCount = useSignalsCount();
  const eventCount = useMarksCount();
  const counts = { signals: signalCount, events: eventCount, recordings: settings.recordings.length };
  const tabName = value => {
    if (value === 'events') return to('tabs.events');
    if (value === 'decoders') return td('tab');
    return t(`output.${value}`);
  };
  const pip = useDocumentPip({
    width: 740,
    height: 320,
    title: `${t('output.label')} – ${tabName(tab)}`,
  });

  // Collapsing the panel closes the popped window with it.
  useEffect(() => {
    if (!open) pip.close();
  }, [open, pip]);

  // A notice the PiP Output window asked for opens there (its own
  // modal, that window inert), not behind it on the page; the window
  // closing cancels it (it asked from a window that is gone).
  const pipDoc = pip.container?.ownerDocument ?? null;
  const noticeInPip = Boolean(notice?.doc && typeof document !== 'undefined' && notice.doc !== document);
  // Adjusted during render (React's pattern for state derived from a change).
  if (noticeInPip && notice.doc !== pipDoc) setNotice(null);
  // The Dialog primitive hands focus back through the page's own document;
  // in the PiP window the tab puts it back on its Add decoder itself.
  const closeNotice = () => {
    const pending = notice;
    setNotice(null);
    if (pending?.doc && pending.doc !== document) setTimeout(() => pending.returnFocus?.(), 0);
    return pending;
  };

  const openTab = value => {
    setTab(value);
    setOpen(true);
  };

  // "Open recordings" on the lost banner (and any later caller): expand the
  // bar on that tab and put focus on the tab, where the user lands.
  const [focusRequest, setFocusRequest] = useState(0);
  const offered = useRef(outputTabs);
  useLayoutEffect(() => {
    offered.current = outputTabs;
  });
  useEffect(() => {
    const onOpen = payload => {
      const value = payload?.tab;
      if (!offered.current.includes(value)) return;
      openTab(value);
      setFocusRequest(n => n + 1);
    };
    // "Decode here" (the spectrum's actions menu): the Decoders tab, with
    // the iq decoders offered at that frequency.
    const onDecode = payload => {
      if (!offered.current.includes('decoders')) return;
      const hz = payload?.freqHz;
      setDecodeFreqHz(Number.isFinite(hz) && hz > 0 ? hz : null);
      openTab('decoders');
      setFocusRequest(n => n + 1);
    };
    eventBus.on('sdrOpenOutput', onOpen);
    eventBus.on('sdrOpenDecoders', onDecode);
    return () => {
      eventBus.off('sdrOpenOutput', onOpen);
      eventBus.off('sdrOpenDecoders', onDecode);
    };
  }, []);
  // Keyed on a request counter, not on open/tab: asking again for the tab
  // that is already open must still move focus to it.
  useEffect(() => {
    if (focusRequest > 0) document.getElementById(tabId('sdr-output', tab))?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest]);

  const tabs = outputTabs.map(value => ({ value, label: tabName(value), count: counts[value] }));

  const bodies = {
    signals: <SignalsList />,
    events: <EventsBody />,
    rds: <RdsBody />,
    decoders: <DecodersTab freqHz={decodeFreqHz} onClearFreq={() => setDecodeFreqHz(null)} onNotice={setNotice} />,
    recordings: <RecordingsBody />,
  };

  return (
    <div
      role="region"
      aria-label={t('output.label')}
      className={cx(S.output, open && S.open, !collapsible && S.always)}
      data-sdr-output-always={collapsible ? undefined : ''}
      data-testid="sdr-output-bar"
    >
      {open ? (
        <>
          <div className={S.tabRow}>
            <Tabs label={t('output.label')} tabs={tabs} value={tab} onChange={setTab} idBase="sdr-output" className={S.outputTabs} />
            <div className={S.rowEnd}>
              {pip.supported && (
                <IconButton
                  icon={PictureInPicture2}
                  label={to('popout')}
                  pressed={pip.isOpen}
                  onClick={pip.toggle}
                />
              )}
              {collapsible && (
                <IconButton
                  icon={ChevronDown}
                  label={t('output.hide')}
                  aria-expanded={open}
                  onClick={() => setOpen(false)}
                />
              )}
            </div>
          </div>
          {outputTabs.map(value => (
            <TabPanel key={value} idBase="sdr-output" value={value} active={tab === value} className={S.panel}>
              {/* Only the shown tab's body: open for good,
                  the hidden ones would re-render on every mark and tick. */}
              {tab === value ? bodies[value] : null}
            </TabPanel>
          ))}
          {pip.container && createPortal(<div className={S.pipBody}>{bodies[tab]}</div>, pip.container)}
        </>
      ) : (
        <div className={S.tabRow}>
          <div className={S.rowMain}>
            <span className={S.outputHead}>
              <AudioLines className={S.outputIcon} aria-hidden="true" />
              <span className={S.outputLabel}>{t('output.label')}</span>
              <span className={S.outputDivider} aria-hidden="true" />
            </span>
            {outputTabs.map(value => (
              <Button
                key={value}
                variant="ghost"
                onClick={() => openTab(value)}
                className={S.outputTab}
              >
                {counts[value] == null ? tabName(value) : `${tabName(value)} · ${counts[value]}`}
              </Button>
            ))}
          </div>
          <div className={S.rowEnd}>
            <IconButton
              icon={ChevronUp}
              label={t('output.show')}
              aria-expanded={open}
              onClick={() => setOpen(true)}
            />
          </div>
        </div>
      )}
      {decoders && (() => {
        const there = noticeInPip && pip.container !== null && notice.doc === pipDoc;
        const dialog = (
          <LegalNoticeDialog
            // A PiP notice whose window is gone never opens on the page.
            open={notice !== null && (!noticeInPip || there)}
            onCancel={() => { closeNotice(); }}
            onAccept={() => {
              const pending = closeNotice();
              pending?.onAccept();
            }}
          />
        );
        return there ? createPortal(dialog, pip.container) : dialog;
      })()}
    </div>
  );
}

/**
 * The VFO section. Tablet and desktop: "Tuning", the tablist and the active
 * VFO's card. The phone: the same section holds the VFO's tuning row,
 * and with one VFO there is no tablist, so the section is named after it
 * ("VFO A"); with two or more it is "Tuning" again, over the tablist.
 */
function TuneSection({ phone }) {
  const t = useTranslations('SdrTune');
  const { activeVfo, vfos } = useSdr();
  const single = phone && vfos.length === 1;
  return (
    <section
      aria-label={single ? t('section.vfo', { id: activeVfo.id }) : t('section.label')}
      className={S.section}
      data-testid="sdr-tune-section"
    >
      <SdrTuning layout={phone ? 'split' : 'card'} />
    </section>
  );
}

/**
 * The phone's rows under the spectrum, in reading order: Mode ·
 * Bandwidth · Step and the squelch field, the active VFO's actions (Preset
 * first; Remove is in the tab row), the volume row. They read the
 * session only (never the 10 Hz levels), and stay operable while the stick
 * is lost, like the card's controls: every setter applies on the next connect.
 */
function PhoneRows() {
  const { activeVfo } = useSdr();
  return (
    <div className={S.phoneRows} data-testid="sdr-phone-rows">
      <VfoModeRow vfo={activeVfo} layout="split" />
      <VfoActions vfo={activeVfo} layout="split" />
      <VolumeRow />
    </div>
  );
}

// A control's name as the user meets it: its aria-label, its <label>, or
// its text (a button's words).
function controlName(el) {
  return (el.getAttribute('aria-label') ?? el.labels?.[0]?.textContent ?? el.textContent ?? '').trim();
}

/**
 * Focus across a presentation flip (a rotation or a resize across 640 px).
 * The frequency field and the spectrum keep their elements, but the mode
 * row, the VFO's actions, the volume row and the VFO tabs move (the phone's
 * order is not the card's), and a removed focused control leaves focus on
 * <body> (WCAG 2.4.3). The column remembers the control focused inside it
 * (`focusin` anywhere: focus that went elsewhere is forgotten, as is focus
 * a press took away from a control that is still there), and after the
 * flip, if focus fell to <body>, it goes to the control of the same name
 * (Mode, a VFO tab), else to the frequency field.
 */
function useFocusAcrossPresentations(columnRef, phone) {
  const last = useRef(null);
  useEffect(() => {
    const onIn = event => {
      const column = columnRef.current;
      const target = event.target;
      last.current = column?.contains(target)
        ? { tag: target.tagName, name: target.closest('[data-sdr-freq]') ? null : controlName(target) }
        : null;
    };
    const onOut = event => {
      if (event.relatedTarget) return; // focusin records where it went
      // A removed control (the flip) is gone by the next microtask; one
      // that is still there lost focus to a press on nothing focusable.
      const target = event.target;
      queueMicrotask(() => { if (target.isConnected) last.current = null; });
    };
    document.addEventListener('focusin', onIn);
    document.addEventListener('focusout', onOut);
    return () => {
      document.removeEventListener('focusin', onIn);
      document.removeEventListener('focusout', onOut);
    };
  }, [columnRef]);

  const shown = useRef(phone);
  useLayoutEffect(() => {
    if (shown.current === phone) return undefined;
    shown.current = phone;
    const wanted = last.current;
    const column = columnRef.current;
    const active = document.activeElement;
    if (!wanted || !column || (active && active !== document.body && active.isConnected)) return undefined;
    const same = wanted.name
      ? [...column.querySelectorAll(wanted.tag)].find(el => controlName(el) === wanted.name && !el.closest('[inert]'))
      : null;
    (same ?? column.querySelector('[data-sdr-freq]'))?.focus();
    if (document.activeElement && document.activeElement !== document.body) return undefined;
    // Focus was in the phone's Tune sheet, a modal over the column: the
    // sheet went with the phone, and the rest of the page is still inert
    // until its clean-up (MobileSheet's useInertOthers, a passive effect)
    // has run, after this one, so the focus above did nothing. Try the
    // frequency field again once the page is live, a few frames at most.
    let frame = 0;
    let tries = 0;
    const retry = () => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      const field = column.querySelector('[data-sdr-freq]');
      if (field && !field.closest('[inert]')) field.focus();
      else if (++tries < 10) frame = requestAnimationFrame(retry);
    };
    frame = requestAnimationFrame(retry);
    return () => cancelAnimationFrame(frame);
  }, [phone, columnRef]);
}

/**
 * The VFO bar's height as `--sdr-tune-h` on the column, for the desktop's
 * spectrum card (it fills the first screen under the bar,
 * whose height changes with the VFO tab rows, the RDS line, a locale).
 * A file session's transport bar sits between the two: its slot's
 * height and the column's gap count too (the slot is `display: none`,
 * 0 px, while no file plays). Whole pixels, written only when they change.
 */
function useTuneHeight(columnRef, enabled) {
  useLayoutEffect(() => {
    const column = columnRef.current;
    const tune = column?.querySelector('[data-testid="sdr-tune-section"]');
    const playback = column?.querySelector('[data-sdr-playback-slot]');
    if (!enabled || !tune) return undefined;
    let last = -1;
    const write = () => {
      const bar = playback ? playback.getBoundingClientRect().height : 0;
      const gap = bar > 0 ? Number.parseFloat(getComputedStyle(column).rowGap) || 0 : 0;
      const h = Math.ceil(tune.getBoundingClientRect().height + bar + gap);
      if (h === last) return;
      last = h;
      column.style.setProperty('--sdr-tune-h', `${h}px`);
    };
    write();
    if (typeof ResizeObserver !== 'function') return () => column.style.removeProperty('--sdr-tune-h');
    const observer = new ResizeObserver(write);
    observer.observe(tune);
    if (playback) observer.observe(playback);
    return () => {
      observer.disconnect();
      column.style.removeProperty('--sdr-tune-h');
    };
  }, [columnRef, enabled]);
}

/**
 * The workspace centre column: the Tuning section (VFO tabs + tune card),
 * the Spectrum + waterfall section, and the Output bar. On a phone it is the
 * Radio view: the VFO section, the spectrum, the mode row, the VFO's
 * actions, the volume row and the Output bar, in that DOM order (WCAG 1.3.2:
 * no CSS `order`). The spectrum and the Output bar keep their places in the
 * tree across a presentation change, so a rotation does not remount them
 * (the waterfall keeps its history, the Output bar its tab). The phone's
 * Tune sheet (the `tune` view) comes last: closed it is hidden, open it
 * is a modal over the page; tablet and desktop tune in the VFO field.
 *
 * On a desktop the page scrolls (`data-sdr-fill`, read by
 * this module's styles and by the spectrum's): the VFO bar at its own
 * height, the spectrum card filling the rest of the first screen (at least
 * 560 px), the Output section below, open for good (as on a
 * tablet). Tablets and phones keep the page flow.
 */
export default function SdrCenterColumn({ frozen = false }) {
  const ts = useTranslations('SdrSpectrum');
  const presentation = useSdrPresentation();
  const phone = presentation === 'phone';
  const fill = presentation === 'desktop';
  const columnRef = useRef(null);
  useFocusAcrossPresentations(columnRef, phone);
  useTuneHeight(columnRef, fill);
  // A lost stick freezes the spectrum card only: its canvases are aria-hidden
  // drawings and its controls have no stream to act on. The rest of the
  // workspace stays readable and operable (every setter applies on the next
  // connect), which `inert` on the whole workspace would not allow.
  return (
    <div ref={columnRef} className={S.column} data-testid="sdr-center-column" data-sdr-fill={fill ? '' : undefined}>
      <TuneSection phone={phone} />
      {/* The file session's transport: one element at every
          presentation, in a slot that is always here (empty and not drawn
          while no file plays), so the spectrum keeps its place in the tree. */}
      <div className={S.section} data-sdr-playback-slot="">
        <PlaybackBar />
      </div>
      <section
        aria-label={ts('section')}
        className={cx(S.section, fill && S.fill, frozen && S.frozen)}
        data-testid="sdr-spectrum-section"
        inert={frozen || undefined}
      >
        <SdrSpectrum />
      </section>
      {phone ? <PhoneRows /> : null}
      <OutputBar collapsible={phone} />
      {phone ? <SdrTuneSheet /> : null}
    </div>
  );
}
