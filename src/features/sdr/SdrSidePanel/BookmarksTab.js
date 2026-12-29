'use client';

// App code (not a port).

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Import, Info, Plus, Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { SDR_STATUS } from '@/sdr/status';
import { VFO_MODE_LABELS } from '@/sdr/tuning';
import FilterChips from '@/ui/FilterChips/FilterChips';
import IconButton from '@/ui/IconButton/IconButton';
import Input from '@/ui/Input/Input';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { showOnce } from '../failureToast';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useTuneGuard } from '../tuneFailure';
import useSdrPresentation from '../useSdrPresentation';
import BookmarksList from './BookmarksList';
import { useSdrFormat } from '../useSdrFormat';
import S from './BookmarksTab.module.scss';

// applyScene's refusals, each with its own message; anything else says only
// that the scene was not applied (not a tuning failure it may not be).
const SCENE_FAILURES = new Set(['busy', 'notRunning', 'rateFailed', 'tuneFailed', 'unknown', 'sceneNeedsReceiver']);

function matchesQuery(bm, query) {
  const q = query.trim().toLowerCase();
  if (q === '') return true;
  const digits = q.replace(/[^0-9]/g, '');
  if (digits !== '' && String(bm.freqHz).includes(digits)) return true;
  return [bm.name, bm.group, bm.notes, ...bm.tags].some(field => field.toLowerCase().includes(q));
}

/**
 * A focused row that leaves the list (the editor's Delete removes the row
 * whose Edit opened it, and the dialog cannot hand focus back to a button
 * that is gone) would drop focus to <body>: it goes to the same bookmark's
 * row if it is still listed, else the row now at its place (the next one,
 * else the last), else the search field. Checked after every render,
 * against the element that last had focus in the list: still in the
 * document means the user moved on themselves, and nothing happens.
 */
function useRowFocusRescue(listRef, searchRef) {
  const lost = useRef(null);
  const onFocus = event => {
    const row = event.target.closest('[data-bookmark-id]');
    if (!row) return;
    const rows = [...(listRef.current?.querySelectorAll('[data-bookmark-id]') ?? [])];
    lost.current = { element: event.target, id: row.getAttribute('data-bookmark-id'), index: rows.indexOf(row) };
  };
  // Focus that left for nowhere (a press on empty page, focus to <body>)
  // while its button is still there: the user moved on, and a row that goes
  // later (a pan, an import) must not pull focus back into the list. Focus
  // that went somewhere (the editor dialog opened from the row) keeps the
  // rescue armed for when that dialog's Delete removes the row.
  const onBlur = event => {
    if (event.relatedTarget === null && event.target.isConnected) lost.current = null;
  };
  useLayoutEffect(() => {
    const last = lost.current;
    if (!last || last.element.isConnected) return;
    lost.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const rows = [...(listRef.current?.querySelectorAll('[data-bookmark-id]') ?? [])];
    const row = rows.find(r => r.getAttribute('data-bookmark-id') === last.id)
      ?? rows[Math.min(Math.max(0, last.index), rows.length - 1)];
    (row?.querySelector('button') ?? searchRef.current)?.focus();
  });
  return { onFocus, onBlur };
}

/**
 * The Bookmarks tab's body: the
 * toolbar (search, add, import), the All / In view / Scenes filter, the
 * grouped scrolling list and the storage footer. The editor and the import
 * dialog stay mounted in the panel, which hands them over as
 * `openEditor({ id } | { initial })` and `openImport()`.
 *
 * Scenes: All lists them in their own SCENES group after the
 * frequency groups, the Scenes chip lists them alone, In view never (a
 * scene is the whole receiver, not a frequency). Apply needs a streaming
 * receiver: otherwise it stays focusable, aria-disabled, with
 * the reason shown above the scene rows. A press calls applyScene, which
 * never rejects: success is announced once by a polite status here (the
 * change is visible, but spread over the whole page; on a phone a polite
 * toast, the sheet having closed), a refusal is a polite toast naming why
 * (failureToast.js), one per scene within 6 s.
 *
 * A row's Tune and a scene's Apply say `radio:tuneStarted` right after they
 * ask (the phone's Bookmarks sheet closes on it); a press that only
 * says why it cannot apply, or one ignored while the scene applies, does not.
 */
export default function BookmarksTab({ openEditor, openImport }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrWorkspace');
  const tt = useTranslations('SdrTune');
  const tb = useTranslations('SdrBookmarks');
  const { activeVfo, service, settings, status, error } = useSdr();
  const { toast: { showToast } } = useDeviceControlContext();
  // A bookmark tunes the active VFO: a refusal toasts (tuneFailure.js).
  const guard = useTuneGuard();
  const ids = useId();
  const listRef = useRef(null);
  const searchRef = useRef(null);
  const rescue = useRowFocusRescue(listRef, searchRef);
  // The scenes being applied: a second press on the same row waits for the
  // first (the ref answers at once, the state draws aria-busy).
  const applyingRef = useRef(new Set());
  const [applying, setApplying] = useState(() => new Set());
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  // The polite announcement of an applied scene. A repeated text alternates
  // a zero-width space, so applying the same scene twice is heard twice.
  const [announcement, setAnnouncement] = useState('');
  // On a phone the sheet has closed by the time the scene lands: a
  // status inside it would speak from a hidden dialog. The toast stack sits
  // above the sheets and outside the inert page, so the result goes there.
  const phone = useSdrPresentation() === 'phone';

  const bookmarks = settings.bookmarks;
  const tunedId = service.matchingBookmark(activeVfo.freqHz, activeVfo.stepHz)?.id ?? null;

  const loHz = settings.view.centerHz - settings.view.widthHz / 2;
  const hiHz = settings.view.centerHz + settings.view.widthHz / 2;
  const matching = bookmarks.filter(bm => matchesQuery(bm, query));
  const visible = matching.filter(bm => {
    if (bm.kind === 'scene' || filter === 'scenes') return false;
    if (filter === 'inview' && (bm.freqHz < loHz || bm.freqHz > hiHz)) return false;
    return true;
  });
  const grouped = {};
  for (const bm of visible) {
    (grouped[bm.group] ??= []).push(bm);
  }
  const scenes = filter === 'inview' ? [] : matching.filter(bm => bm.kind === 'scene');

  const running = status === SDR_STATUS.RUNNING;
  const lost = status === SDR_STATUS.ERROR && error?.code === 'lost';
  const sceneReason = running ? null : tb(lost ? 'scene.needsRunningLost' : 'scene.needsRunning');
  // The row handlers are stable (the rows are memoised): they read the
  // latest values through this ref, which is written after every render.
  const latest = useRef(null);
  const applyScene = useCallback(scene => latest.current.applyScene(scene), []);
  const tuneBookmark = useCallback(id => latest.current.tuneBookmark(id), []);
  const editBookmark = useCallback(id => latest.current.openEditor({ id }), []);
  const applySceneNow = scene => {
    if (sceneReason) {
      showOnce(showToast, 'sdr-scene-needs-running', sceneReason, 'info');
      return;
    }
    if (applyingRef.current.has(scene.id)) return;
    applyingRef.current.add(scene.id);
    setApplying(new Set(applyingRef.current));
    const settle = () => {
      applyingRef.current.delete(scene.id);
      setApplying(new Set(applyingRef.current));
    };
    // Keyed by scene and reason: the same refusal repeated within 6 s stays
    // quiet, a different one is still said.
    const refuse = reason => showOnce(
      showToast,
      `sdr-scene:${scene.id}:${reason}`,
      tb(`scene.failed.${SCENE_FAILURES.has(reason) ? reason : 'other'}`, { name: scene.name }),
    );
    service.applyScene(scene.id).then(result => {
      settle();
      if (result?.ok) {
        const text = tb('scene.applied', { name: scene.name, count: scene.scene?.vfos?.length ?? 0 });
        if (latest.current.phone) showToast(text, 'success', undefined, null, { live: 'polite' });
        else setAnnouncement(before => (before === text ? `${text}\u200b` : text));
        return;
      }
      refuse(result?.reason ?? 'other');
    }, () => {
      // applyScene never rejects; this keeps a fault from going unhandled.
      settle();
      refuse('other');
    });
    // A phone sheet closes on it, right after the ask (a refusal is
    // a toast, heard over the Radio view).
    eventBus.emit('radio:tuneStarted', {});
  };

  const tuneBookmarkNow = id => {
    const freqHz = bookmarks.find(bm => bm.id === id)?.freqHz ?? activeVfo.freqHz;
    guard(() => service.applyBookmark(id), activeVfo.id, freqHz);
    eventBus.emit('radio:tuneStarted', { freqHz });
  };
  useEffect(() => {
    latest.current = { applyScene: applySceneNow, tuneBookmark: tuneBookmarkNow, openEditor, phone };
  });

  // A new bookmark starts from the active VFO, as it is when Add is pressed
  // (the panel fills in the first group).
  const addNew = () => openEditor({
    initial: {
      freqHz: activeVfo.freqHz,
      mode: activeVfo.mode,
      name: `${fmt.freqMhz(activeVfo.freqHz)} ${VFO_MODE_LABELS[activeVfo.mode]}`,
    },
  });

  return (
    <>
      <div className={S.toolbar}>
        <Input
          ref={searchRef}
          icon={Search}
          type="search"
          aria-label={t('panel.search')}
          placeholder={t('panel.search')}
          value={query}
          onChange={event => setQuery(event.target.value)}
          className={S.search}
        />
        <IconButton
          icon={Plus}
          label={tt('bookmarkAdd.label')}
          onClick={addNew}
        />
        <IconButton
          icon={Import}
          label={t('panel.importExport')}
          onClick={openImport}
        />
      </div>
      <FilterChips
        label={t('panel.filter')}
        options={[
          { value: 'all', label: t('panel.filterAll') },
          { value: 'inview', label: t('panel.filterInView') },
          { value: 'scenes', label: t('panel.filterScenes') },
        ]}
        value={filter}
        onChange={setFilter}
        className={S.filter}
      />
      <div className={S.list} data-testid="sdr-bookmarks-list" ref={listRef} onFocus={rescue.onFocus} onBlur={rescue.onBlur}>
        <BookmarksList
          grouped={grouped}
          scenes={{ list: scenes, reason: sceneReason, reasonId: `${ids}-scene-reason`, onApply: applyScene, applying }}
          tunedId={tunedId}
          emptyKey={query.trim() !== '' ? 'filter' : filter === 'scenes' ? 'scenes' : filter === 'all' ? 'empty' : 'filter'}
          onTune={tuneBookmark}
          onEdit={editBookmark}
        />
      </div>
      <p className={S.footer}>
        <Info className={S.footerIcon} aria-hidden="true" />
        <span>{t('panel.footer')}</span>
      </p>
      <VisuallyHidden role="status" data-testid="sdr-scene-status">{announcement}</VisuallyHidden>
    </>
  );
}
