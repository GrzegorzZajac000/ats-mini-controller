'use client';

import { useState, useRef, useEffect, useSyncExternalStore, memo } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { formatFrequencyForMode } from '@/const/bands';
import useModalDialog from '@/hooks/useModalDialog';
import useGeolocation from '@/hooks/useGeolocation';
import useLogbook from '@/hooks/useLogbook';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import VirtualList from '@/ui/VirtualList/VirtualList';
import LogRow from './LogRow';
import FeedTab from './FeedTab';
import SharingSettings from './SharingSettings';
import S from './LogbookPanel.module.scss';

// Row height for the "My log" tab's VirtualList, computed from the current
// root font size rather than a bare pixel constant. Every LogRow has the
// same two-line shape (see LogbookPanel.module.scss's `.row`), so one number
// is exact for every row (VirtualList requires a deterministic height per
// render, not per-item DOM measurement — see VirtualList.js) — but that
// number must track the root font size or it clips: `.rowMeta` (0.68rem) and
// `.rowMain`'s station text (0.82rem) both grow with it, while `.delete`'s
// 24px hit target does not, so at the 16px browser default the two text
// lines plus the 24px button already need ~38.5px against the previous flat
// 44px row (38px content box after 6px padding) — already tight — and at
// Chrome's "Large" (20px root) / "Very large" (24px root) font-size settings
// the same math needs ~41.6px / ~44.8px, which `.row`'s `overflow: hidden`
// then silently clips. Mirrors the exact box model below (1.15 line-height,
// consistent with the plain sans-serif stack used here); the constants must
// be kept in sync with `.row`/`.rowMeta`/`.rowMain`/`.delete` in
// LogbookPanel.module.scss if those ever change.
const ROW_LINE_HEIGHT = 1.15;
const ROW_META_REM = 0.68;
const ROW_MAIN_TEXT_REM = 0.82;
const ROW_DELETE_BUTTON_PX = 24;
const ROW_VERTICAL_PADDING_PX = 6;
const ROW_LINE_GAP_PX = 2;
// Covers cross-browser line-height rounding differences from the 1.15
// assumption above, so a small modeling error still can't clip content.
const ROW_SAFETY_BUFFER_PX = 6;

function computeRowHeight(rootFontSizePx) {
  const metaLine = ROW_META_REM * rootFontSizePx * ROW_LINE_HEIGHT;
  const mainLine = Math.max(ROW_DELETE_BUTTON_PX, ROW_MAIN_TEXT_REM * rootFontSizePx * ROW_LINE_HEIGHT);
  return Math.ceil(ROW_VERTICAL_PADDING_PX + metaLine + ROW_LINE_GAP_PX + mainLine + ROW_SAFETY_BUFFER_PX);
}

// Root font size as a live external store (same pattern as useSerial.js's
// transport/bleAvailable/usbAvailable and useGeolocation.js's location — a
// browser-derived value React doesn't own). A one-shot read here would go
// stale the moment the browser's font-size setting changes without an
// unrelated re-render of this memo'd, prop-less component to pick it up —
// `.row`'s `overflow: hidden` would then clip newly-larger text against a
// still-old rowHeight, the exact failure this value exists to prevent, just
// deferred instead of fixed.
//
// Detected via a ResizeObserver on a hidden, 1rem-tall probe element, NOT a
// `window.resize` listener (tried first, and wrong): the browser's own
// font-size *setting* changes rem-to-px conversion without changing any
// viewport dimension, so it fires no `resize` event at all — a
// resize-based version would never see the one change it exists to catch.
// Page zoom, conversely, *does* fire `resize`, but scales rem and px
// together, so the computed root font size stays 16px through a zoom
// change — every notification a resize-based version did get was a no-op.
// A `rem`-sized element's observed box, by contrast, changes precisely
// when the root font size does (and only then), which is the standard
// technique for this.
function getRootFontSizeSnapshot() {
  if (typeof window === 'undefined') return 16;
  const parsed = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 16;
}
// Server and client must agree on first paint (no window there); 16 is the
// browser default, and — as with computeRowHeight's own fallback before —
// inconsequential in practice, since `entries` always starts empty, so
// VirtualList itself never renders server-side regardless of this value.
function getRootFontSizeServerSnapshot() {
  return 16;
}

let probeEl = null;
let probeObserver = null;
const rootFontSizeSubscribers = new Set();

// Never rendered by React: a plain DOM node managed imperatively at module
// scope, shared across every subscriber (normally just this one component,
// but a second mount shouldn't create a second observer). `aria-hidden`
// plus `visibility: hidden` keeps it out of both the accessibility tree and
// the visual page — `visibility: hidden` (not `display: none`) so the
// browser still lays it out and gives ResizeObserver a real box to report
// on; positioned off-screen and zero-width so it can never affect layout,
// and it is a plain, non-interactive, unfocusable <div>.
function createRootFontSizeProbe() {
  const el = document.createElement('div');
  el.setAttribute('aria-hidden', 'true');
  el.style.position = 'absolute';
  el.style.top = '-9999px';
  el.style.left = '-9999px';
  el.style.width = '0';
  el.style.height = '1rem';
  el.style.margin = '0';
  el.style.padding = '0';
  el.style.border = '0';
  el.style.visibility = 'hidden';
  el.style.pointerEvents = 'none';
  return el;
}

function teardownRootFontSizeProbe() {
  probeObserver?.disconnect();
  probeObserver = null;
  probeEl?.remove();
  probeEl = null;
}

// Torn down once the last subscriber leaves rather than kept for the page's
// lifetime — this component is normally mounted exactly once for the whole
// session, so in practice this rarely if ever runs, but it means a future
// remount (tests, a second instance) can't leak a permanent body child plus
// observer.
function subscribeRootFontSize(callback) {
  if (typeof window === 'undefined' || typeof ResizeObserver === 'undefined') {
    // No ResizeObserver support (or SSR) — fall back to the pre-existing
    // behavior rather than throwing: getSnapshot still reads the live value
    // on every render, it just won't be *pushed* by a change with no other
    // cause to re-render.
    return () => {};
  }
  if (!probeObserver) {
    probeEl = createRootFontSizeProbe();
    document.body.appendChild(probeEl);
    probeObserver = new ResizeObserver(() => {
      rootFontSizeSubscribers.forEach(cb => cb());
    });
    probeObserver.observe(probeEl);
  }
  rootFontSizeSubscribers.add(callback);
  return () => {
    rootFontSizeSubscribers.delete(callback);
    if (rootFontSizeSubscribers.size === 0) teardownRootFontSizeProbe();
  };
}

// Free-text note editor for one entry, on the same native-<dialog> pattern as
// ClearLogModal below. Mounted fresh per open (`{noteEntry && …}` in the
// caller), so seeding the field from the entry via useState's initializer is
// sound — there is no stale-props window. A <textarea>: notes may span
// lines; CSV quotes line breaks losslessly (csvCell), and the ADIF export
// flattens them only for COMMENT, whose ADIF data type (String) forbids
// them (see logbookExport.js).
function NoteModal({ entry, onSave, onCancel, fallbackFocusRef }) {
  const t = useTranslations('LogbookPanel');
  const [value, setValue] = useState(entry.notes || '');
  const { dialogRef, onBackdropClick } = useModalDialog(true, onCancel, fallbackFocusRef);

  const handleSubmit = e => {
    e.preventDefault();
    onSave(entry.id, value.trim());
  };

  return (
    <dialog
      ref={dialogRef}
      className={S.overlay}
      onClick={onBackdropClick}
      aria-labelledby='logbook-note-title'
    >
      <div className={S.modal}>
        <h2 id='logbook-note-title'>{t('note.title')}</h2>
        <form onSubmit={handleSubmit}>
          <label className={S.noteLabel} htmlFor='logbook-note-input'>
            {t('note.label', {
              freq: formatFrequencyForMode(entry.freqHz, entry.mode),
              mode: entry.mode,
            })}
          </label>
          {/* The privacy sentence is a DESCRIPTION, not part of the label —
              a 25-word accessible name reads terribly; aria-describedby
              keeps the association without inflating the name (SC 1.3.1). */}
          <p id='logbook-note-help' className={S.noteHelp}>
            {t('note.help')}
          </p>
          {/* Explicit initial focus (house pattern, see WelcomeModal):
              browsers diverge on which element showModal() focuses, and
              focusing the <dialog> itself paints the global focus ring
              around the whole overlay. */}
          <textarea
            id='logbook-note-input'
            className={S.noteInput}
            value={value}
            rows={4}
            maxLength={500}
            aria-describedby='logbook-note-help'
            autoFocus
            onChange={e => setValue(e.target.value)}
          />
          <div className={S.modalActions}>
            <button type='button' onClick={onCancel} className={S.cancelBtn}>
              {t('note.cancel')}
            </button>
            <button type='submit' className={S.saveBtn}>
              {t('note.save')}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}

// Own confirmation step (not window.confirm), following DeleteSlotModal's
// native-<dialog> pattern: showModal() gives the focus trap, Escape-to-close
// and inert background for free; useModalDialog restores focus to the
// "Clear log" button on Cancel. On Confirm that same button has just been
// disabled (no entries left to clear), so useModalDialog falls back to
// fallbackFocusRef — the "My log" tab, which stays enabled regardless of
// entry count — instead of stranding focus on <body> (WCAG 2.4.3).
function ClearLogModal({ count, onConfirm, onCancel, fallbackFocusRef }) {
  const t = useTranslations('LogbookPanel');
  const isOpen = count != null;
  const { dialogRef, onBackdropClick } = useModalDialog(isOpen, onCancel, fallbackFocusRef);
  if (!isOpen) return null;

  return (
    <dialog
      ref={dialogRef}
      className={S.overlay}
      onClick={onBackdropClick}
      aria-labelledby='clear-log-title'
    >
      <div className={S.modal}>
        <h2 id='clear-log-title'>{t('clear.action')}</h2>
        <p>{t('clear.confirm', { count })}</p>
        <div className={S.modalActions}>
          <button type='button' onClick={onCancel} className={S.cancelBtn}>
            {t('clear.cancel')}
          </button>
          <button type='button' onClick={onConfirm} className={S.dangerBtn}>
            {t('clear.action')}
          </button>
        </div>
      </div>
    </dialog>
  );
}

function LogbookPanel({ host }) {
  const t = useTranslations('LogbookPanel');
  // `connected` (gates each row's tune button) comes from
  // the control context's `serial` domain, which changes only on
  // connect/disconnect — this memo'd component still never re-renders on
  // the ~2 Hz device-status stream (it never reads the status context at
  // all); its own re-renders are driven by logbook:changed events.
  const { serial, tuning } = useDeviceControlContext();
  const connected = serial.connected;
  const { tuneToFreqHz } = tuning;
  const { entries, remove, clear, setNotes, publish, downloadCsv, downloadAdif } = useLogbook();
  // Retune from a logbook row (LogRow/FeedTab's Play button). Those rows
  // have no direct access to useTuning, so they emit an event instead — see
  // logbook:logRequest for the same decoupling. LogRow/FeedTab are this
  // component's own descendants, so the listener bridging that gap lives
  // here, using this component's own context access.
  useEffect(() => {
    // An FT8, FT4 or WSPR entry (an SDR decoder spot)
    // is tuned in USB: no radio band lists them as a mode, so the tune
    // would be refused.
    const handleLogbookTune = ({ freqHz, mode }) => tuneToFreqHz(freqHz, /^(FT[48]|WSPR)$/.test(String(mode ?? '').toUpperCase()) ? 'USB' : mode || null);
    eventBus.on('logbook:tuneRequest', handleLogbookTune);
    return () => eventBus.off('logbook:tuneRequest', handleLogbookTune);
  }, [tuneToFreqHz]);
  // The stored location gates the per-row Publish button: with none set, the
  // sharing block says "an entry cannot be published without one", and a
  // button that then sent an entry's SNAPSHOTTED grid6 would contradict it —
  // clearing the location must also stop offering to publish it. Cheap
  // subscription (useSyncExternalStore over localStorage), same as
  // SharingSettings in this very tree, and it changes rarely.
  const { location, autoDetect } = useGeolocation();
  // The controller's SidePanel owns open/closed, the title and close.
  const isOpen = host.active;
  const [activeTab, setActiveTab] = useState('mine');
  const [confirmingClear, setConfirmingClear] = useState(false);
  // The ID (not the object) of the entry whose note is being edited: the
  // modal's entry is derived from `entries` below, so it always shows live
  // data and unmounts by itself if the entry vanishes while the dialog is
  // open (FIFO eviction, a clear from another path) — instead of silently
  // "saving" into nothing against a frozen snapshot.
  const [noteEntryId, setNoteEntryId] = useState(null);
  // Ids of entries whose publish is in flight, driven by the hook's
  // `logbook:publishing` events so BOTH paths disable the row's button —
  // the manual click and the detached auto-publish that runs while sharing
  // is on (the hook's publishInFlight Set is the correctness backstop; this
  // is its UI mirror). A Set, not a single slot, so overlapping publishes
  // on different rows each keep their own button disabled.
  const [publishingIds, setPublishingIds] = useState(() => new Set());
  // Announced through the role='status' region below — the badge swap alone
  // is invisible to a screen reader (SC 4.1.3), and by the time it renders
  // the button that was focused may have unmounted.
  const [publishStatus, setPublishStatus] = useState('');
  // The clock the rows judge publish-window eligibility against
  // (heardPublish.js's canPublishNow). Established in the open handler (an
  // event, so render stays pure) and refreshed on an interval only while the
  // panel is open — closed, the rows are off-screen and nothing reads it.
  // Null until the first open: rows render no Publish button they cannot
  // have checked against a real clock.
  const [nowMs, setNowMs] = useState(null);
  const wrapperRef = useRef(null);
  const mineTabRef = useRef(null);
  // Index (within `entries`, at click time) of the row whose focused button
  // is about to unmount — a delete removes its whole row, a successful
  // publish removes just the button — read by the effect below once
  // `entries` reflects the change, then cleared. Rows are keyed by entry id
  // (VirtualList's itemKey), so the unmounted node is the acted-on entry's
  // own; the browser still simply drops focus onto <body> when it
  // disappears, which is what this machinery exists to catch (WCAG 2.4.3).
  const pendingFocusIndexRef = useRef(null);

  // On the way OPEN (the frame's open(), inside the click that opened the
  // panel): the row clock, and the location prompt — nothing here works
  // without a locator (sharing, publishing, the feed's distances), and
  // autoDetect keeps it to one prompt per session and leaves a stored
  // location alone (see useGeolocation).
  const registerOnOpen = host.registerOnOpen;
  useEffect(() => registerOnOpen?.(() => {
    autoDetect();
    setNowMs(Date.now());
  }), [registerOnOpen, autoDetect]);

  const noteEntry = noteEntryId == null ? null : entries.find(e => e.id === noteEntryId) || null;

  // setState inside an external-subscription callback (the project's
  // set-state-in-effect rule): the events fire from useLogbook's publish
  // paths, including the detached auto-publish this component never calls.
  useEffect(() => {
    const onPublishing = ({ id, active }) => {
      setPublishingIds(prev => {
        const next = new Set(prev);
        if (active) next.add(id);
        else next.delete(id);
        return next;
      });
    };
    eventBus.on('logbook:publishing', onPublishing);
    return () => eventBus.off('logbook:publishing', onPublishing);
  }, []);

  const hasEntries = entries.length > 0;
  const rootFontSizePx = useSyncExternalStore(
    subscribeRootFontSize,
    getRootFontSizeSnapshot,
    getRootFontSizeServerSnapshot,
  );
  const rowHeight = computeRowHeight(rootFontSizePx);

  // While the drawer is open, tick the shared row clock so the feed tab's
  // relative timestamps stay honest and a Publish button disappears within a
  // minute of its entry aging out of the server's 30-day publish window,
  // instead of lingering until the next entries change.
  // The interval callback is an external event, so the setState inside it is
  // outside render (react-hooks/purity) and outside the effect body
  // (react-hooks/set-state-in-effect).
  useEffect(() => {
    if (!isOpen) return;
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [isOpen]);

  const handleClearConfirm = () => {
    clear();
    setConfirmingClear(false);
  };

  // Wraps `remove` so the row's *current* index is captured before the
  // array shrinks — the effect below can no longer recover it afterward,
  // since by then `entries` already reflects the removal.
  const handleRowDelete = id => {
    pendingFocusIndexRef.current = entries.findIndex(entry => entry.id === id);
    remove(id);
  };

  const handleSaveNote = (id, notes) => {
    setNotes(id, notes);
    setNoteEntryId(null);
  };

  const handleEditNote = entry => setNoteEntryId(entry.id);

  // A publish can UNMOUNT the button that had focus — on success (the row
  // flips to its 'published' badge) and on a 'rejected' outcome (the row's
  // canPublish gate excludes rejected entries) — which would strand focus on
  // <body> (SC 2.4.3). Reuses the delete flow's machinery: the index is
  // parked in pendingFocusIndexRef, and once `entries` reflects the change
  // the effect below moves focus to the same row's delete button — but only
  // when focus was actually lost (the effect checks document.activeElement
  // at run time, so a transient failure like 'network', whose button stays
  // mounted and focused, is left alone).
  const handlePublish = async id => {
    pendingFocusIndexRef.current = entries.findIndex(e => e.id === id);
    const result = await publish(id);
    if (result == null) {
      // No-op (already shared / already in flight): entries won't change, so
      // the effect would never clear the parked index — clear it here.
      pendingFocusIndexRef.current = null;
      return;
    }
    setPublishStatus(
      result.shared ? t('publishResult.success') : t(`row.skip.${result.skipReason}.title`)
    );
  };

  // Runs after every entries change; only does work when a delete is
  // pending (guarded by the ref, not by comparing lengths, since logging a
  // new entry — H key or the button — also changes `entries`).
  useEffect(() => {
    const idx = pendingFocusIndexRef.current;
    if (idx === null || idx === undefined) return;
    pendingFocusIndexRef.current = null;
    if (idx < 0) return; // id was already gone (defensive; shouldn't happen)

    // Rescue focus only when it was actually lost. A delete unmounts the
    // focused button, so focus has fallen to <body> and the checks below
    // run. A FAILED publish changes `entries` too (the skipReason patch),
    // but its button is still mounted and focused — yanking focus to the
    // delete button then would be its own SC 2.4.3 violation.
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      wrapperRef.current?.contains(active)
    ) {
      return;
    }

    if (entries.length === 0) {
      // List emptied — no row can take the vacated index. Reuse the same
      // always-enabled fallback the Clear-confirm flow uses: Export/Clear
      // just disabled themselves in this same render (hasEntries flipped),
      // so they cannot receive focus either, the same reason
      // useModalDialog's fallbackFocusRef exists.
      mineTabRef.current?.focus();
      return;
    }

    // The row that "took the vacated index": normally the next entry, which
    // slid up into the deleted row's slot; clamped to the new last index
    // when the deleted row was itself the last one.
    const targetIndex = Math.min(idx, entries.length - 1);
    const target = wrapperRef.current?.querySelector(`[data-row-index="${targetIndex}"]`);
    if (target) {
      target.focus();
    } else {
      // The target row scrolled outside VirtualList's rendered window (rare
      // — only near list edges) — fall back rather than stranding focus.
      mineTabRef.current?.focus();
    }
  }, [entries]);

  const scrollContent = (
    <>
      <div className={S.countRow}>
        <span className={S.count}>{t('count', { count: entries.length })}</span>
      </div>

      {/* The one live region for publish outcomes, rendered
          unconditionally with only its text conditional (the
          SharingSettings/RecentlyHeard pattern — a role='status' element
          inserted with its message already inside is not reliably
          announced). Visually hidden: the sighted reader gets the same
          information from the row's badge swap. */}
      <p className={S.srOnly} role='status'>
        {publishStatus}
      </p>

      <host.Actions
        onCsv={downloadCsv}
        onAdif={downloadAdif}
        onClear={() => setConfirmingClear(true)}
        hasEntries={hasEntries}
      />

      {/* Above the tab bar, not inside the "My log" tab: the preference
          governs what LOGGING does, so it is not a property of either
          list, and it has to stay reachable while the feed tab is open. */}
      <SharingSettings />

      {/* Toggle buttons, not an ARIA tablist — same choice as
          MemorySidebar's Slots/Spots tabs (aria-pressed exposes the
          active state without tablist/roving-focus wiring, SC 4.1.2). */}
      <div className={S.tabBar}>
        <button
          ref={mineTabRef}
          type='button'
          aria-pressed={activeTab === 'mine'}
          className={`${S.tabBtn} ${activeTab === 'mine' ? S.tabActive : ''}`}
          onClick={() => setActiveTab('mine')}
        >
          {t('tabs.mine')}
        </button>
        <button
          type='button'
          aria-pressed={activeTab === 'feed'}
          className={`${S.tabBtn} ${activeTab === 'feed' ? S.tabActive : ''}`}
          onClick={() => setActiveTab('feed')}
        >
          {t('tabs.feed')}
        </button>
      </div>

      <div className={S.panelContent}>
        {activeTab === 'mine' && (
          hasEntries ? (
            <VirtualList
              items={entries}
              itemKey={entry => entry.id}
              itemHeight={rowHeight}
              className={S.list}
              role='list'
              aria-label={t('tabs.mine')}
              renderItem={(entry, index) => (
                <LogRow
                  entry={entry}
                  index={index}
                  connected={connected}
                  publishing={publishingIds.has(entry.id)}
                  hasLocation={!!location}
                  nowMs={nowMs}
                  onDelete={handleRowDelete}
                  onEditNote={handleEditNote}
                  onPublish={handlePublish}
                />
              )}
            />
          ) : (
            <p className={S.empty}>{t('empty')}</p>
          )
        )}

        {/* The community feed, rendered in place with the same rows and
            radius filter as /recently-heard (FeedTab reuses HeardRow and
            the heardFeed helpers) — rows here retune the radio in THIS
            window instead of linking away. `active` gates the fetch to
            "drawer open on this tab"; GET /api/heard is edge-cached
            (public, max-age=60), so this stays cheap. The full page is
            linked from inside the tab (new tab — same-tab navigation
            would drop the serial connection). */}
        {activeTab === 'feed' && (
          <FeedTab active={isOpen} connected={connected} nowMs={nowMs} />
        )}
      </div>
    </>
  );

  const modals = (
    <>
      {/* Inside wrapperRef's subtree, which scopes the focus rescue. */}
      {confirmingClear && (
        <ClearLogModal
          count={entries.length}
          onConfirm={handleClearConfirm}
          onCancel={() => setConfirmingClear(false)}
          fallbackFocusRef={mineTabRef}
        />
      )}

      {/* Same containment reasoning as ClearLogModal above. The trigger (the
          row's note button) survives the close, so useModalDialog's normal
          focus return covers it; the tab is only the fallback. */}
      {noteEntry && (
        <NoteModal
          entry={noteEntry}
          onSave={handleSaveNote}
          onCancel={() => setNoteEntryId(null)}
          fallbackFocusRef={mineTabRef}
        />
      )}
    </>
  );

  // The list, sharing and exports; wrapperRef scopes the focus rescue above,
  // and the two dialogs stay inside it.
  return (
    <div className={S.hosted} ref={wrapperRef}>
      {scrollContent}
      {modals}
    </div>
  );
}

// Memoized: this component never reads the status
// context, so it only re-renders on its own state, logbook:changed events,
// and the control context's `serial`/`tuning` domains (which change only on
// connect/disconnect or an explicit tune) — never on a ~2 Hz status frame.
export default memo(LogbookPanel);
