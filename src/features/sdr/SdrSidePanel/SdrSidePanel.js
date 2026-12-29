'use client';

import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PanelRightClose } from 'lucide-react';
import { useTranslations } from 'next-intl';
import MobileSheet from '@/features/controller/MobileSheet/MobileSheet';
import { BOOKMARK_DEFAULT_GROUP, VFO_MODE_LABELS } from '@/sdr/tuning';
import IconButton from '@/ui/IconButton/IconButton';
import Tabs, { TabPanel } from '@/ui/Tabs/Tabs';
import cx from '@/ui/cx';
import { useSdr } from '../SdrProvider/SdrProvider';
import { SIDE_PANEL_ID } from '../sidePanelStore';
import { SurfaceShownProvider } from '../surfaceShown';
import useNonModalOverlay from '../useNonModalOverlay';
import BookmarkDialog from './BookmarkDialog';
import BookmarksTab from './BookmarksTab';
import ImportDialog from './ImportDialog';
import { useScanHits } from '../useScan';
import ScannerTab from './ScannerTab/ScannerTab';
import StationsTab from './StationsTab/StationsTab';
import useStationsList from './StationsTab/useStationsList';
import { useSdrFormat } from '../useSdrFormat';
import S from './SdrSidePanel.module.scss';

export const SIDE_TABS = ['bookmarks', 'stations', 'scanner'];
// The tabs whose slices have not landed: visible, unavailable, with the
// shared pending reason (none since the Scanner landed; the mechanism stays
// for the next one, and `sdrOpenSidePanel` focuses a pending tab without
// selecting it).
export const PENDING_SIDE_TABS = new Set();

// A tab's count as shown: past 999 "999+" (a badge's glance; the list itself
// says how many). Three counts in German fill the 340 px rail's tab row.
export const tabCount = n => (n == null ? undefined : n > 999 ? '999+' : n);

/**
 * Three labels and their counts in the 340 px rail: in German with the
 * widest counts the row needs about 289 of its 294 px. The row measures
 * itself before paint whenever a count, the selected tab or the language
 * changes, or its box does, and again once the web fonts are in. When the
 * tabs would not fit, it carries `data-tight`: the counts of the tabs not
 * selected are then visually hidden, still read in each tab's name. A
 * container query cannot say this (the row's box is the same width whatever
 * its labels need). Returns the row's ref.
 */
function useTightTabs(tab, counts, t) {
  const rowRef = useRef(null);
  useLayoutEffect(() => {
    const row = rowRef.current;
    const list = row?.querySelector('[role="tablist"]');
    if (!row || !list) return undefined;
    const measure = () => {
      row.removeAttribute('data-tight');
      if (list.scrollWidth > list.clientWidth + 1) row.setAttribute('data-tight', '');
    };
    measure();
    // A web font that swaps in late changes the labels' widths, not the
    // row's box, so the ResizeObserver would stay silent.
    let live = true;
    document.fonts?.ready?.then(() => { if (live) measure(); });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(row);
    return () => {
      live = false;
      observer?.disconnect();
    };
  }, [tab, counts.bookmarks, counts.stations, counts.scanner, t]);
  return rowRef;
}

/**
 * The tablist with its counts and the collapse button. Its own component:
 * it alone reads the scan hits (the Scanner count), so a hit re-renders the
 * row, never the tab bodies (the bookmarks list is not virtualised, and in
 * log mode hits come often). The hits change on an event, never on a tick,
 * so the count may sit in the tab's name; none before the first hit.
 */
function TabRow({ tab, setTab, onCollapse, bookmarks, stations, hidden = false }) {
  const t = useTranslations('SdrWorkspace');
  const hits = useScanHits();
  const counts = {
    bookmarks: tabCount(bookmarks),
    stations: tabCount(stations),
    scanner: hits.length > 0 ? tabCount(hits.length) : undefined,
  };
  const tight = useTightTabs(tab, counts, t);
  return (
    <div className={S.tabs} ref={tight} hidden={hidden || undefined}>
      <Tabs
        label={t('panel.label')}
        idBase="sdr-side"
        value={tab}
        onChange={setTab}
        className={cx(S.tablist, S.shareWidth)}
        tabs={SIDE_TABS.map(value => ({
          value,
          label: t(`panel.${value}`),
          count: counts[value],
          // A pending tab needs a visible line with this id for its reason
          // (none exists since Spots went live in the Stations tab).
          ...(PENDING_SIDE_TABS.has(value) ? { disabled: true, describedBy: 'sdr-side-pending' } : {}),
        }))}
      />
      {/* None on a phone (the sheet closes itself). */}
      {onCollapse && (
        <IconButton
          icon={PanelRightClose}
          label={t('panel.toggle')}
          aria-expanded={true}
          aria-controls={SIDE_PANEL_ID}
          onClick={onCollapse}
          size="sm"
          className={S.collapse}
          data-sdr-panel-toggle=""
        />
      )}
    </div>
  );
}

/**
 * The tablet drawer hangs from the bottom of the status strip, wherever that
 * is (the strip is sticky and its height is its own): measured when the
 * drawer opens and whenever the window changes size or the page scrolls.
 */
function useDrawerTop(panelRef, active) {
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!active || !panel) return undefined;
    const measure = () => {
      const bar = document.querySelector('[data-testid="sdr-status-bar"]');
      const bottom = bar ? bar.getBoundingClientRect().bottom : 0;
      panel.style.setProperty('--sdr-drawer-top', `${Math.max(0, Math.round(bottom))}px`);
    };
    // The strip's own sticky place can change as the page scrolls: again
    // on every scroll, batched to a frame.
    let frame = 0;
    const later = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; measure(); });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', later, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', later);
    };
  }, [panelRef, active]);
}

/**
 * The right rail: the Bookmarks/Stations/Scanner
 * tablist with counts and the collapse button over the selected tab's body.
 * Bookmarks counts its bookmarks, Stations the rows it lists (worked out
 * here, so the count shows while another tab is open; nothing while there
 * is no schedule in this browser), Scanner its hits (none before the
 * first). The shared pending line for Stations' Spots lives in that tab.
 * The tab is the workspace's (`tab`, `onTabChange`), so collapsing and
 * reopening the panel keeps it; without them the panel keeps its own.
 * The bookmark editor and the import dialog live here, not in a tab, and
 * reach the tabs as `openEditor({ id } | { initial })` and `openImport()`.
 *
 * One element in every presentation (the Scanner tab's typed range
 * and the open dialogs must survive a rotation): `presentation` 'panel'
 * (desktop, the 340 px column) or 'drawer' (tablet, a 340 px non-modal
 * drawer from the end edge under the status strip). Closed or
 * collapsed it stays mounted and `hidden`. `dismiss`: the drawer's close
 * rules (useNonModalOverlay), null where it is no drawer. 'sheet' (phone):
 * one modal sheet for the views `bookmarks`, `stations` and
 * `scanner` (MobileSheet, open while the stick streams, `open`), titled by
 * its tab, which follows the view; no tab row (the BottomBar and the More
 * sheet switch), each body a region named by its tab. The sheet's element
 * wraps the aside in every presentation (`display: contents` above 640 px),
 * so a rotation remounts nothing.
 */
export default function SdrSidePanel({ tab: tabProp, onTabChange, onCollapse, presentation = 'panel', open = true, dismiss = null }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrWorkspace');
  const asideRef = useRef(null);
  const drawer = presentation === 'drawer';
  const sheet = presentation === 'sheet';
  const { onKeyDown, onBlur } = useNonModalOverlay({ ...dismiss, open: open && !!dismiss, panelRef: asideRef });
  useDrawerTop(asideRef, drawer && open);
  const { activeVfo, service, settings } = useSdr();
  const [ownTab, setOwnTab] = useState('bookmarks');
  const requested = tabProp ?? ownTab;
  const tab = PENDING_SIDE_TABS.has(requested) ? 'bookmarks' : requested;
  const setTab = onTabChange ?? setOwnTab;
  // The editor: { mode: 'new', initial } or { mode: 'edit', id }. Keyed by
  // identity so every opening starts from the bookmark's own values.
  const [editor, setEditor] = useState(null);
  const [ioOpen, setIoOpen] = useState(false);

  const bookmarks = settings.bookmarks;
  const groups = useMemo(() => {
    const names = [...new Set(bookmarks.map(bm => bm.group))].sort((a, b) => a.localeCompare(b));
    return [BOOKMARK_DEFAULT_GROUP, ...names.filter(g => g !== BOOKMARK_DEFAULT_GROUP)];
  }, [bookmarks]);

  const openEditor = request => setEditor(
    request?.id ? { mode: 'edit', id: request.id } : { mode: 'new', initial: request?.initial ?? {} },
  );
  const openImport = () => setIoOpen(true);
  const editing = editor?.mode === 'edit' ? bookmarks.find(bm => bm.id === editor.id) ?? null : null;
  // What a field the bookmark (or the request) leaves out starts from: the
  // active VFO and the first group, as before the tabs moved out.
  const initial = {
    freqHz: activeVfo.freqHz,
    mode: activeVfo.mode,
    name: `${fmt.freqMhz(activeVfo.freqHz)} ${VFO_MODE_LABELS[activeVfo.mode]}`,
    group: groups[0],
    ...(editor?.mode === 'new' ? editor.initial : null),
  };
  const closeEditor = () => setEditor(null);
  const stations = useStationsList();
  // The Stations tab's count is EiBi's (the stations on air now): while the
  // tab shows Spots instead, it has none. A spot count would change with
  // every refresh of the feed, in the tab's name; the feed's own line says
  // it. StationsTab reports its source (`onSourceChange`).
  const [stationsSource, setStationsSource] = useState('eibi');

  // In the sheet each body is a region named by its tab (the tab row is
  // hidden; TabPanel takes these after its own attributes): the same
  // elements as the tab panels, so nothing remounts across 640 px.
  const bodyProps = value => (sheet
    ? { role: 'region', 'aria-label': t(`panel.${value}`), 'aria-labelledby': undefined, tabIndex: undefined }
    : {});

  return (
    <MobileSheet views={SIDE_TABS} title={t(`panel.${tab}`)} connected={sheet && open} className={S.sheetFrame}>
      <SurfaceShownProvider value={open}>
        {/* Inside the phone's sheet the dialog is the container: no second
            landmark, no second name. */}
        <aside
          ref={asideRef}
          id={SIDE_PANEL_ID}
          role={sheet ? 'none' : undefined}
          aria-label={sheet ? undefined : t('panel.label')}
          className={cx(S.panel, drawer && S.drawer, sheet && S.inSheet)}
          data-testid="sdr-side-panel"
          data-presentation={presentation}
          data-sdr-surface=""
          data-motion={drawer ? '' : undefined}
          hidden={!open || undefined}
          onKeyDown={onKeyDown}
          onBlur={onBlur}
        >
          <TabRow tab={tab} setTab={setTab} onCollapse={onCollapse} bookmarks={bookmarks.length} stations={stationsSource === 'spots' ? null : stations.count} hidden={sheet} />
          <TabPanel idBase="sdr-side" value="bookmarks" active={tab === 'bookmarks'} className={S.body} {...bodyProps('bookmarks')}>
            <BookmarksTab openEditor={openEditor} openImport={openImport} />
          </TabPanel>
          <TabPanel idBase="sdr-side" value="stations" active={tab === 'stations'} className={S.body} {...bodyProps('stations')}>
            <StationsTab stations={stations} active={open && tab === 'stations'} onSourceChange={setStationsSource} />
          </TabPanel>
          <TabPanel idBase="sdr-side" value="scanner" active={tab === 'scanner'} className={S.body} {...bodyProps('scanner')}>
            <ScannerTab openEditor={openEditor} />
          </TabPanel>
          {editor && (
            <BookmarkDialog
              key={editor.mode === 'edit' ? editor.id : 'new'}
              open
              onClose={closeEditor}
              bookmark={editing}
              groups={groups}
              initial={initial}
              onSave={patch => {
                if (editor.mode === 'edit') service.updateBookmark(editor.id, patch);
                else service.addBookmark(patch);
                closeEditor();
              }}
              onDelete={() => {
                service.removeBookmark(editor.id);
                closeEditor();
              }}
            />
          )}
          {ioOpen && (
            <ImportDialog
              open
              onClose={() => setIoOpen(false)}
              service={service}
              count={bookmarks.length}
            />
          )}
        </aside>
      </SurfaceShownProvider>
    </MobileSheet>
  );
}
