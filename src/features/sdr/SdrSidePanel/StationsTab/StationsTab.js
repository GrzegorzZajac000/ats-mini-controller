'use client';

// App code (not a port).

import { Check, Download, Play, RefreshCw, Search } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { trackSdrFeature } from '@/analytics/sdrFeatures';
import eventBus from '@/class/EventBus';
import config from '@/const/config';
import { hhmm } from '@/functions/eibiSchedule';
import UtcTime from '@/features/controller/StatusBar/UtcTime';
import useSpotsFeed from '../../stations/useSdrSpotsFeed';
import useSdrPskFeed from '../../stations/useSdrPskFeed';
import Field from '@/ui/Field/Field';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import ExternalLink from '@/ui/ExternalLink/ExternalLink';
import IconButton from '@/ui/IconButton/IconButton';
import Input from '@/ui/Input/Input';
import Segmented from '@/ui/Segmented/Segmented';
import VirtualList from '@/ui/VirtualList/VirtualList';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import cx from '@/ui/cx';
import { nextIndex } from '@/ui/rovingFocus';
import { useSdr } from '../../SdrProvider/SdrProvider';
import { useSurfaceShown } from '../../surfaceShown';
import { useMinuteClock } from '../../stations/sdrEibi';
import { sdrModeForSpot } from '../../stations/spotMode';
import { useTuneGuard } from '../../tuneFailure';
import { useSdrCapabilities } from '../../useSdrCapabilities';
import { useSdrFormat } from '../../useSdrFormat';
import AviationBody from './AviationBody';
import { readSavedLocation } from './useAviation';
import S from './StationsTab.module.scss';

// VirtualList needs the exact row height (no DOM measuring): two text lines
// at the label sizes beside the Tune button (40 px, 48 px on a coarse
// pointer), 4 px above and below.
export const STATION_ROW_HEIGHT = 52;

// EiBi's receive mode (parseEibiLine: AM, USB, LSB) as a VFO mode.
const VFO_MODE_FOR = { AM: 'am', USB: 'usb', LSB: 'lsb' };

const DAY_MS = 24 * 60 * 60 * 1000;

const CHIPS = ['inview', 'band', 'all'];
const CHIP_LABEL = { inview: 'filter.inView', band: 'filter.band', all: 'filter.all' };

// The spot feeds Spots offers (PSK Reporter among them), with the
// credit each polled one's data asks for (PskBody carries its own).
const SPOT_FEEDS = ['pota', 'dxc', 'psk'];
const FEED_URL = { pota: '/api/pota', dxc: '/api/dxc' };
const ATTRIBUTION = {
  pota: { href: 'https://pota.app', label: 'Parks on the Air' },
  dxc: { href: 'https://www.hamqth.com', label: 'HamQTH.com' },
};

// EiBi or Spots, and the feed Spots shows, kept across a remount (the panel
// collapsed and reopened, the language switch). Session state: never stored.
const DEFAULT_CHOICE = Object.freeze({ source: 'eibi', feed: 'pota' });
const choice = { ...DEFAULT_CHOICE };
// PSK's typed locator, for the session only (never stored), kept the same way.
const pskMemory = { typed: '' };

/** Tests only: back to EiBi, POTA for Spots, and no typed PSK locator. */
export function resetStationsTab() {
  Object.assign(choice, DEFAULT_CHOICE);
  pskMemory.typed = '';
}

/**
 * A radiogroup whose options may be unavailable (aria-disabled): still
 * focusable, so arrows reach them and their reason is read, but never
 * checked. The Segmented and FilterChips primitives know only the native
 * `disabled`, which skips the option and drops a focused one to <body>.
 */
function useRadioKeys(options, value, onChange) {
  const refs = useRef([]);
  const onKeyDown = event => {
    const at = refs.current.indexOf(event.target);
    const to = nextIndex(event.key, at < 0 ? 0 : at, options.map(() => true));
    if (to === null) return;
    event.preventDefault();
    if (!options[to].unavailable) onChange(options[to].value);
    refs.current[to]?.focus();
  };
  const current = Math.max(0, options.findIndex(o => o.value === value));
  return { refs, onKeyDown, current };
}

/** In view / This band / All (the FilterChips look, with an unavailable chip). */
function FilterRow({ label, options, value, onChange }) {
  const { refs, onKeyDown, current } = useRadioKeys(options, value, onChange);
  return (
    <div role="radiogroup" aria-label={label} className={S.chips} onKeyDown={onKeyDown}>
      {options.map((option, i) => {
        const checked = option.value === value;
        return (
          <button
            key={option.value}
            ref={el => { refs.current[i] = el; }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-disabled={option.unavailable || undefined}
            aria-describedby={option.describedBy}
            tabIndex={i === current ? 0 : -1}
            className={cx(S.chip, checked && S.chipOn, option.unavailable && S.unavailable)}
            onClick={() => { if (!option.unavailable) onChange(option.value); }}
          >
            {checked && <Check className={S.chipIcon} aria-hidden="true" />}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

const stationKey = (record, i) => (record.id != null ? String(record.id) : `${record.freqKHz}|${record.station}|${record.startMin}|${i}`);

function StationRow({ row, rowKey, t, onTune }) {
  const { record, onAir, startsIn } = row;
  const fmt = useSdrFormat();
  // kHz as listed (EiBi and the spot feeds carry fractions: "14074,5" in
  // German).
  const khz = fmt.number(record.freqKHz, 0, 3);
  const both = record.startMin === -1 && record.endMin === -1;
  const meta = t('row.meta', {
    itu: record.itu || '—',
    // A minus code (a time signal, a carrier) is a mode, not a language.
    language: record.language || record.modeLabel || '—',
    from: both ? '00:00' : hhmm(record.startMin),
    to: both ? '24:00' : hhmm(record.endMin),
  });
  return (
    <div className={S.row} data-station-key={rowKey}>
      <span className={S.khz}>
        {khz}
        <VisuallyHidden> kHz</VisuallyHidden>
      </span>
      <span className={S.text}>
        <span className={S.name} title={record.station}>{record.station}</span>
        <span className={S.meta} title={meta}>{meta}</span>
      </span>
      {onAir
        ? <Badge tone="accent" className={S.badge}>{t('badge.onAir')}</Badge>
        : <Badge tone="neutral" className={S.badge}>{t('badge.soon', { min: startsIn })}</Badge>}
      <IconButton
        icon={Play}
        label={t('row.tune', { station: record.station, khz })}
        onClick={() => onTune(record)}
      />
    </div>
  );
}

// Midnight of the local calendar day `ms` falls on.
const localDay = ms => {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

/**
 * A focused row that leaves the list (its station went off the air on the
 * minute, the schedule changed, a tune moved the "In view" range) takes its
 * Tune button with it, and focus would fall to <body>: it goes to the same
 * station's row if it is still listed, else the row now nearest its place,
 * else the search field. Checked after every render, against the element
 * that last had focus in the list: still in the document means the user
 * moved on themselves, and nothing happens; so does focus that left for
 * nowhere while the button was still there.
 */
function useRowFocusRescue(containerRef, searchRef) {
  const lost = useRef(null);
  // EiBi rows only: the Spots feed rescues its own (SpotsBody).
  const onFocus = event => {
    lost.current = event.target.closest('[data-station-key]') ? event.target : null;
  };
  // Focus that left for nowhere (a press on empty page) while its button is
  // still there: the user moved on, and a row that goes later must not pull
  // focus back into the list (BookmarksTab's rule).
  const onBlur = event => {
    if (event.relatedTarget === null && event.target.isConnected) lost.current = null;
  };
  useLayoutEffect(() => {
    const element = lost.current;
    if (!element || element.isConnected) return;
    lost.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const container = containerRef.current;
    if (!container) return;
    const key = element.closest('[data-station-key]')?.getAttribute('data-station-key');
    const rows = [...container.querySelectorAll('[data-station-key]')];
    const same = rows.find(row => row.getAttribute('data-station-key') === key);
    const at = Number(element.closest('[aria-posinset]')?.getAttribute('aria-posinset')) || 1;
    const position = row => Number(row.closest('[aria-posinset]')?.getAttribute('aria-posinset')) || 1;
    const nearest = same ?? rows.reduce((best, row) => (
      !best || Math.abs(position(row) - at) < Math.abs(position(best) - at) ? row : best
    ), null);
    const target = nearest?.querySelector('button') ?? searchRef.current;
    target?.focus();
  });
  return { onFocus, onBlur };
}

// "2 days ago", "yesterday", "today", by calendar day (a schedule fetched on
// the 13th is "2 days ago" all through the 15th), so it changes at most once
// a day; not a live region either way.
function useUpdatedAgo(meta) {
  const locale = useLocale();
  const minute = useMinuteClock();
  if (!meta?.lastFetchedAt) return null;
  // round: a day with a DST change is 23 or 25 hours long.
  const days = Math.max(0, Math.round((localDay(minute * 60_000) - localDay(meta.lastFetchedAt)) / DAY_MS));
  return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-days, 'day');
}

/**
 * A focused control in the feed that a refresh takes away (POTA and the DX
 * cluster replace their whole list every minute; a spot that is still there
 * keeps its row, keyed by the spot) would drop focus to <body>: it goes to
 * the same spot's same button if it is still listed (the same name), else
 * the row now nearest its place, else the feed's source choice. Checked
 * after every render of the body, which is where the feeds' data lives; an
 * element still in the document means the user moved on themselves, and
 * nothing happens; so does focus that left for nowhere while the button was
 * still there.
 */
function useSpotFocusRescue(bodyRef, sourceRef) {
  const lost = useRef(null);
  const onFocus = event => {
    const item = event.target.closest('[role="listitem"]');
    lost.current = {
      element: event.target,
      label: event.target.getAttribute('aria-label'),
      at: Number(item?.getAttribute('aria-posinset')) || 0,
      index: item ? [...item.querySelectorAll('button')].indexOf(event.target) : -1,
    };
  };
  // As in useRowFocusRescue: focus that left for nowhere is the user's move.
  const onBlur = event => {
    if (event.relatedTarget === null && event.target.isConnected) lost.current = null;
  };
  useLayoutEffect(() => {
    const last = lost.current;
    if (!last || last.element.isConnected) return;
    lost.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const body = bodyRef.current;
    if (!body) return;
    let target = null;
    if (last.at > 0) {
      const buttons = [...body.querySelectorAll('[role="listitem"] button')];
      target = (last.label && buttons.find(b => b.getAttribute('aria-label') === last.label)) || null;
      if (!target) {
        const place = item => Number(item.getAttribute('aria-posinset')) || 1;
        const nearest = [...body.querySelectorAll('[role="listitem"]')].reduce((best, item) => (
          !best || Math.abs(place(item) - last.at) < Math.abs(place(best) - last.at) ? item : best
        ), null);
        const own = nearest ? [...nearest.querySelectorAll('button')] : [];
        target = own[Math.min(Math.max(0, last.index), own.length - 1)] ?? null;
      }
    }
    (target ?? sourceRef.current?.querySelector('[aria-checked="true"]'))?.focus();
  });
  return { onFocus, onBlur };
}

// "just now" / "5 min ago" / "3 h ago" / "2 d ago" for a spot time (ms),
// and POTA's spotTime (UTC ISO 8601 without the Z). The same rules and
// words as the ATS list (useSpotSources' spotAge and potaTime), written
// here: that module also holds the favourites, the location and the PSK
// stream, and sharing it with the controller page split that page's chunk
// (+1.1 KB gzip on /en's first load).
function spotAge(t, timeMs) {
  if (!Number.isFinite(timeMs)) return '';
  const min = Math.max(0, Math.round((Date.now() - timeMs) / 60000));
  if (min < 1) return t('spots.ageNow');
  if (min < 60) return t('spots.ageMinutes', { count: min });
  const h = Math.floor(min / 60);
  if (h < 24) return t('spots.ageHours', { count: h });
  return t('spots.ageDays', { count: Math.floor(h / 24) });
}
const potaTime = iso => Date.parse(iso && !iso.endsWith('Z') ? `${iso}Z` : iso);
const join = parts => parts.filter(Boolean).join(' · ');

/**
 * A POTA activation or a DX cluster spot as a row: its key (POTA's spot id,
 * else what makes the spot itself: frequency, call, spotter, time; never its
 * place, so a new spot on top leaves the other rows, and a focused button,
 * where they are), the callsign Tune names, kHz, the name over the where ·
 * how long ago line, the reported mode (the badge, and what the VFO mode
 * comes from: spotMode.js).
 */
function spotRow(source, s, ts) {
  if (source === 'pota') {
    return {
      key: s.spotId != null ? `pota:${s.spotId}` : `${s.freqHz}|${s.activator}|${s.spotTime}`,
      call: s.activator,
      freqKHz: s.freqKHz,
      freqHz: s.freqHz,
      mode: s.mode,
      name: `${s.activator} · ${s.reference}`,
      meta: join([s.park, s.locationDesc, spotAge(ts, potaTime(s.spotTime))]),
    };
  }
  return {
    key: `${s.freqHz}|${s.dx}|${s.spotter}|${s.time}`,
    call: s.dx,
    freqKHz: s.freqKHz,
    freqHz: s.freqHz,
    mode: s.mode,
    name: s.dx,
    meta: join([s.country, s.band, ts('spots.deSpotter', { spotter: s.spotter }), spotAge(ts, Date.parse(s.time))]),
  };
}

/** The feed's spots as rows, each key once (a repeated spot gets "#2"…, the first keeps its own). */
function spotRows(source, spots, ts) {
  const seen = new Map();
  return (spots ?? []).map(s => {
    const row = spotRow(source, s, ts);
    const n = seen.get(row.key) ?? 0;
    seen.set(row.key, n + 1);
    return n ? { ...row, key: `${row.key}#${n + 1}` } : row;
  });
}

const utcTime = ms => new Date(ms).toISOString().slice(11, 16);
// A repeated text alternates a zero-width space, so it is said again.
const fresh = (before, text) => (before === text ? `${text}\u200b` : text);

/**
 * What the feed's polite line says, worked out from the answer before
 * (React's "information from previous renders": compared while rendering,
 * no effect). A count that changes with every minute's refresh is not news
 * (4.1.3, the visible count shows it); these are: the first spots after the
 * body mounts or the feed changes, the answer to a Refresh press (the same
 * count too), a failure, and the recovery from one. `at`: the minute each
 * feed's spots last arrived (the minute clock: the line says HH:MM), for
 * "These spots are from 12:31 UTC".
 */
function nextNews(news, next, say) {
  if (news.feed !== next.feed) {
    return { ...news, feed: next.feed, data: next.data, error: next.error, loading: next.loading, waiting: 'first' };
  }
  const out = { ...news, data: next.data, error: next.error, loading: next.loading };
  if (next.data && next.data !== news.data) {
    out.at = { ...news.at, [next.feed]: next.now };
    if (news.waiting || news.error) {
      out.text = fresh(news.text, say.count(next.count));
      out.waiting = null;
    }
  } else if (next.error && (!news.error || (news.waiting === 'press' && news.loading && !next.loading))) {
    const at = out.at[next.feed];
    out.text = fresh(news.text, next.data && at ? say.stale(utcTime(at)) : say.failed());
    out.waiting = null;
  }
  return out;
}

/** One spot: the EiBi row's look (kHz, name over meta, a badge, Tune). */
function SpotRow({ row, t, onTune }) {
  const fmt = useSdrFormat();
  const khz = fmt.number(row.freqKHz, 0, 3);
  return (
    <div className={S.row}>
      <span className={S.khz}>
        {khz}
        <VisuallyHidden> kHz</VisuallyHidden>
      </span>
      <span className={S.text}>
        <span className={S.name} title={row.name}>{row.name}</span>
        <span className={S.meta} title={row.meta}>{row.meta}</span>
      </span>
      {row.mode && <Badge tone="neutral" className={S.badge}>{row.mode}</Badge>}
      <IconButton
        icon={Play}
        label={t('spots.tune', { call: row.call, khz })}
        onClick={() => onTune(row.freqHz, sdrModeForSpot({ mode: row.mode, freqHz: row.freqHz }))}
      />
    </div>
  );
}

/**
 * Spots: POTA activations or the DX cluster (HamQTH) (PollBody),
 * or PSK Reporter (PskBody). The polled two go through a copy of the
 * ATS feed hook (useSpotsFeed) with the ATS requests and refresh (/api/pota,
 * /api/dxc, every 60 s), which the privacy policy already names. Rendered
 * only while Spots is chosen AND the tab is in view (the panel open on
 * Stations, its surface shown), so nothing asks before that, and a feed
 * behind another tab, a collapsed panel or a closed sheet stops: the hook
 * lives and dies with this body. Only the chosen feed asks.
 *
 * The rows are this tab's own (the EiBi row look), not the ATS SpotFeed:
 * importing that, its favourites and its location from here moved them out
 * of the controller page's chunk into one shared with the workspace, +1.9 KB
 * gzip on /en's first load, past the +1 000 B budget. PSK Reporter
 * waited for the same reason until its MQTT session moved into a lazy
 * module of its own; the ATS-only parts stay ATS-only
 * (favourites, "Save to slot", "Open in scanner"). Tune calls `onTune(freqHz,
 * mode)` with the VFO mode for the spot's mode (CW is CW here, not the ATS
 * radio's USB) and names the callsign and kHz only.
 *
 * The count shows as plain text. One polite line (nextNews) says what is
 * news: the first spots, a Refresh press's answer, a failure ("Failed to
 * load spots.", or, with spots listed, "Could not refresh. These spots are
 * from 12:31 UTC.", also shown under the count) and the recovery. The list
 * itself is not live; its ages move on with the minute.
 */
function SpotsBody({ onTune }) {
  const t = useTranslations('SdrStations');
  const tc = useTranslations('Controller.stations');
  const [feedName, setFeedName] = useState(choice.feed);
  const sourceRef = useRef(null);
  const choose = value => {
    choice.feed = value;
    setFeedName(value);
  };
  return (
    <div className={S.spots} data-testid="sdr-spots">
      <div ref={sourceRef} className={S.spotSource}>
        <Segmented
          label={t('spots.source')}
          value={feedName}
          onChange={choose}
          options={SPOT_FEEDS.map(value => ({ value, label: tc(`source.${value}`) }))}
        />
      </div>
      {/* Each body holds its feed: only the chosen one asks or streams, and
          it stops the moment another is chosen (it unmounts). */}
      {feedName === 'psk'
        ? <PskBody onTune={onTune} sourceRef={sourceRef} />
        : <PollBody feedName={feedName} onTune={onTune} sourceRef={sourceRef} />}
    </div>
  );
}

/** POTA or the DX cluster: polled every minute while shown. */
function PollBody({ feedName, onTune, sourceRef }) {
  const t = useTranslations('SdrStations');
  const ts = useTranslations('MemorySidebar');
  const pota = useSpotsFeed(FEED_URL.pota, config.spots.potaRefreshMs, feedName === 'pota');
  const dxc = useSpotsFeed(FEED_URL.dxc, config.spots.dxcRefreshMs, feedName === 'dxc');
  const feed = feedName === 'pota' ? pota : dxc;
  // The ages ("5 min ago") move on with the minute, a refresh or not.
  const minute = useMinuteClock();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `minute` re-reads the clock inside spotAge
  const rows = useMemo(() => spotRows(feedName, feed.data, ts), [feed.data, feedName, ts, minute]);
  const bodyRef = useRef(null);
  const rescue = useSpotFocusRescue(bodyRef, sourceRef);

  const [news, setNews] = useState(() => ({
    feed: feedName, data: feed.data, error: feed.error, loading: feed.loading, waiting: 'first', text: '', at: {},
  }));
  if (news.feed !== feedName || news.data !== feed.data || news.error !== feed.error || news.loading !== feed.loading) {
    setNews(nextNews(news, { feed: feedName, data: feed.data, error: feed.error, loading: feed.loading, count: rows.length, now: minute * 60_000 }, {
      count: count => ts('spots.count', { count }),
      failed: () => ts('spots.loadFailed'),
      stale: time => t('spots.refreshFailed', { time }),
    }));
  }

  const refresh = () => {
    setNews(current => ({ ...current, waiting: 'press' }));
    feed.refresh();
  };
  const failed = feed.error && !feed.data;
  const staleAt = feed.error && feed.data ? news.at[feedName] : null;
  const attribution = ATTRIBUTION[feedName];

  return (
    <div className={S.feedBody} ref={bodyRef} onFocus={rescue.onFocus} onBlur={rescue.onBlur}>
      <div className={S.countRow}>
        {/* The count as it is now (plain: it changes with every refresh)
            and its failure; the news is the polite line below. */}
        <p className={S.count}>
          {failed ? ts('spots.loadFailed') : feed.data ? ts('spots.count', { count: rows.length }) : ''}
        </p>
        <Button size="sm" variant="ghost" icon={RefreshCw} loading={feed.loading} title={ts('spots.refreshTitle')} onClick={refresh}>
          {ts('eibi.refresh')}
        </Button>
      </div>
      {staleAt && <p className={S.note}>{t('spots.refreshFailed', { time: utcTime(staleAt) })}</p>}
      <VisuallyHidden role="status">{news.text}</VisuallyHidden>
      {!feed.data && !failed && <p className={S.none}>{ts('spots.loading')}</p>}
      {feed.data && (rows.length > 0 ? (
        <VirtualList
          className={S.list}
          role="list"
          aria-label={ts('spots.listAriaLabel')}
          items={rows}
          itemKey={row => row.key}
          itemHeight={STATION_ROW_HEIGHT}
          renderItem={row => <SpotRow row={row} t={t} onTune={onTune} />}
        />
      ) : <p className={S.none}>{ts('spots.empty')}</p>)}
      <p className={S.credit}>
        {ts('spots.dataLabel')} <ExternalLink href={attribution.href}>{attribution.label}</ExternalLink>
      </p>
    </div>
  );
}

// A Maidenhead locator: field (A–R) twice, square (0–9) twice, optionally the
// subsquare (A–X) twice. PSK Reporter's topic takes the first four.
const LOCATOR = /^[A-R]{2}[0-9]{2}([A-X]{2})?$/i;
const gridOf = text => {
  const value = String(text ?? '').replace(/\s+/g, '');
  return LOCATOR.test(value) ? value.slice(0, 4).toUpperCase() : null;
};

/**
 * A PSK Reporter spot as a row: keyed by the feed's sequence number (the
 * hook already dedupes on it; "#2" for a repeat without one), the sender
 * Tune names, who heard it, the band, the report and how long ago.
 */
function pskRows(spots, ts, t) {
  const seen = new Map();
  return spots.map(s => {
    const base = s.sq != null ? `psk:${s.sq}` : `${s.f}|${s.sc}|${s.rc}|${s.t}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return {
      key: n ? `${base}#${n + 1}` : base,
      call: s.sc,
      freqKHz: s.f / 1000,
      freqHz: s.f,
      mode: s.md,
      name: s.rc ? `${s.sc} → ${s.rc}` : s.sc,
      meta: join([s.b, typeof s.rp === 'number' ? t('spots.psk.report', { db: s.rp }) : '', spotAge(ts, s.t * 1000)]),
    };
  });
}

/**
 * What PSK's polite line says (as nextNews, compared while rendering): the
 * first spots after the body mounts or the grid changes, a failure, the
 * recovery after one, and a dropped connection that is being restored. A
 * stream of spots is not news (the visible count shows it), and neither is
 * a plain connect.
 */
function nextPskNews(news, next, say) {
  if (news.grid !== next.grid) {
    return { ...news, grid: next.grid, status: next.status, waiting: 'first', trouble: false };
  }
  const out = { ...news, status: next.status };
  if (next.status !== news.status) {
    if (next.status === 'error') {
      out.text = fresh(news.text, say.failed());
      out.trouble = true;
    } else if (next.status === 'connecting' && news.status === 'live') {
      out.text = fresh(news.text, say.reconnecting());
      out.trouble = true;
    } else if (next.status === 'live' && news.trouble) {
      out.text = fresh(news.text, say.back());
      out.trouble = false;
    }
  }
  if (news.waiting && next.count > 0) {
    out.text = fresh(out.text, say.count(next.count));
    out.waiting = null;
  }
  return out;
}

/**
 * PSK Reporter: what monitors in a 4-character grid hear right now,
 * a live MQTT stream (useSdrPskFeed). The grid is the saved site location's
 * (`ats-mini-location`, read, never written; the privacy policy names this
 * source) or one the user types here (session only); without either, the
 * body asks for a locator and connects nothing. Mounted only while PSK is
 * chosen in a shown Stations tab, so the stream lives and dies with it.
 *
 * Focus: a submitted locator hides its field and focus goes to "Change
 * locator", which brings the field back (aria-expanded); a focused spot
 * whose row a flush takes away goes to the nearest row, else the source.
 */
function PskBody({ onTune, sourceRef }) {
  const t = useTranslations('SdrStations');
  const ts = useTranslations('MemorySidebar');
  const ids = useId();
  const [saved] = useState(() => readSavedLocation()?.grid?.slice(0, 4).toUpperCase() ?? null);
  const [typed, setTyped] = useState(pskMemory.typed);
  const grid = typed || saved;
  const [editing, setEditing] = useState(!grid);
  const [text, setText] = useState(typed || '');
  const [invalid, setInvalid] = useState(false);
  const [retry, setRetry] = useState(0);
  const changeRef = useRef(null);
  const fieldRef = useRef(null);
  const focusNext = useRef(null);
  // Spots up to the receiver's own top, not the ATS radio's 30 MHz.
  const { maxTuneHz } = useSdrCapabilities();
  const { spots, status } = useSdrPskFeed(grid, Boolean(grid), retry, maxTuneHz);
  const minute = useMinuteClock();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `minute` re-reads the clock inside spotAge
  const rows = useMemo(() => pskRows(spots, ts, t), [spots, ts, t, minute]);
  const bodyRef = useRef(null);
  const rescue = useSpotFocusRescue(bodyRef, sourceRef);

  const [news, setNews] = useState(() => ({ grid, status, waiting: 'first', trouble: false, text: '' }));
  if (news.grid !== grid || news.status !== status || (news.waiting && rows.length > 0)) {
    setNews(nextPskNews(news, { grid, status, count: rows.length }, {
      count: count => ts('spots.count', { count }),
      failed: () => t('spots.psk.failed'),
      reconnecting: () => t('spots.psk.reconnecting'),
      back: () => t('spots.psk.back'),
    }));
  }

  useLayoutEffect(() => {
    const target = focusNext.current;
    focusNext.current = null;
    if (target === 'change') changeRef.current?.focus();
    else if (target === 'field') fieldRef.current?.focus();
  });

  const submit = event => {
    event.preventDefault();
    const next = gridOf(text);
    if (!next) {
      setInvalid(true);
      return;
    }
    pskMemory.typed = next;
    setTyped(next);
    setText(next);
    setInvalid(false);
    setEditing(false);
    focusNext.current = 'change';
  };
  const toggleEditing = () => {
    setEditing(on => !on);
    setInvalid(false);
    if (!editing) focusNext.current = 'field';
  };
  const formId = `${ids}-locator`;

  return (
    <div className={S.feedBody} ref={bodyRef} onFocus={rescue.onFocus} onBlur={rescue.onBlur} data-testid="sdr-spots-psk">
      {!grid && <p className={S.note}>{t('spots.psk.prompt')}</p>}
      {grid && (
        <div className={S.countRow}>
          {/* Plain text: the state and the count change with the stream. */}
          <p className={S.count}>
            <Badge tone={status === 'live' ? 'accent' : status === 'error' ? 'danger' : 'neutral'}>{t(`spots.psk.status.${status}`)}</Badge>
            {' '}{t('spots.psk.grid', { grid })}
            {status === 'live' && rows.length > 0 && <> · {ts('spots.count', { count: rows.length })}</>}
          </p>
          {status === 'error' && (
            <Button
              size="sm"
              variant="ghost"
              icon={RefreshCw}
              className={S.pskAction}
              onClick={() => {
                // The button goes with the error: focus to the line's other button.
                focusNext.current = 'change';
                setRetry(n => n + 1);
              }}
            >
              {t('spots.psk.retry')}
            </Button>
          )}
          <Button
            ref={changeRef}
            size="sm"
            variant="ghost"
            className={S.pskAction}
            aria-expanded={editing}
            aria-controls={formId}
            onClick={toggleEditing}
          >
            {t('spots.psk.change')}
          </Button>
        </div>
      )}
      {editing && (
        <form id={formId} className={S.locatorForm} onSubmit={submit} noValidate>
          <Field
            label={t('spots.psk.locator')}
            hint={t('spots.psk.locatorHint')}
            error={invalid ? t('spots.psk.invalid') : null}
            className={S.locatorField}
          >
            {props => (
              <Input
                {...props}
                ref={fieldRef}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={8}
                value={text}
                onChange={event => { setText(event.target.value); setInvalid(false); }}
              />
            )}
          </Field>
          <Button type="submit" size="sm">{t('spots.psk.use')}</Button>
        </form>
      )}
      <VisuallyHidden role="status">{news.text}</VisuallyHidden>
      {grid && (rows.length > 0 ? (
        <VirtualList
          className={S.list}
          role="list"
          aria-label={ts('spots.listAriaLabel')}
          items={rows}
          itemKey={row => row.key}
          itemHeight={STATION_ROW_HEIGHT}
          renderItem={row => <SpotRow row={row} t={t} onTune={onTune} />}
        />
      ) : status === 'live' && <p className={S.none}>{t('spots.psk.listening', { grid })}</p>)}
      <p className={S.credit}>
        {ts('spots.dataLabel')} <ExternalLink href="https://pskreporter.info">PSK Reporter</ExternalLink>
        {' · '}
        <ExternalLink href="https://www.mqtt.pskreporter.info">MQTT (M0LTE)</ExternalLink>
      </p>
    </div>
  );
}

/**
 * The side panel's Stations tab: "On air
 * now" with the UTC time, the EiBi / Spots / Aviation source (AviationBody),
 * then EiBi's search, In
 * view / This band / All, and one row per station on the air now or
 * starting within the hour: kHz, station, the country · language · schedule
 * line, "On air" or "in N min" in words, and Tune (the active VFO, with
 * EiBi's mode); or the spot feeds (SpotsBody).
 *
 * The schedule comes from this browser's cache only. With none, the tab
 * offers the download and says what it costs; the download, a failure and a
 * retry are one polite status line (a download may take a while, the list
 * does not depend on the user's action at once). Values that tick (the
 * clock, "in N min") are never live.
 *
 * Every Tune, EiBi's or a spot's, says `radio:tuneStarted` right after it
 * asks (a phone sheet closes on it, as ATS's do).
 *
 * `stations` is useStationsList(), called by the panel for the tab's count.
 * `active`: the tab is selected in an open panel; the surface (the panel,
 * the drawer, the phone sheet) says whether it is shown (useSurfaceShown).
 * `onSourceChange('eibi' | 'spots')`: the source shown, for that count
 * ('spots' for Aviation too: neither has a count).
 */
export default function StationsTab({ stations, active = true, onSourceChange }) {
  const t = useTranslations('SdrStations');
  const { activeVfo, service } = useSdr();
  const guard = useTuneGuard();
  const ids = useId();
  const updateRef = useRef(null);
  const containerRef = useRef(null);
  const searchRef = useRef(null);
  const rowRescue = useRowFocusRescue(containerRef, searchRef);
  const [source, setSourceState] = useState(choice.source);
  const shown = useSurfaceShown();
  const { eibi, rows, search, setSearch, chip, setChip, band, bandBlocked } = stations;
  const { status, meta, refreshing, error, loaded, download } = eibi;
  const ago = useUpdatedAgo(meta);
  const showEibi = source === 'eibi';
  const setSource = value => {
    choice.source = value;
    setSourceState(value);
  };
  // The Stations and Spots lists in use: shown, not merely mounted. A fixed
  // word each (analytics/sdrFeatures.js), once per page load.
  useEffect(() => {
    if (!active || !shown) return;
    if (source === 'eibi') trackSdrFeature('stations');
    else if (source === 'spots') trackSdrFeature('spots');
  }, [active, shown, source]);
  // The panel's tab row counts EiBi's stations, none while Spots shows
  // (SdrSidePanel): told on every change and on mount too, before paint,
  // since the choice outlives a remount (the language switch) and the panel
  // starts from EiBi.
  // The panel tells only EiBi from the rest (its count is EiBi's): Aviation
  // reports as 'spots', which also has no count.
  useLayoutEffect(() => {
    onSourceChange?.(source === 'eibi' ? 'eibi' : 'spots');
  }, [source, onSourceChange]);

  // A download replaces the empty state, and the Download button that had
  // focus, with the list: focus goes to the button that took its job.
  const wasStatus = useRef(status);
  useLayoutEffect(() => {
    const before = wasStatus.current;
    wasStatus.current = status;
    if (!active || before === status || status !== 'ready') return;
    const focused = document.activeElement;
    if (!focused || focused === document.body) updateRef.current?.focus();
  }, [status, active]);

  const tuneTo = (freqHz, mode) => {
    const vfoId = activeVfo.id;
    guard(async () => {
      await service.tune(vfoId, freqHz);
      // The same mode keeps the user's bandwidth (setVfoMode resets it).
      if (service.vfos.find(v => v.id === vfoId)?.mode !== mode) service.setVfoMode(vfoId, mode);
    }, vfoId, freqHz);
    eventBus.emit('radio:tuneStarted', { freqHz });
  };
  const tune = record => tuneTo(record.freqHz, VFO_MODE_FOR[record.mode] ?? 'am');

  const bandReasonId = `${ids}-band`;
  const noteId = `${ids}-note`;
  const statusText = refreshing
    ? t('downloading')
    : error ? t('failed', { error }) : loaded !== null ? t('loaded', { count: loaded }) : '';
  const actionLabel = error ? t('retry') : null;
  const ready = showEibi && status === 'ready';

  return (
    <div className={S.tab} ref={containerRef} onFocus={rowRescue.onFocus} onBlur={rowRescue.onBlur}>
      <div className={S.header}>
        <h2 className={S.title}>{t('title')}</h2>
        <span className={S.utc}><UtcTime seconds={false} /></span>
      </div>
      <div className={S.controls}>
        <Segmented
          label={t('source.label')}
          value={source}
          onChange={setSource}
          className={S.source}
          options={[
            { value: 'eibi', label: t('source.eibi') },
            { value: 'spots', label: t('source.spots') },
            { value: 'aviation', label: t('source.aviation') },
          ]}
        />
        {ready && (
          <>
            <Input
              ref={searchRef}
              icon={Search}
              type="search"
              autoComplete="off"
              aria-label={t('search')}
              placeholder={t('search')}
              value={search}
              onChange={event => setSearch(event.target.value)}
            />
            <FilterRow
              label={t('filter.label')}
              value={chip}
              onChange={setChip}
              options={CHIPS.map(value => ({
                value,
                label: t(CHIP_LABEL[value]),
                ...(value === 'band' && !band ? { unavailable: true, describedBy: bandReasonId } : {}),
              }))}
            />
            {!band && <p id={bandReasonId} className={S.reason}>{t('filter.bandNone')}</p>}
          </>
        )}
      </div>

      {source === 'spots' && active && shown && <SpotsBody onTune={tuneTo} />}
      {source === 'aviation' && active && shown && <AviationBody />}

      {ready && (
        rows.length > 0 ? (
          <VirtualList
            className={S.list}
            role="list"
            aria-label={t('title')}
            items={rows}
            itemKey={(row, i) => stationKey(row.record, i)}
            itemHeight={STATION_ROW_HEIGHT}
            renderItem={(row, i) => <StationRow row={row} rowKey={stationKey(row.record, i)} t={t} onTune={tune} />}
          />
        ) : (
          // "This band" kept after the VFO left the broadcast bands: the
          // reason line under the chips already says why the list is empty.
          !bandBlocked && <p className={S.none}>{t('none')}</p>
        )
      )}
      {showEibi && status === 'empty' && (
        <div className={S.empty}>
          <p className={S.emptyText}>{t('empty.noCache')}</p>
          <Button variant="primary" icon={Download} loading={refreshing} onClick={download} aria-describedby={noteId}>
            {actionLabel ?? t('download.label')}
          </Button>
          <p id={noteId} className={S.note}>{t('download.note')}</p>
        </div>
      )}

      {/* One polite line for the download: "Downloading…" once, then the
          failure if there is one (the button beside it retries) or, after a
          press of ours, how many entries arrived. Always rendered (Spots
          shown too, so a download that ends meanwhile is still heard). */}
      <p role="status" className={cx(S.status, statusText && S.statusOn)}>{statusText}</p>

      {ready && (
        <div className={S.footer}>
          <p className={S.footerText}>{ago ? t('footer', { ago }) : t('footerNoDate')}</p>
          <Button ref={updateRef} size="sm" variant="ghost" icon={RefreshCw} loading={refreshing} onClick={download}>
            {actionLabel ?? t('update')}
          </Button>
        </div>
      )}
    </div>
  );
}
