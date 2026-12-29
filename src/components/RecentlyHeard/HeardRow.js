'use client';

import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { findBandForFrequency, formatFrequencyForMode, toDeviceBandName } from '@/const/bands';
import { buildConfigQuery } from '@/functions/shareConfig';
import { relativeTime, signalBars, SIGNAL_BAR_COUNT } from '@/functions/heardFeed';
import S from './RecentlyHeard.module.scss';

// HH:MM:SSZ in UTC, hand-formatted rather than via Intl. Two reasons: it is the
// convention the logbook rows and both exports already use (LogRow.js,
// logbookExport.js), and a locale-aware date formatter would produce output
// that depends on the rendering environment's time zone and ICU data — the one
// class of value that must not differ between a build-time prerender and the
// browser. The calendar day is carried by the relative label instead.
function hhmmss(utcMs) {
  const d = new Date(utcMs);
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}Z`;
}

// One reception in the public feed.
//
// `nowMs` is passed in rather than read here, so every row on the page agrees
// about "now" and the whole list re-labels on a single interval. It is `null`
// before the owner's first effect runs (and in the build-time prerender), and
// the row then shows the absolute UTC time with no relative label — never a
// label computed from a clock the reader does not share.
//
// Two tune affordances, chosen by the caller. Default (the /recently-heard
// page): a LINK carrying the share-config query — there is no radio on that
// page, so tuning means going to the controller. With `onTune` (the logbook
// drawer's feed tab): a BUTTON that retunes the radio in THIS window —
// navigating from the drawer would drop the live serial connection, the
// exact thing the drawer's other links open new tabs to avoid. `connected`
// only matters in that second shape.
//
// `compact` reshapes the row for the 360px drawer, where the page layout
// wraps into an unreadable column: the fallback station label is dropped
// entirely (rowTop already shows freq/band/mode — repeating them as the
// "station" is pure duplication at this width), a real station name gets a
// full-width line of its own (.rowCompact), and the long labelled signal
// text gives way to the logbook rows' own terse `rssi/snr` form with the
// full labelled string as its title.
//
// WHAT THIS ROW MUST NOT PROMISE: a station name. The server keeps one only
// when it can match it against its own EiBi copy on that frequency, and
// production's eibi_channel table is empty until the first 03:17 UTC cron run
// after a deploy — so until then EVERY name in the feed is stripped. An
// unnamed reception is the ordinary case, not a defect, which is why the
// fallback is a plain word rather than an error style.
export default function HeardRow({ entry, nowMs, onTune, connected, compact }) {
  const t = useTranslations('RecentlyHeardPage');

  const freq = formatFrequencyForMode(entry.freqHz, entry.mode);
  // No current band/mode context on this page (there is no radio attached), so
  // the frequency alone picks the band. `.name` may be a table key like
  // '15M_SW'; toDeviceBandName converts it to what the radio would display.
  const band = findBandForFrequency(entry.freqHz, null, entry.mode);
  const bandName = band ? toDeviceBandName(band.name) : '';
  const rel = relativeTime(entry.utc, nowMs);
  const bars = signalBars(entry.rssi, entry.snr);
  // ONE guard for all three time renderings. The feed is external data: a
  // non-finite `utc` would otherwise print "NaN:NaN:NaNZ" and put an invalid
  // value in `dateTime`, which is worse than saying the time is unknown.
  // (`relativeTime` already answers null for the same input.)
  const hasUtc = Number.isFinite(entry.utc);
  const iso = hasUtc ? new Date(entry.utc).toISOString() : undefined;

  // The same shareable-config URL "Share this config" builds (?f=…&mode=…),
  // pointed at the controller home: opening it shows the pending banner
  // there, and Apply tunes the radio to this reception's frequency and mode
  // (the band follows from those — see shareConfig.js's schema note). Only
  // the two fields the feed publishes go into the query; there is no
  // bandwidth/step/AGC here to carry. Built as a query OBJECT for next-intl's
  // Link, which localizes the pathname and keeps the query as given.
  const tuneQuery = Object.fromEntries(
    new URLSearchParams(buildConfigQuery({ frequencyHz: entry.freqHz, mode: entry.mode }))
  );

  return (
    <article className={compact ? `${S.row} ${S.rowCompact}` : S.row}>
      <div className={S.rowTop}>
        <time className={S.rowTime} dateTime={iso}>
          {hasUtc ? hhmmss(entry.utc) : t('row.unknownTime')}
        </time>
        {rel && <span className={S.rowAge}>{t(`relative.${rel.unit}`, { count: rel.value })}</span>}
        <span className={S.rowFreq}>{freq}</span>
        {bandName && <span className={S.rowBand}>{bandName}</span>}
        <span className={S.rowMode}>{entry.mode}</span>
      </div>
      <div className={S.rowBottom}>
        {/* Unnamed entries are the ORDINARY case (see the header comment),
            so the fallback is the identity the feed does publish — freq,
            band, mode — not a fixed "unidentified" that would label most of
            the list. In the compact shape that fallback is dropped instead:
            rowTop already shows the same three values one line up. */}
        {(entry.station || !compact) && (
          <span className={S.rowStation}>
            {entry.station || [freq, bandName, entry.mode].filter(Boolean).join(' · ')}
          </span>
        )}
        <span className={S.rowGrid} title={t('row.gridTitle')}>
          {entry.grid4}
        </span>
        {Number.isFinite(entry.distanceKm) && (
          <span className={S.rowDistance}>{t('row.distance', { km: entry.distanceKm })}</span>
        )}
        {/* The bars are DECORATIVE and marked so. Everything they encode is
            also in the text beside them, with its units — so the signal is
            never carried by colour, fill or length alone (WCAG 1.4.1), and a
            screen reader is not read a run of empty spans. */}
        <span className={S.rowSignal}>
          <span className={S.bars} aria-hidden='true'>
            {Array.from({ length: SIGNAL_BAR_COUNT }, (_, i) => (
              <span key={i} className={i < bars ? S.barOn : S.barOff} />
            ))}
          </span>
          {/* Compact: the terse value with the labelled string as title —
              the same trade LogRow makes with its signalTitle. */}
          <span
            className={S.rowSignalText}
            title={compact ? t('row.signalValue', { rssi: entry.rssi, snr: entry.snr }) : undefined}
          >
            {compact
              ? `${entry.rssi}/${entry.snr}`
              : t('row.signalValue', { rssi: entry.rssi, snr: entry.snr })}
          </span>
        </span>
        {/* aria-label OPENS WITH the visible text (SC 2.5.3, Label in Name);
            the extra words say what happens, since "Tune" alone reads
            ambiguously in a list a screen reader walks control-by-control. */}
        {onTune ? (
          <button
            type='button'
            className={`${S.rowTune} ${S.rowTuneBtn}`}
            onClick={() => onTune(entry)}
            disabled={!connected}
            aria-label={t('row.tuneNowAria', { freq, mode: entry.mode })}
            title={connected ? undefined : t('row.tuneNeedsRadio')}
          >
            {t('row.tune')}
          </button>
        ) : (
          <Link
            className={S.rowTune}
            href={{ pathname: '/', query: tuneQuery }}
            aria-label={t('row.tuneAria', { freq, mode: entry.mode })}
          >
            {t('row.tune')}
          </Link>
        )}
      </div>
    </article>
  );
}
