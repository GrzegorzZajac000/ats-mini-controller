'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowDown, BookOpen, PanelRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import UtcTime from '@/features/controller/StatusBar/UtcTime';
import { SDR_STATUS } from '@/sdr/SdrService';
import { getHealthSnapshot, getServerHealthSnapshot, getService, subscribeLevels } from '@/sdr/sdrStore';
import { RTLSDR_STATIC_CAPABILITIES } from '@/sdr/sources/rtlsdr/rtlsdrCapabilities.js';
import { VFO_MODE_LABELS } from '@/sdr/tuning';
import { formatCount, formatDuration, formatFreqGrouped } from '@/functions/sdrFormat';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import IconButton from '@/ui/IconButton/IconButton';
import Readout, { ReadoutList } from '@/ui/Readout/Readout';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { useSdr } from '../SdrProvider/SdrProvider';
import useReconnectLost from '../useReconnectLost';
import { useSettingGuard } from '../settingFailure';
import { useRecordingsLive } from '../useRecordingsLive';
import useSdrPresentation from '../useSdrPresentation';
import { useSdrCapabilities } from '../useSdrCapabilities';
import { SIDE_PANEL_ID, useSidePanelOpen } from '../sidePanelStore';
import SdrConnectionMenu from './SdrConnectionMenu';
import SdrToolsMenu, { rescueDialogFocus } from './SdrToolsMenu';
import SdrLogbookDialog from './SdrLogbookDialog';
import StripVolume from './StripVolume';
import OverloadBadge from './OverloadBadge';
import { useOverload } from '../useOverload';
import { useSdrFormat } from '../useSdrFormat';
import { isFileCaps } from '../sdrFile';
import S from './SdrStatusBar.module.scss';

/**
 * The rate the drop toast and the strip's "Lower to" button propose, from
 * the source's capabilities (an RTL stick's when none are given): its
 * stable default (1.8 MS/s on a stick)
 * from above it; at or below it, the next lower rate it offers; none at the
 * lowest (there is nothing lower to offer).
 */
export function lowerRateFor(rate, caps = RTLSDR_STATIC_CAPABILITIES) {
  if (rate > caps.defaultSampleRate) return caps.defaultSampleRate;
  const lower = caps.sampleRates.filter(r => r < rate);
  return lower.length > 0 ? Math.max(...lower) : null;
}

const fileNames = entries => entries.map(rec => rec.fileName).join(', ');

/**
 * "● REC 02:13",
 * shown while any capture runs, a scheduled one too. The dot is decoration:
 * the word says it (WCAG 1.4.1), "Recording" to a screen reader, "REC" on
 * screen. The timer ticks once a second and is not a live region; the start
 * and the save are announced once by RecAnnouncer. Its own component, so a
 * tick re-renders this item, not the strip. One session, one item: the file
 * holds the mix (every audible VFO, or the whole capture for IQ), so it
 * names no VFO. Stopped, its files still being finished, it says "saving…"
 * in place of the timer (which would sit frozen), until RecAnnouncer says
 * the save; below 1100 px the word is read, not shown, like "paused".
 */
function RecItem() {
  const t = useTranslations('SdrStatus');
  const { recording, durationSec, paused, saving } = useRecordingsLive();
  if (!recording) return null;
  return (
    <p className={S.rec} data-testid="sdr-rec">
      <span className={S.recDot} aria-hidden="true" />
      <VisuallyHidden>{t('rec.label')}</VisuallyHidden>
      <span className={S.recShort} aria-hidden="true">{t('rec.short')}</span>
      {' '}
      {saving
        ? <span className={S.recSaving}>{t('rec.saving')}</span>
        : <time className={S.recTime} dateTime={`PT${durationSec}S`}>{formatDuration(durationSec)}</time>}
      {paused && !saving && <span className={S.recPaused}>{` · ${t('rec.paused')}`}</span>}
    </p>
  );
}

// The drop verdict alone (a boolean), so the strip renders when it changes,
// not on every 2 Hz poll; the detail that ticks is StreamDetail's.
const getDropping = () => getHealthSnapshot()?.streamHealth?.dropping === true;
const getServerDropping = () => false;

/**
 * The desktop's stream detail under the state word ("0 dropped", or the
 * loss while dropping): it ticks with every health poll, so it reads the
 * health itself and the rest of the strip does not render with it.
 */
function StreamDetail() {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrStatus');
  const { streamHealth } = useSyncExternalStore(subscribeLevels, getHealthSnapshot, getServerHealthSnapshot);
  return (
    <span className={S.streamDetail} data-stream-detail="">
      {/* While dropping, the full loss ("50,2 % · 1 203 968/s utraconych")
          from 1680 px, the share alone ("50,2 % utraconych") below it
          (the Polish full detail was 3 px short at 1440 with a
          manual gain, 80 with the overload badge). */}
      {streamHealth.dropping
        ? (
          <>
            <span data-loss="full">
              {t('stream.loss', {
                pct: fmt.number(streamHealth.pct, 1),
                lost: formatCount(streamHealth.lostPerSec),
              })}
            </span>
            <span data-loss="short">{t('stream.lossShort', { pct: fmt.number(streamHealth.pct, 1) })}</span>
          </>
        )
        : t('stream.dropped', { count: formatCount(streamHealth.dropped) })}
    </span>
  );
}

// A recording's transport as one word: 'playing', 'paused' or
// 'ended', read from the structural 'sdrPlayback' event (never the 4 Hz
// position clock), so the strip renders on a play, a pause or the end only.
// Null outside a file session.
function subscribePlayback(onChange) {
  eventBus.on('sdrPlayback', onChange);
  return () => eventBus.off('sdrPlayback', onChange);
}
function getPlaybackWord() {
  const state = getService()?.getPlaybackState?.() ?? null;
  if (!state) return null;
  if (state.ended) return 'ended';
  return state.playing ? 'playing' : 'paused';
}
const getServerPlaybackWord = () => null;

const activeOf = list => list.filter(rec => rec.status === 'active');

// Engine stops that leave no usable file (failSession(): the rows end 'done'
// and empty). Every other auto-stop finalises the file.
const FAILED_STOPS = new Set(['writeError']);

// A counter of such failures, as an external store: failSession() finishes
// the rows and then reports the reason, both before React renders, so a
// snapshot read at render time sees both (an effect's state could land a
// render later, after "saved" was said). One EventBus listener while anyone
// subscribes.
let failures = 0;
const failureListeners = new Set();
const onAutoStopped = reason => {
  if (!FAILED_STOPS.has(reason)) return;
  failures += 1;
  for (const listener of [...failureListeners]) listener();
};
function subscribeFailures(listener) {
  if (failureListeners.size === 0) eventBus.on('sdrRecordingAutoStopped', onAutoStopped);
  failureListeners.add(listener);
  return () => {
    failureListeners.delete(listener);
    if (failureListeners.size === 0) eventBus.off('sdrRecordingAutoStopped', onAutoStopped);
  };
}
const getFailures = () => failures;
const getServerFailures = () => 0;

/**
 * The strip's one polite status, written only on a transition of the
 * capture session: none running -> running says "Recording started: {files}",
 * running -> none says "Recording saved: {files}" for the files that were
 * finished, unless a write failure ended the session (its toast is the
 * alert) or the capture was deleted while it ran. A session that ends as
 * the next starts (every earlier file gone or finished, new ones running)
 * says both, in one message. Progress ticks, the gate's pause and a remount
 * (the language switch) say nothing: the session found at mount is known,
 * not new. Previous-render state is kept the React way (adjusted during
 * render), so no tick is missed between a render and an effect.
 */
function RecAnnouncer() {
  const t = useTranslations('SdrStatus');
  const { list } = useRecordingsLive();
  const failed = useSyncExternalStore(subscribeFailures, getFailures, getServerFailures);
  const [seen, setSeen] = useState(() => ({ list, session: activeOf(list).map(rec => rec.id), failed }));
  const [message, setMessage] = useState('');
  if (seen.list !== list) {
    const active = activeOf(list);
    const activeIds = active.map(rec => rec.id);
    let { session, failed: failedAtStart } = seen;
    const ended = session.length > 0 && !session.some(id => activeIds.includes(id));
    const said = [];
    if (ended) {
      const saved = list.filter(rec => session.includes(rec.id) && rec.status === 'done');
      if (saved.length > 0 && failed === failedAtStart) said.push(t('rec.saved', { file: fileNames(saved) }));
      session = [];
    }
    if (session.length === 0 && active.length > 0) {
      session = activeIds;
      failedAtStart = failed;
      said.push(t('rec.started', { file: fileNames(active) }));
    } else if (active.length > 0) {
      // A file joining a running session (none does today) is part of it.
      session = [...new Set([...session, ...activeIds])];
    }
    if (said.length > 0) setMessage(said.join('. '));
    setSeen({ list, session, failed: failedAtStart });
  }
  return <VisuallyHidden role="status">{message}</VisuallyHidden>;
}

/**
 * Focus on a strip control that a change of presentation takes away (a
 * resize or a rotation: below 1280 px the Logbook button becomes a Radio
 * tools item; phones have no chip, Radio tools or drawer button, and the
 * chip takes its open menu or Device info dialog with it) would land
 * on <body>; it goes to Radio tools when the strip still has it, else to the
 * VFO frequency field. Only the control that had focus counts, and only if
 * it is gone or hidden: focus the user moved elsewhere is left alone.
 */
/**
 * "Lower to 1.8 MS/s" beside "Dropping samples": the drop
 * toast's action, kept on screen while the loss lasts. One press sets the
 * rate lowerRateFor proposes (through the setting guard: a refusal toasts
 * once and keeps the old rate). Desktop shows the words; tablets the arrow
 * and the rate (below 834 px the arrow alone), the words staying its name (WCAG 2.5.3: the
 * visible "1,8 MS/s" is part of "Zmniejsz do 1,8 MS/s"). Not a live region:
 * it appears with the verdict, which the toast already said. Going away
 * under focus (the new rate is being judged), it hands focus to Radio
 * tools before it leaves, never to <body>.
 */
function LowerRateButton({ rate, onPress, rescue }) {
  const t = useTranslations('SdrStatus');
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    return () => {
      if (el && document.activeElement === el) rescue();
    };
  }, [rescue]);
  const label = t('stream.lowerTo', { rate });
  return (
    <Button ref={ref} variant="secondary" size="sm" icon={ArrowDown} className={S.lowerRate} data-lower-rate="" aria-label={label} onClick={onPress}>
      <span className={S.lowerFull} aria-hidden="true">{label}</span>
      <span className={S.lowerShort} aria-hidden="true">{rate}</span>
    </Button>
  );
}

function useStripFocusRescue(barRef, presentation, toolsSelector) {
  const focused = useRef(null);
  const onFocus = event => { focused.current = event.target; };
  const onBlur = event => {
    // A blur to a known place is the user's (or a dialog's); a removal may
    // blur with no relatedTarget, and is judged below.
    if (event.relatedTarget) focused.current = null;
  };
  useLayoutEffect(() => {
    const was = focused.current;
    // Still there and drawn (checkVisibility: not under a hidden ancestor).
    if (!was || (was.isConnected && !was.closest('[hidden]') && was.checkVisibility?.() !== false)) return;
    focused.current = null;
    // Focus still on the hidden control (the browser blurs it only at its
    // next rendering update), or already fallen to <body>: hand it on.
    const active = document.activeElement;
    if (active && active !== document.body && active !== was) return;
    const target = barRef.current?.querySelector(toolsSelector) ?? document.querySelector('[data-sdr-freq]');
    target?.focus();
  }, [presentation, barRef, toolsSelector]);
  return { onFocus, onBlur };
}

/**
 * The SDR mode's live strip:
 * connection chip, active VFO, mode, sample rate, gain, PPM,
 * stream health, REC, Logbook, Radio tools and UTC. Rendered by StatusBar
 * instead of the ATS strip whenever the RTL-SDR family is selected.
 *
 * By presentation (useSdrPresentation): a tablet (640–1279,
 * the design) shows the chip, the frequency and mode, Rate and the
 * stream state in words, then the side panel's drawer button and Radio
 * tools as an icon (its words stay the name); no Gain, PPM, stream detail,
 * clock or Logbook button (Logbook is a Radio tools item there). A phone
 * (< 640, the design) shows the frequency and mode, Rate and a stream
 * dot: the dot is decoration, and the state word is read, not shown, while
 * the stream is fine and shown when it is not ("Dropping samples", "No
 * stream"), so the state never rests on colour (WCAG 1.4.1). Phones reach
 * the tools and the logbook from the More sheet, which asks for them by
 * `sdrOpenTool` (SdrToolsMenu, mounted without its trigger) and
 * `sdrOpenLogbook` (here). REC and its timer keep their place everywhere.
 *
 * Like the ATS strip it announces nothing on its 2 Hz ticks. Two things
 * speak: a capture's start and save (RecAnnouncer, once each), and the drop
 * warning: a toast once per stream session and rate, polite (a warning-toned toast in role=status),
 * with a "Use {rate}" action that proposes a rate that can help
 * (lowerRateFor). After a rate change it waits for a clean reading at the
 * new rate before it can warn again, so the old rate's verdict never speaks
 * for the new one; a loss ends the session, so the stream a Reconnect opens
 * is judged afresh.
 */
export default function SdrStatusBar() {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrStatus');
  const tt = useTranslations('SdrTune');
  const { status, activeVfo, settings, service } = useSdr();
  const { phase } = useReconnectLost();
  // The 2 Hz stream health's drop verdict alone, read from the store: it
  // shares the level listeners, but this boolean changes only when the
  // verdict does, so neither the 10 Hz level ticks nor the health polls
  // between verdicts re-render the strip (through useSdrLevels() they did,
  // and with it the tools menu, the chip menu and the logbook panel). The
  // overload verdict likewise.
  const dropping = useSyncExternalStore(subscribeLevels, getDropping, getServerDropping);
  const overloaded = useOverload();
  const { toast: { showToast } } = useDeviceControlContext();
  const guard = useSettingGuard();
  const presentation = useSdrPresentation();
  const caps = useSdrCapabilities();
  const phone = presentation === 'phone';
  const tablet = presentation === 'tablet';
  const desktop = presentation === 'desktop';
  const sideOpen = useSidePanelOpen();
  const [logbookOpen, setLogbookOpen] = useState(false);
  const dropToastShown = useRef(false);
  const barRef = useRef(null);
  const focusRescue = useStripFocusRescue(barRef, presentation, `.${S.tools} button`);

  const live = status === SDR_STATUS.RUNNING;
  const lost = phase !== null;
  const connected = live || lost;
  // The side panel (the tablet's drawer) exists with the workspace's grid:
  // streaming, stopping, or lost and reconnecting.
  const hasPanel = live || status === SDR_STATUS.STOPPING || lost;
  const streamState = lost ? 'lost' : live && dropping ? 'dropping' : 'ok';
  // A recording has no stream health (no stats): its word is the
  // transport's ("Playing", "Paused", "Ended"), still in the 'ok' state.
  const fileSession = isFileCaps(caps);
  const playbackWord = useSyncExternalStore(subscribePlayback, getPlaybackWord, getServerPlaybackWord);
  // Phones: while the overload badge shows it takes the state word's place
  // (the word is still read); the dot stays.
  const badgeShown = live && overloaded;
  const rescueToTools = useCallback(() => {
    (barRef.current?.querySelector(`.${S.tools} button`) ?? document.querySelector('[data-sdr-freq]'))?.focus();
  }, []);
  const streamWord = fileSession && streamState === 'ok' && playbackWord
    ? t(`stream.${playbackWord}`)
    : t(`stream.${streamState}`);

  // The More sheet and ⌘K ask for the logbook; this strip owns its dialog.
  // Its opener is whatever had focus then (the dialog's rule); a More tile
  // is gone by the time it closes, which rescueDialogFocus covers.
  useEffect(() => {
    const open = () => setLogbookOpen(true);
    eventBus.on('sdrOpenLogbook', open);
    return () => eventBus.off('sdrOpenLogbook', open);
  }, []);
  const closeLogbook = () => {
    setLogbookOpen(false);
    rescueDialogFocus();
  };

  // Once per stream session and rate: a lower rate that still drops asks
  // again, but only once a reading at that rate was clean (the "dropping"
  // still held when the new rate arrives is the old rate's). Only a live
  // stream counts: the lost state (and the reopen after Reconnect) keeps the
  // strip connected, but its stream is gone, so it resets here.
  const toastRate = useRef(null);
  const awaitingClean = useRef(true);
  // The rate a clean reading was last seen at, for the "Lower to" button:
  // like the toast, it speaks only for the rate it judged, so a verdict
  // still held from the old rate never offers a second step down.
  // Adjusted while rendering (React's pattern for state that follows props).
  const [cleanRate, setCleanRate] = useState(null);
  const cleanNow = !live ? null : !dropping ? settings.sampleRate : cleanRate;
  if (cleanNow !== cleanRate) setCleanRate(cleanNow);
  useEffect(() => {
    if (!live) {
      dropToastShown.current = false;
      toastRate.current = null;
      awaitingClean.current = true;
      return;
    }
    if (toastRate.current !== settings.sampleRate) {
      toastRate.current = settings.sampleRate;
      awaitingClean.current = true;
    }
    if (awaitingClean.current) {
      if (dropping) return;
      awaitingClean.current = false;
      dropToastShown.current = false;
    }
    if (!dropping || dropToastShown.current) return;
    dropToastShown.current = true;
    const target = lowerRateFor(settings.sampleRate, caps);
    showToast(
      t('droppingToast.message', { rate: fmt.rate(settings.sampleRate) }),
      'warning',
      8000,
      target === null ? null : {
        label: t('stream.useRate', { rate: fmt.rate(target) }),
        // The stick may refuse the rate too: one toast, the old rate kept.
        onClick: () => guard('sampleRate', () => service.setSampleRate(target)),
      },
      { live: 'polite' },
    );
  }, [live, dropping, settings.sampleRate, caps, service, showToast, guard, t, fmt]);

  // Not on phones: their strip holds no control at all (the More
  // sheet has the tools), and the drop toast's "Use …" is their one press.
  const lowerTarget = !phone && live && dropping && !fileSession && cleanRate === settings.sampleRate
    ? lowerRateFor(settings.sampleRate, caps)
    : null;
  const lowerRate = useCallback(() => {
    if (lowerTarget !== null) guard('sampleRate', () => service.setSampleRate(lowerTarget));
  }, [lowerTarget, guard, service]);

  // Auto gain reads "AGC", as drawn.
  const gainText = settings.gainMode === 'manual' ? `${fmt.plus(settings.gain, 1).replace('+', '')} dB` : t('gainAuto');

  return (
    <section
      ref={barRef}
      className={S.bar}
      aria-label={t('label')}
      data-testid="sdr-status-bar"
      data-presentation={presentation}
      data-connected={connected || undefined}
      data-file={fileSession || undefined}
      onFocus={focusRescue.onFocus}
      onBlur={focusRescue.onBlur}
    >
      <div className={S.inner}>
        {/* Phones: none, the header's connection chip says it. Not
            a hidden one either: its menu and its Device info dialog would
            stay open out of sight, a modal blocking the page. Going, it takes
            them along, and useStripFocusRescue hands their focus on. */}
        {!phone && <SdrConnectionMenu className={S.chip} />}
        {connected && (
          <>
            <span className={S.divider} aria-hidden="true" />
            <p className={S.frequency}>
              {/* Drawn in the radio's digit groups; said in MHz (a screen
                  reader reads "145.500.000 MHz" as 145 million MHz). */}
              <span className={S.freqValue} aria-hidden="true">{formatFreqGrouped(activeVfo.freqHz)}</span>
              <span className={S.unit} aria-hidden="true"> {tt('unit')}</span>
              <VisuallyHidden>{`${fmt.freqMhz(activeVfo.freqHz)} ${tt('unit')}`}</VisuallyHidden>
              <> <Badge tone="accent" className={S.mode}>{VFO_MODE_LABELS[activeVfo.mode] ?? activeVfo.mode}</Badge></>
            </p>
            {live && desktop && (
              <>
                {/* With the meters only: below 1440 and while lost it would divide nothing. */}
                <span className={`${S.divider} ${S.metersDivider}`} aria-hidden="true" data-meters-divider="" />
                <ReadoutList className={S.meters}>
                  <Readout label={t('rate')} value={fmt.rate(settings.sampleRate)} />
                  {/* A source without a gain (a recording) has none to show. */}
                  {(caps.gain.auto || caps.gain.manual) && <Readout label={t('gain')} value={gainText} />}
                  {/* A source without a frequency correction has no PPM to show. */}
                  {caps.ppm && <Readout label={t('ppm')} value={fmt.plus(settings.ppm)} />}
                </ReadoutList>
              </>
            )}
            {/* Tablets and phones: Rate alone. */}
            {live && !desktop && (
              <ReadoutList className={S.rate} data-rate="">
                <Readout label={t('rate')} value={fmt.rate(settings.sampleRate)} />
              </ReadoutList>
            )}
            <p
              className={S.stream}
              data-dropping={streamState === 'dropping' || undefined}
              data-stream={streamState}
            >
              {phone && <span className={S.streamDot} aria-hidden="true" data-stream-dot="" />}
              {phone && (streamState === 'ok' || badgeShown)
                ? <VisuallyHidden>{streamWord}</VisuallyHidden>
                : <span className={S.streamState} data-stream-state="">{streamWord}</span>}
              {live && desktop && <StreamDetail />}
            </p>
            {lowerTarget !== null && (
              <LowerRateButton rate={fmt.rate(lowerTarget)} onPress={lowerRate} rescue={rescueToTools} />
            )}
          </>
        )}
        {/* Beside the stream state at every presentation; always
            mounted, for its status region. */}
        <OverloadBadge live={live} rescueFocus={rescueToTools} className={S.overload} />
        <RecItem />
        <span className={S.spacer} />
        {/* The master volume while a stick is connected,
            streaming or lost (the connect screen has nothing
            to play); phones have their Radio-view volume row. */}
        {!phone && connected && <StripVolume />}
        {desktop && (
          <Button variant="ghost" icon={BookOpen} onClick={() => setLogbookOpen(true)} className={S.logbook}>
            <span className={S.logbookLabel}>{t('logbook')}</span>
          </Button>
        )}
        {/* The tablet's side panel is a drawer; its toggle lives here.
            The workspace answers sdrToggleSidePanel and publishes the open
            state (sidePanelStore), and treats presses on this button as the
            drawer's own (not "outside"). */}
        {tablet && hasPanel && (
          <IconButton
            icon={PanelRight}
            label={t('sidePanel')}
            data-testid="sdr-side-toggle"
            aria-expanded={sideOpen}
            aria-controls={SIDE_PANEL_ID}
            onClick={() => eventBus.emit('sdrToggleSidePanel')}
            className={S.sideToggle}
          />
        )}
        <SdrToolsMenu trigger={!phone} className={S.tools} labelClassName={S.toolsLabel} />
        {desktop && (
          <>
            <span className={S.divider} aria-hidden="true" />
            {/* The time over "UTC", one column, no icon. */}
            <p className={S.utc}>
              <UtcTime className={S.time} suffixClassName={S.utcSuffix} />
            </p>
          </>
        )}
      </div>
      <RecAnnouncer />
      <SdrLogbookDialog open={logbookOpen} onClose={closeLogbook} />
    </section>
  );
}
