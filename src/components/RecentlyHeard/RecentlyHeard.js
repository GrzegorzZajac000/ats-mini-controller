'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import useGeolocation from '@/hooks/useGeolocation';
import { gridFromLatLon } from '@/functions/gridSquare';
import { FEED_URL, RADIUS_OPTIONS, buildFeedItems, nearbyEntries } from '@/functions/heardFeed';
import FeedGearCard from './FeedGearCard';
import HeardRow from './HeardRow';
import S from './RecentlyHeard.module.scss';

// Matches every other outbound request in this repo (see heardPublish.js).
const FETCH_TIMEOUT_MS = 10_000;

// How often the "2 hours ago" labels are recomputed. One minute is the
// smallest unit any label uses, so a shorter interval could not change a
// single rendered string.
const RELATIVE_REFRESH_MS = 60_000;

// The community feed, client-side.
//
// WHY THIS FETCHES ONE URL WITH NO QUERY STRING: see FEED_URL in
// src/functions/heardFeed.js. Short version — the route's `?within=&grid=`
// branch returns nothing that is not derivable from the grid4 the public feed
// already carries, and calling it would put the visitor's own locator into
// Workers Logs next to their address. The radius control below filters the
// rows this component already has.
//
// `feedGear` is a productId -> { label, description, href, lang } map resolved
// on the server from src/content (see page.js). The `= {}` default exists only
// so a tree that mounts this component WITHOUT the prop renders a feed with no
// cards instead of throwing; `feedGearFor()` always returns an object literal,
// so the page — the sole call site — never engages it.
//
// What a shrunken catalogue actually does is different, and worth stating
// because it is easy to assume otherwise: dropping one curated id yields a
// PARTIAL map, and the remaining products still render. Only an empty map
// means no cards.
export default function RecentlyHeard({ feedGear = {} }) {
  const t = useTranslations('RecentlyHeardPage');
  const { location } = useGeolocation();

  const [entries, setEntries] = useState([]);
  const [status, setStatus] = useState('loading');
  const [reloadKey, setReloadKey] = useState(0);
  // X-Feed-Scanned / X-Feed-Limit, so a short filtered result can be told apart
  // from a truncated global window — the exact question those headers exist to
  // answer (route.js, feedWindowHeaders).
  // NOT named `window`: that would shadow the global inside this component.
  const [feedWindow, setFeedWindow] = useState({ scanned: 0, limit: 0 });

  // `null` until the FEED ARRIVES — not until the first effect run; the tick
  // effect below only refreshes it. That is load-bearing rather than defensive.
  // This page prerenders to a static asset, so this component's first render
  // happens on the BUILD machine, and a `Date.now()` there would be baked into
  // the HTML and disagree with every later visitor's clock. The prerendered
  // markup and the first client render therefore carry no relative label at
  // all. (No row is prerendered either, since rows only exist after the fetch
  // below — but that is a consequence of the data flow, and `null` makes it
  // structural: HeardRow renders the absolute UTC time and no relative label
  // whenever nowMs is null.)
  const [nowMs, setNowMs] = useState(null);

  // null = "all", the default. A proximity-first default would show an empty
  // page to almost everyone while the feed is still thin.
  const [radius, setRadius] = useState(null);

  // Four characters, computed at precision 4 rather than sliced from a
  // six-character locator: the fine value has no use on this page, so it is
  // never constructed here at all.
  const originGrid4 = location ? gridFromLatLon(location.latitude, location.longitude, 4) : '';

  // Only the tick. "Now" is first established when the feed arrives (below),
  // not here: setting state synchronously in an effect body causes a cascading
  // render (the lint rule the project enforces), and there is nothing to label
  // until there are rows anyway.
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), RELATIVE_REFRESH_MS);
    return () => clearInterval(id);
  }, []);

  // A locator can disappear from under a selected radius (the store is shared
  // localStorage and another tab can clear it). Leaving the radio checked but
  // disabled would strand the reader in a filter they cannot change — the same
  // trap SharingSettings' toggle avoids. DERIVED rather than reset in an
  // effect: an effect that corrects state after the fact renders the stranded
  // frame first, and this cannot get out of step because there is no second
  // copy of the answer.
  const activeRadius = originGrid4 ? radius : null;

  // `cancelled` rather than an AbortController on unmount, deliberately: the
  // request is ALREADY bounded by AbortSignal.timeout, and composing a second
  // signal onto it needs AbortSignal.any, which is newer than the timeout
  // helper itself — so the composition would be the thing that breaks on an
  // older browser, in a path whose whole job is to fail softly. The flag stops
  // the state update, which is the part that matters; the worst case left is
  // one in-flight GET outliving the page for at most FETCH_TIMEOUT_MS.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Built inside the try so a browser without AbortSignal.timeout lands
        // in the same catch rather than throwing past it (heardPublish.js
        // precedent): a request that cannot be bounded is one this page
        // declines to start.
        const res = await fetch(FEED_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
        if (!res.ok) throw new Error(`feed ${res.status}`);
        const rows = await res.json();
        if (cancelled) return;
        setEntries(Array.isArray(rows) ? rows : []);
        setNowMs(Date.now());
        setFeedWindow({
          scanned: Number(res.headers.get('X-Feed-Scanned')) || 0,
          limit: Number(res.headers.get('X-Feed-Limit')) || 0,
        });
        setStatus('ready');
      } catch {
        if (!cancelled) setStatus('error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const visible = useMemo(
    () => nearbyEntries(entries, originGrid4, activeRadius),
    [entries, originGrid4, activeRadius]
  );

  // Rows plus the affiliate cards interleaved between them. Built from
  // `visible` (what is actually on screen) rather than `entries`, so changing
  // the radius moves the cards with the rows they were chosen for.
  //
  // NOTE WHAT DOES *NOT* CHANGE: `status.count` above still reports
  // `visible.length`. It counts receptions, and a card is not one.
  const items = useMemo(() => buildFeedItems(visible, feedGear), [visible, feedGear]);

  // The global feed is capped at X-Feed-Limit rows ordered newest-first, so
  // when it is full the cut happened BEFORE any radius test — older nearby
  // receptions may exist and simply be outside the window.
  const windowFull = feedWindow.limit > 0 && feedWindow.scanned >= feedWindow.limit;

  return (
    <section className={S.feed}>
      <fieldset className={S.filter}>
        <legend className={S.filterLegend}>{t('filter.legend')}</legend>
        <div className={S.filterOptions}>
          {/* "All" is never disabled: it is the default and the way back out
              of any other choice. Only the distance options depend on having
              a locator, and they carry the native `disabled` attribute, which
              assistive technology announces on its own (WCAG 1.4.1 / 3.3.2) —
              the greyed-out styling is not the only signal. */}
          <label className={S.filterOption}>
            <input
              type='radio'
              name='heard-radius'
              value='all'
              checked={activeRadius === null}
              aria-describedby='heard-filter-note'
              onChange={() => setRadius(null)}
            />
            <span>{t('filter.all')}</span>
          </label>
          {RADIUS_OPTIONS.map(km => (
            <label key={km} className={S.filterOption}>
              <input
                type='radio'
                name='heard-radius'
                value={km}
                checked={activeRadius === km}
                disabled={!originGrid4}
                aria-describedby='heard-filter-note'
                onChange={() => setRadius(km)}
              />
              <span>{t('filter.within', { km })}</span>
            </label>
          ))}
        </div>
        {/* One element with a stable id, so every radio's aria-describedby
            resolves in both states. */}
        <p id='heard-filter-note' className={S.filterNote}>
          {originGrid4
            ? t('filter.originNote', { grid4: originGrid4 })
            : t.rich('filter.noLocation', {
                controller: chunks => <Link href='/'>{chunks}</Link>,
              })}
        </p>
      </fieldset>

      {/* Rendered unconditionally with only its text conditional: a
          role='status' element inserted with its message already inside is not
          reliably announced (same reasoning as SharingSettings' error region). */}
      {/* The ONE live region, rendered unconditionally with only its text
          conditional: a role='status' element inserted with its message
          already inside it is not reliably announced (the reasoning
          SharingSettings' error region already documents).
          The failure message goes HERE rather than into the block below,
          because a retry that fails again changes nothing a screen reader is
          watching unless the text sits inside a region it was already
          observing (WCAG 4.1.3). It carries .statusError in that state so it
          does not read as the small grey progress line it is the rest of the
          time — the retry control follows it directly. */}
      <p
        className={status === 'error' ? `${S.status} ${S.statusError}` : S.status}
        role='status'
      >
        {status === 'loading' && t('status.loading')}
        {status === 'ready' && t('status.count', { count: visible.length })}
        {status === 'error' && t('status.error')}
      </p>

      {status === 'error' && (
        <p>
          <button
            type='button'
            className={S.retry}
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
        <div className={S.notice}>
          <p>{t('empty.title')}</p>
          <p>
            {t.rich('empty.body', {
              guides: chunks => <Link href='/guides'>{chunks}</Link>,
              gear: chunks => <Link href='/gear'>{chunks}</Link>,
            })}
          </p>
        </div>
      )}

      {status === 'ready' && entries.length > 0 && visible.length === 0 && (
        <div className={S.notice}>
          <p>{t('empty.noneNearby', { km: activeRadius })}</p>
          {windowFull && <p>{t('empty.windowFull', { limit: feedWindow.limit })}</p>}
        </div>
      )}

      {/* Not gated on `status`: a reload that fails leaves the rows already on
          screen rather than blanking the page, and the region above says the
          refresh failed. On a FIRST load there is nothing here to keep. */}
      {visible.length > 0 && (
        <>
          <ol className={S.list}>
            {/* Feed rows carry no id (the route publishes seven fields and
                `id` is not one of them), and two listeners can legitimately
                post the same frequency from the same grid4 in the same
                millisecond, so the identity fields alone are not unique — the
                index is what makes the key unique. Note what that costs: a row
                that changes position when the radius changes gets a new key
                and remounts. HeardRow holds no state, so a remount is free;
                this is not a claim that rows are reused.
                The index is now the position in `items`, not in `visible`, so
                a card shifts every key after it — same cost, same reason.
                A card <li> is an ordinary member of this list: it is not a
                reception, and the word "Sponsored" inside it is what says so
                (see FeedGearCard). The alternative — splitting the <ol> around
                each card so the list holds receptions only — was rejected
                because it would announce the feed as up to twenty separate
                short lists instead of one, which is worse for the reader it
                would be meant to help. It is an <ol> rather than a <ul>
                because the order is meaningful (newest first), not because a
                visible number is rendered: .list sets list-style: none. */}
            {items.map((item, i) =>
              item.kind === 'card' ? (
                <li key={`gear-${item.productId}-${i}`}>
                  <FeedGearCard gear={item.gear} />
                </li>
              ) : (
                <li key={`${item.row.utc}-${item.row.freqHz}-${item.row.grid4}-${i}`}>
                  <HeardRow entry={item.row} nowMs={nowMs} />
                </li>
              )
            )}
          </ol>
          {activeRadius !== null && windowFull && (
            <p className={S.windowNote}>{t('empty.windowFull', { limit: feedWindow.limit })}</p>
          )}
        </>
      )}
    </section>
  );
}
