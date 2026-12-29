'use client';

import { useTranslations } from 'next-intl';
import { ImageUp, Play, Share2, StickyNote, Trash2 } from 'lucide-react';
import eventBus from '@/class/EventBus';
import { formatFrequencyForMode } from '@/const/bands';
import { publishBlockReason } from '@/functions/heardPublish';
import S from './LogbookPanel.module.scss';

// YYYY-MM-DD HH:MM in UTC — same UTC convention as the CSV/ADIF exports
// (logbookExport.js isoUtc/adifTime), so the row and the exported file agree
// about when a reception happened, and the same field order ISO uses.
//
// The DATE is here because the row's age is now actionable: the publish
// window runs 30 days back (heardValidation.js's MAX_PAST_AGE_MS), so whether
// an entry can still be sent to the feed depends on how old it is, and a bare
// clock time cannot tell yesterday from three weeks ago.
//
// SECONDS are gone to pay for it. `.rowMeta`'s children are all
// `flex-shrink: 0` inside a `.row` that clips (`overflow: hidden`), so every
// character added here is width taken from the mode at the far end; seconds
// never identified a reception, and dropping them returns three of the eight
// characters the date costs.
//
// No `Z` suffix anywhere: the accessible names say "UTC" in words
// (LogbookPanel.json's row.* messages) and the exports carry their own marker,
// so the visible column is the one place it was pure noise on every row.
function utcStamp(utcMs) {
  const d = new Date(utcMs);
  const p = n => String(n).padStart(2, '0');
  const date = `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
  return `${date} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

// Row height is computed at runtime from the root font size (see
// LogbookPanel's computeRowHeight/ROW_* constants) rather than a bare pixel
// constant — two compact lines rather than one, so the station name (the
// one field with unbounded length) gets enough width to be legible instead
// of competing with the time/freq/band/mode metadata on a single line.
//
// `index` is this entry's current position in VirtualList's windowed render
// (renderItem's second argument) — stamped onto the delete button as
// `data-row-index` purely so LogbookPanel can find "the row that took the
// vacated index" after a deletion and restore focus there. The rows
// themselves are keyed by entry id (VirtualList's itemKey), so the DOM node
// follows the ENTRY across insertions — the index attribute exists only for
// that position-based focus rescue (see LogbookPanel.js's
// pendingFocusIndexRef effect).
export default function LogRow({ entry, index, connected, publishing, hasLocation, nowMs, onDelete, onEditNote, onPublish }) {
  const t = useTranslations('LogbookPanel');
  const freq = formatFrequencyForMode(entry.freqHz, entry.mode);
  const time = utcStamp(entry.utc);

  // `nowMs` comes from the panel (set when the drawer opens, refreshed on an
  // interval while it stays open — see LogbookPanel), never from Date.now()
  // here: render must stay pure (react-hooks/purity), and one shared clock
  // keeps every row agreeing about which entries are still inside the
  // server's 30-day publish window — so an entry logged days ago with sharing
  // off still offers its button, and one past retention does not. It is null
  // until the drawer first opens, when
  // no row is visible anyway. `hasLocation` (the CURRENT stored location,
  // not the entry's snapshot) is part of the gate so clearing the location
  // also stops offering to publish the grid6 already stamped on recent
  // entries — the sharing block's "cannot be published without one" must not
  // be contradicted by a button beneath it. A click on a button that went
  // stale between ticks still resolves honestly: the server answers 400 and
  // the row shows the 'rejected' badge.
  // 'rejected' is excluded on top of publishBlockReason's
  // window/threshold/grid checks: that badge's own title says "Sending it
  // again would fail the same way", and a button that does exactly that would
  // sit beside it.
  //
  // 'location-off' is this row's own reason rather than one of
  // publishBlockReason's, because it is about the CURRENT stored location and
  // not about anything on the entry — the entry itself is publishable, and
  // setting a location again brings the button back. Ordered after the
  // entry's own defects so the row names the reason that would outlive that.
  const blockReason =
    nowMs == null ? '' : publishBlockReason(entry, nowMs) || (hasLocation ? '' : 'location-off');
  const canPublish =
    nowMs != null && !entry.shared && entry.skipReason !== 'rejected' && !blockReason;

  // What the badge says on a row that carries no Publish button. The LIVE
  // reason wins over the stored `skipReason`: the two agree whenever both are
  // set (the stored one is computed from the same entry fields), and where
  // they differ the live one is why the button is missing NOW — a "send
  // failed" badge, which invites a retry, must not sit on a row offering no
  // way to retry. Entries logged while sharing was OFF carry skipReason ''
  // forever, so before this the commonest unpublishable row — too weak, or
  // logged before a location was set — explained itself with nothing at all.
  const skipBadge = blockReason || entry.skipReason;

  const handleTune = () =>
    eventBus.emit('logbook:tuneRequest', { freqHz: entry.freqHz, mode: entry.mode });

  // Most receptions legitimately have no EiBi name (FM broadcast, amateur
  // SSB, and anything off-schedule never match), so a fixed "unidentified"
  // would be the majority label. The identity the row DOES know — frequency,
  // band, mode — stands in instead.
  const stationLabel =
    entry.station || [freq, entry.bandName, entry.mode].filter(Boolean).join(' · ');

  return (
    <div className={S.row}>
      <div className={S.rowMeta}>
        <span className={S.rowTime}>{time}</span>
        <span className={S.rowFreq}>{freq}</span>
        {entry.bandName && <span className={S.rowBand}>{entry.bandName}</span>}
        <span className={S.rowMode}>{entry.mode}</span>
      </div>
      <div className={S.rowMain}>
        <span className={S.rowStation}>{stationLabel}</span>
        {/* Why this reception was not published to the community feed. Visible
            words, not a colour or an icon (WCAG 1.4.1) — the `title` only adds
            the longer explanation, it does not carry the meaning on its own.
            Lives in `.rowMain` rather than `.rowMeta` because `.rowStation`'s
            `flex: 1` absorbs the width here; in the metadata line every child
            is `flex-shrink: 0`, so a badge would push the row past `.row`'s
            `overflow: hidden` and silently clip the mode instead.
            Driven by `skipBadge` (see above), so it covers the live reasons a
            row has no Publish button and not only the ones stamped at logging
            time. An entry that CAN be published still renders nothing at all —
            its button is the answer. A published entry carries the 'published'
            badge instead, which is likewise what explains the missing
            button. */}
        {entry.shared ? (
          <span className={S.rowShared} title={t('row.shared.title')}>
            {t('row.shared.label')}
          </span>
        ) : (
          skipBadge && (
            <span className={S.rowSkip} title={t(`row.skip.${skipBadge}.title`)}>
              {t(`row.skip.${skipBadge}.label`)}
            </span>
          )
        )}
        <span
          className={S.rowSignal}
          title={t('row.signalTitle', { rssi: entry.rssi, snr: entry.snr })}
        >
          {entry.rssi}/{entry.snr}
        </span>
        {/* Retunes the radio in THIS window (no navigation): the drawer has no
            access to useTuning, so the row emits an event LogbookPanel.js
            routes into tuneToFreqHz — the same decoupling logbook:logRequest
            uses. */}
        <button
          type='button'
          className={S.rowAction}
          onClick={handleTune}
          disabled={!connected}
          aria-label={t('row.tune', { freq, time })}
          title={connected ? t('row.tuneTitle') : t('row.tuneDisabledTitle')}
        >
          <Play size={15} aria-hidden='true' />
        </button>
        {/* The has-a-note state is carried three ways, none colour-alone
            (SC 1.4.1): the accessible NAME switches (add vs edit), the glyph
            fills solid, and the colour shifts. */}
        <button
          type='button'
          className={entry.notes ? `${S.rowAction} ${S.rowActionActive}` : S.rowAction}
          onClick={() => onEditNote(entry)}
          aria-label={t(entry.notes ? 'row.editNote' : 'row.addNote', { freq, time })}
          title={entry.notes || t('row.editNoteTitle')}
        >
          <StickyNote size={15} fill={entry.notes ? 'currentColor' : 'none'} aria-hidden='true' />
        </button>
        {/* A picture to pass on, made in the browser. Not Share2: on this row
            that glyph means "publish to the community feed". Only the named
            fields go; the note and the locator stay. */}
        <button
          type='button'
          className={S.rowAction}
          onClick={() =>
            eventBus.emit('share:open', {
              freqHz: entry.freqHz,
              mode: entry.mode,
              bandName: entry.bandName,
              rssi: entry.rssi,
              snr: entry.snr,
              utc: entry.utc,
              station: entry.station || '',
              stationReceived: entry.skipReason === 'decoder',
            })
          }
          aria-label={t('row.image', { freq, time })}
          title={t('row.imageTitle')}
        >
          <ImageUp size={15} aria-hidden='true' />
        </button>
        {canPublish && (
          /* aria-disabled + click guard rather than `disabled`: disabling
             the element the user just activated blurs it to <body> mid-
             flight (SC 2.4.3). The unmount-on-success focus loss is handled
             by LogbookPanel's pendingFocusIndexRef effect. */
          <button
            type='button'
            className={S.rowAction}
            onClick={() => {
              if (!publishing) onPublish(entry.id);
            }}
            aria-disabled={publishing || undefined}
            aria-label={t('row.publish', { freq, time })}
            title={t('row.publishTitle')}
          >
            <Share2 size={15} aria-hidden='true' />
          </button>
        )}
        <button
          type='button'
          className={S.delete}
          data-row-index={index}
          onClick={() => onDelete(entry.id)}
          aria-label={t('row.delete', { freq, time })}
        >
          <Trash2 size={16} aria-hidden='true' />
        </button>
      </div>
    </div>
  );
}
