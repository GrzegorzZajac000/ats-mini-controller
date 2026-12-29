'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import eventBus from '@/class/EventBus';
import useGeolocation from '@/hooks/useGeolocation';
import { gridFromLatLon } from '@/functions/gridSquare';
import { FEED_URL, RADIUS_OPTIONS, nearbyEntries } from '@/functions/heardFeed';
import HeardRow from '@/components/RecentlyHeard/HeardRow';
import S from './LogbookPanel.module.scss';

// Matches every other outbound request in this repo (see heardPublish.js).
const FETCH_TIMEOUT_MS = 10_000;

// The community feed inside the logbook drawer: the same rows and the same
// radius filter as /recently-heard (shared heardFeed.js helpers and the same
// HeardRow component), compacted for the 360px panel. Differences from the
// page, all deliberate:
//   - Rows TUNE THE RADIO IN THIS WINDOW (HeardRow's onTune shape) instead
//     of linking to the controller — the controller is this window, and
//     navigating would drop the live serial connection.
//   - No affiliate cards and no window-full accounting — this is the compact
//     companion view; the full page remains one click away below the filter.
//   - Fetching happens only while the drawer is open on this tab (`active`),
//     and re-runs on each re-activation: GET /api/heard is edge-cached
//     (public, max-age=60), so a re-activation is one cheap, usually-cached
//     request, not a new render of the feed page's careful budget.
// `nowMs` comes from LogbookPanel's shared clock (set on drawer open,
// 30 s tick while open), so relative labels here and the Publish-window
// logic in the sibling tab agree about "now".
export default function FeedTab({ active, connected, nowMs }) {
  const t = useTranslations('RecentlyHeardPage');
  const tPanel = useTranslations('LogbookPanel');
  const { location } = useGeolocation();

  const [entries, setEntries] = useState([]);
  const [status, setStatus] = useState('loading');
  const [reloadKey, setReloadKey] = useState(0);
  // null = "all", the default — same reasoning as the page: a
  // proximity-first default would show an empty tab to almost everyone.
  const [radius, setRadius] = useState(null);

  const originGrid4 = location ? gridFromLatLon(location.latitude, location.longitude, 4) : '';
  // Derived, not reset in an effect — the locator can disappear from under a
  // selected radius (shared localStorage; see RecentlyHeard.js).
  const activeRadius = originGrid4 ? radius : null;

  // `cancelled` flag rather than a second AbortSignal, and the timeout built
  // inside the try — both per the RecentlyHeard.js precedent and for the
  // same reasons documented there. A failed REFETCH keeps the rows already
  // on screen; only the status line changes.
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(FEED_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
        if (!res.ok) throw new Error(`feed ${res.status}`);
        const rows = await res.json();
        if (cancelled) return;
        setEntries(Array.isArray(rows) ? rows : []);
        setStatus('ready');
      } catch {
        if (!cancelled) setStatus('error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active, reloadKey]);

  const visible = useMemo(
    () => nearbyEntries(entries, originGrid4, activeRadius),
    [entries, originGrid4, activeRadius]
  );

  // Same event the logbook rows use — LogbookPanel.js routes it to tuneToFreqHz.
  const handleTune = entry =>
    eventBus.emit('logbook:tuneRequest', { freqHz: entry.freqHz, mode: entry.mode });

  return (
    <div className={S.feedTab}>
      <fieldset className={S.feedFilter}>
        <legend className={S.feedFilterLegend}>{t('filter.legend')}</legend>
        <div className={S.feedFilterOptions}>
          {/* Same structure as the page's filter, ids/names prefixed so they
              can never collide with the page's own radios or note element. */}
          <label className={S.feedFilterOption}>
            <input
              type='radio'
              name='logbook-feed-radius'
              value='all'
              checked={activeRadius === null}
              aria-describedby='logbook-feed-filter-note'
              onChange={() => setRadius(null)}
            />
            <span>{t('filter.all')}</span>
          </label>
          {RADIUS_OPTIONS.map(km => (
            <label key={km} className={S.feedFilterOption}>
              <input
                type='radio'
                name='logbook-feed-radius'
                value={km}
                checked={activeRadius === km}
                disabled={!originGrid4}
                aria-describedby='logbook-feed-filter-note'
                onChange={() => setRadius(km)}
              />
              <span>{t('filter.within', { km })}</span>
            </label>
          ))}
        </div>
        <p id='logbook-feed-filter-note' className={S.feedFilterNote}>
          {originGrid4
            ? t('filter.originNote', { grid4: originGrid4 })
            : // The page wraps this fragment in a link to the controller; here
              // the sharing settings it points at sit directly above in the
              // same drawer, so the fragment renders as plain text.
              t.rich('filter.noLocation', { controller: chunks => <span>{chunks}</span> })}
        </p>
      </fieldset>

      {/* New tab, like the drawer's other outbound links: same-tab
          navigation would drop the serial connection. */}
      <p className={S.feedPageLink}>
        <Link
          className={S.feedLink}
          href='/recently-heard'
          target='_blank'
          rel='noopener'
          aria-label={tPanel('feedLinkAria')}
        >
          {tPanel('feedLink')}
        </Link>
      </p>

      {/* One live region, always rendered with only its text conditional
          (the RecentlyHeard/SharingSettings pattern). */}
      <p
        className={status === 'error' ? `${S.feedStatus} ${S.feedStatusError}` : S.feedStatus}
        role='status'
      >
        {status === 'loading' && t('status.loading')}
        {status === 'ready' && t('status.count', { count: visible.length })}
        {status === 'error' && t('status.error')}
      </p>

      {status === 'error' && (
        <p className={S.feedStatus}>
          <button
            type='button'
            className={S.sharingLinkBtn}
            onClick={() => {
              setStatus('loading');
              setReloadKey(k => k + 1);
            }}
          >
            {t('status.retry')}
          </button>
        </p>
      )}

      {status === 'ready' && entries.length === 0 && (
        <p className={S.empty}>{t('empty.title')}</p>
      )}
      {status === 'ready' && entries.length > 0 && visible.length === 0 && (
        <p className={S.empty}>{t('empty.noneNearby', { km: activeRadius })}</p>
      )}

      {visible.length > 0 && (
        <ol className={S.feedList}>
          {/* Same key shape as the page: the identity fields alone are not
              unique, the index is what disambiguates (see RecentlyHeard.js). */}
          {visible.map((row, i) => (
            <li key={`${row.utc}-${row.freqHz}-${row.grid4}-${i}`}>
              <HeardRow entry={row} nowMs={nowMs} onTune={handleTune} connected={connected} compact />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
