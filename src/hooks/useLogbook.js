'use client';

import { useCallback, useEffect, useState } from 'react';

import eventBus from '@/class/EventBus';
import logbookService from '@/services/LogbookService';
import matchEibiStation from '@/functions/matchEibiStation';
import { gridFromLatLon } from '@/functions/gridSquare';
import { canPublishNow, publishHeard, publishSkipReason } from '@/functions/heardPublish';
import { recentlyShared } from '@/functions/heardShare';
import { toCsv, toAdif } from '@/functions/logbookExport';
import config from '@/const/config';
import { bandwidthLabel } from '@/const/scanParams';
import useEibi from '@/hooks/useEibi';
import useGeolocation from '@/hooks/useGeolocation';
import useSharingPreference from '@/hooks/useSharingPreference';

// Ids of entries whose POST /api/heard is currently in flight — the manual
// path and the detached auto-publish both register here. Module scope, like
// LogbookService.pendingKeys, because the server has no dedup: two overlapping
// POSTs for the same entry would put two identical rows in the public feed,
// and `entry.shared` only flips after the first one settles (up to
// PUBLISH_TIMEOUT_MS), which is exactly the window a second click lands in.
// The paired `logbook:publishing` events exist for the UI alone: LogbookPanel
// mirrors them into per-row disabled state, so the auto-publish window shows
// a busy button rather than an enabled one whose click silently no-ops.
// id -> the promise of its share state, so a second asker waits for the first
// request's answer instead of sending its own.
const publishInFlight = new Map();

function publishStored(id, entry) {
  const running = publishInFlight.get(id);
  if (running) return running;
  const flight = (async () => {
    try {
      const state = await publishHeard(entry);
      await logbookService.setShareState(id, state);
      return state;
    } finally {
      publishInFlight.delete(id);
      eventBus.emit('logbook:publishing', { id, active: false });
    }
  })();
  publishInFlight.set(id, flight);
  eventBus.emit('logbook:publishing', { id, active: true });
  return flight;
}

function entryOf(status, utc, stations, location) {
  return {
    utc,
    freqHz: status.frequencyHz,
    mode: status.mode,
    bandName: status.bandName,
    bandwidth: bandwidthLabel(status.mode, status.bandwidthIdx),
    rssi: status.rssi,
    snr: status.snr,
    station: matchEibiStation(stations, status.frequencyHz, utc),
    grid: location ? gridFromLatLon(location.latitude, location.longitude) : '',
    shared: false,
    skipReason: '',
    // Free text the user attaches later (LogRow's note editor). Local
    // only: not in HEARD_PAYLOAD_FIELDS, so it never leaves the browser.
    notes: '',
  };
}

/**
 * "Share in recently heard": log this reception and publish it, whatever the
 * sharing toggle says (the press is the decision for this one entry).
 *
 * `result`: 'shared'; 'already' (published from here within the hour);
 * 'failed' with the row's skip `reason` (the entry stays in the logbook, where
 * it can be published later); 'duplicate' or 'cleared' as from the logbook.
 * Rejects only when the entry could not be saved.
 */
export async function shareReception({ status, utc, stations, location }) {
  // The earlier entries must be in memory for the two look-ups below.
  await logbookService.init().catch(() => {});
  let entry = entryOf(status, utc, stations, location);
  if (recentlyShared(logbookService.getAll(), entry)) return { result: 'already' };

  const stored = await logbookService.add(entry);
  let { id } = stored;
  if (!stored.added) {
    // Logged moments ago (H, then the button): that row is the one to publish.
    // A row that cannot go out as it is (no location then) sends this reading.
    const row = stored.reason === 'duplicate' && logbookService.getAll().find(e => (
      e.freqHz === entry.freqHz && e.mode === entry.mode && Math.abs(e.utc - utc) <= config.logbook.dupWindowMs
    ));
    if (!row) return { result: stored.reason };
    id = row.id;
    if (canPublishNow(row, Date.now())) entry = row;
  }
  const state = await publishStored(id, entry);
  return state.shared ? { result: 'shared' } : { result: 'failed', reason: state.skipReason };
}

function download(filename, text, mime) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function fileStamp(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Read/manage the stored log: the entry list, deletion, and the exports.
 *
 * Subscribes to NOTHING but `logbook:changed`. It used to call useEibi() and
 * useGeolocation() as well, because logCurrent lived here — so LogbookPanel,
 * this hook's only consumer and a component whose own comment promises its
 * "re-renders are driven only by logbook:changed events", was in fact also
 * re-rendering on every eibi:refreshProgress tick (those arrive continuously
 * during an EiBi download) and on every location change, for two values it
 * never read. Splitting logCurrent into useLogEntry below is what makes that
 * comment true, and it is why Home and LogbookPanel each holding their own
 * useLogbook-family instance is now harmless.
 *
 * What that did and did not fix, precisely. EiBi now has exactly two
 * subscribers — Home's own useEibi() and the useLogEntry() call beside it —
 * where it had three. The stored location is a different matter: it already
 * had many readers (PropagationPanel, EibiTab, SpotsTab, SpectrumScanner,
 * ScannerModal), this task adds SharingSettings, and useSyncExternalStore over
 * localStorage is cheap by construction. Removing this hook's copy was worth
 * doing for the EiBi subscription and for the honesty of LogbookPanel's
 * comment, not because the location subscriptions were ever a problem.
 */
export default function useLogbook() {
  // Seeded from the service's cache, not [] — after a soft navigation away
  // and back, the module-scope service is still initialized, init() below
  // short-circuits WITHOUT emitting, and a [] seed would show an empty log
  // until the next logbook:changed. Same fix useFavorites already carries.
  // SSR-safe: at prerender the module is fresh and getAll() returns [].
  const [entries, setEntries] = useState(() => logbookService.getAll());

  useEffect(() => {
    const onChange = list => setEntries(list);
    eventBus.on('logbook:changed', onChange);
    logbookService.init().catch(() => {});
    return () => eventBus.off('logbook:changed', onChange);
  }, []);

  // .catch(() => {}) on all three, for the reason logCurrent's detached
  // publish chain documents: _emit() runs logbook:changed subscribers
  // synchronously inside these async methods, so a throwing subscriber
  // rejects a promise nobody awaits.
  const remove = useCallback(id => {
    logbookService.remove(id).catch(() => {});
  }, []);
  const clear = useCallback(() => {
    logbookService.clear().catch(() => {});
  }, []);
  const setNotes = useCallback((id, notes) => {
    logbookService.setNotes(id, notes).catch(() => {});
  }, []);

  // Manual, per-row publish (the button on unshared rows). Independent of the
  // sharing toggle on purpose: the toggle governs what LOGGING does
  // automatically, while this is an explicit action on one entry — the same
  // distinction that keeps the toggle out of canPublishNow. The row's own
  // eligibility gate (LogRow) means this is normally called only on entries
  // that can still succeed; the re-check here is against a stale click.
  const publish = useCallback(async id => {
    const entry = logbookService.getAll().find(e => e.id === id);
    if (!entry || entry.shared || publishInFlight.has(id)) return null;
    return publishStored(id, entry);
  }, []);

  const downloadCsv = useCallback(() => {
    const now = Date.now();
    download(`ats-mini-log-${fileStamp(now)}.csv`, toCsv(logbookService.getAll()), 'text/csv');
  }, []);

  const downloadAdif = useCallback(() => {
    const now = Date.now();
    download(`ats-mini-log-${fileStamp(now)}.adi`, toAdif(logbookService.getAll(), now), 'text/plain');
  }, []);

  return { entries, remove, clear, setNotes, publish, downloadCsv, downloadAdif };
}

/**
 * The write half: snapshot the current reception into the log, and — when the
 * user has opted in — publish it to the community feed.
 *
 * Held by Home alone (the H key and the "Log Reception" button both route
 * here), which is what keeps the EiBi and location subscriptions to one
 * instance each.
 */
export function useLogEntry() {
  const { stations } = useEibi();
  const { location } = useGeolocation();
  const { sharingEnabled } = useSharingPreference();

  const logCurrent = useCallback(
    async deviceStatus => {
      if (!deviceStatus) return { added: false, reason: 'no-frame' };
      const utc = Date.now();
      const entry = entryOf(deviceStatus, utc, stations, location);
      // Decided BEFORE the write, so the two reasons that need no network
      // ('no-location', 'threshold') are already on the row the moment it
      // appears, and stay there without a second IndexedDB write.
      entry.skipReason = publishSkipReason({ sharingEnabled, entry });

      const stored = await logbookService.add(entry);
      if (!stored.added) return stored;
      // Same field name the entry carries, so a caller reading either the
      // return value or the stored row is reading the same thing.
      if (!sharingEnabled || entry.skipReason) return { ...stored, skipReason: entry.skipReason };

      // NOT awaited, on purpose. The local entry is saved and the caller can
      // toast immediately; the publish settles in its own time and patches the
      // row through setShareState. Awaiting it would hold the "Logged 6.075
      // MHz AM" feedback behind a request that is bounded at
      // PUBLISH_TIMEOUT_MS — ten seconds of nothing after pressing H, on
      // exactly the flaky connection where the user most wants to know the
      // local save worked.
      //
      // The .catch is not decoration. publishHeard is documented never to
      // reject, and setShareState's IndexedDB write is swallowed by _write —
      // but _emit() runs listeners synchronously, so anything a
      // `logbook:changed` subscriber throws would surface here, in a promise
      // chain nobody awaits, as an unhandled rejection with no route back to
      // the user. Detached work owns its own failures.
      // Registered in publishInFlight for the whole detached flight, so the
      // row's manual Publish button (visible during exactly this window —
      // `shared` is still false) is disabled and a stray click no-ops
      // instead of sending a second POST.
      publishStored(stored.id, entry).catch(() => {});
      return stored;
    },
    [stations, location, sharingEnabled]
  );

  return { logCurrent };
}
