'use client';

import { useEffect, useRef } from 'react';
import eventBus from '@/class/EventBus';
import config from '@/const/config';
import eibiService from '@/services/EibiService';
import favoritesService, { eibiFavoriteKey } from '@/services/FavoritesService';
import { buildFavoriteMatcher, normalizeSpot } from '@/functions/favoritesMatch';
import { getAlertSettings } from '@/functions/alertSettings';
import { dayMatches, utcMinuteOfDay, utcWeekday } from '@/functions/isOnAirNow';
import spotToRadioMode from '@/functions/spotToRadioMode';
import { t } from '@/i18n/t';

const DAY_MIN = 1440;

// Spot feeds watched in the background. PSK is absent on purpose: it is a
// persistent MQTT socket that also needs the user's grid, so it keeps firing
// alerts only from the Spots tab.
const SPOT_FEEDS = [
  { source: 'pota', url: '/api/pota', intervalMs: config.spots.potaRefreshMs },
  { source: 'dxc', url: '/api/dxc', intervalMs: config.spots.dxcRefreshMs },
];

const SPOT_TICK_MS = Math.min(...SPOT_FEEDS.map(f => f.intervalMs));

function isoDay(date) {
  return date.toISOString().slice(0, 10);
}

// Whole minutes since a spot was reported; null when the feed gave no usable
// timestamp. Clamped at 0 — feed clocks run a little ahead now and then.
function spotAgeMin(timeMs) {
  if (!Number.isFinite(timeMs)) return null;
  return Math.max(0, Math.round((Date.now() - timeMs) / 60000));
}

// Reuses the spot list's own age wording (alerts never exceed spotMaxAgeMin,
// so the hours/days variants can't come up here).
function ageLabel(ageMin) {
  return ageMin < 1
    ? t('MemorySidebar.spots.ageNow')
    : t('MemorySidebar.spots.ageMinutes', { count: ageMin });
}

/**
 * Toast alerts for favorites, mounted once from page.js.
 *
 * EiBi: every `config.favorites.alertCheckMs` (and immediately when favorites
 * or EiBi data change) the schedule is scanned for favorited stations whose
 * broadcast starts within the lead time or just started. Day-of-week is
 * evaluated for the UTC day the broadcast STARTS on (not "today"), so a
 * 23:57→00:02 lead window correctly checks tomorrow's weekday.
 *
 * Spots: alerts fire from `spots:data` EventBus events emitted by the Spots
 * tab AND from a background poll of the POTA/DXC feeds run here, so a favorite
 * is announced whether or not that tab is open. The background poll starts
 * only once alerts are enabled and at least one favorite exists (no favorites
 * = zero requests), and skips any source whose data the Spots tab has just
 * fetched, so an open tab never doubles the traffic. PSK Reporter stays
 * tab-only — it is a persistent MQTT socket that also needs the user's grid.
 *
 * Dedupe: an in-memory seen-map keyed per broadcast occurrence / per spotted
 * station+frequency, with TTL expiry. At most one toast per check keeps the
 * single-slot Toast from eating alerts; the rest surface on the next run.
 *
 * Not `enabled` (NextOverlays round a device with a dashboard of its own, the
 * RTL-SDR stick): no check, no poll, no listener. Its alerts would offer the
 * ATS tuner, and its background poll would fetch spot feeds the SDR page
 * never asked for (nothing polls there until Spots is chosen).
 */
export default function useFavoriteAlerts({ showToast, tuneToFreqHz, connected, enabled = true }) {
  const showToastRef = useRef(showToast);
  const tuneRef = useRef(tuneToFreqHz);
  const connectedRef = useRef(connected);
  useEffect(() => { showToastRef.current = showToast; }, [showToast]);
  useEffect(() => { tuneRef.current = tuneToFreqHz; }, [tuneToFreqHz]);
  useEffect(() => { connectedRef.current = connected; }, [connected]);

  const seenRef = useRef(new Map()); // key -> expiry epoch ms
  const lastBatchRef = useRef(new Map()); // spot source -> epoch ms of its last batch

  useEffect(() => {
    if (!enabled) return undefined;
    favoritesService.init().catch(() => { /* favorites unavailable — no alerts */ });

    const seen = seenRef.current;
    const pruneSeen = () => {
      const now = Date.now();
      for (const [key, expiry] of seen) {
        if (expiry <= now) seen.delete(key);
      }
    };

    // Tune only works with a connected radio — omit the action otherwise.
    const tuneAction = (freqHz, mode) => (
      connectedRef.current
        ? { label: t('favoriteAlerts.tune'), onClick: () => tuneRef.current(freqHz, mode) }
        : null
    );

    const checkEibi = () => {
      const settings = getAlertSettings();
      if (!settings.enabled) return;
      const favorites = favoritesService.getAll().filter(f => f.type === 'eibi');
      if (favorites.length === 0) return;
      const stations = eibiService.getAll();
      if (stations.length === 0) return; // EiBi not loaded — degrade silently

      pruneSeen();
      const favKeys = new Set(favorites.map(f => f.key));
      const now = new Date();
      const nowMin = utcMinuteOfDay(now);

      for (const rec of stations) {
        if (rec.startMin === -1) continue; // 24h broadcast — nothing to announce
        const favKey = eibiFavoriteKey(rec);
        if (!favKeys.has(favKey)) continue;

        // Minutes until the next occurrence of this start time (0..1439).
        const delta = (rec.startMin - nowMin + DAY_MIN) % DAY_MIN;
        const past = (nowMin - rec.startMin + DAY_MIN) % DAY_MIN;

        let startDate = null;
        let kind = null;
        if (delta > 0 && delta <= settings.leadMin) {
          startDate = new Date(now.getTime() + delta * 60000);
          kind = 'upcoming';
        } else if (past <= config.favorites.startedGraceMin) {
          startDate = new Date(now.getTime() - past * 60000);
          kind = 'started';
        }
        if (!kind) continue;
        if (!dayMatches(rec.days, utcWeekday(startDate))) continue;

        // One toast per occurrence: an "upcoming" alert also suppresses the
        // later "started" alert for the same start (same key).
        const occurrenceKey = 'eibi|' + favKey + '|' + rec.startMin + '|' + isoDay(startDate);
        if (seen.has(occurrenceKey)) continue;
        seen.set(occurrenceKey, Date.now() + config.favorites.eibiSeenTtlMs);

        const values = { min: delta, station: rec.station, freq: rec.freqKHz };
        showToastRef.current(
          kind === 'upcoming' ? t('favoriteAlerts.upcoming', values) : t('favoriteAlerts.started', values),
          'info',
          10000,
          tuneAction(rec.freqHz, rec.mode || 'AM')
        );
        return; // at most one alert per run
      }
    };

    const processSpots = (source, spots) => {
      // Stamped before any early return: this also tells the background poll
      // that `source` was just fetched by the Spots tab.
      lastBatchRef.current.set(source, Date.now());
      if (!getAlertSettings().enabled) return;
      if (!Array.isArray(spots) || spots.length === 0) return;
      const matcher = buildFavoriteMatcher(favoritesService.getAll());
      if (matcher.isEmpty) return;

      pruneSeen();
      for (const s of spots) {
        const norm = normalizeSpot(source, s);
        if (!norm || !Number.isFinite(norm.freqKHz)) continue;
        const match = matcher.matchSpot(norm);
        if (!match) continue;

        // The feeds carry spots far older than one poll cycle (DXC returns the
        // last 100 regardless of age), so a freshly added favorite would
        // otherwise be announced off an hours-old report.
        const ageMin = spotAgeMin(norm.timeMs);
        if (ageMin !== null && ageMin > config.favorites.spotMaxAgeMin) continue;

        const spotKey = 'spot|' + source + '|' + norm.callsign + '|' + Math.round(norm.freqKHz);
        if (seen.has(spotKey)) continue;
        seen.set(spotKey, Date.now() + config.favorites.spotSeenTtlMs);

        const values = { label: match.label || norm.callsign, freq: norm.freqKHz };
        showToastRef.current(
          ageMin === null
            ? t('favoriteAlerts.spot', values)
            : t('favoriteAlerts.spotAged', { ...values, age: ageLabel(ageMin) }),
          'info',
          10000,
          tuneAction(norm.freqHz, spotToRadioMode(norm.mode, norm.freqHz))
        );
        return; // at most one alert per batch; the rest match on later batches
      }
    };

    // Background spot watch. A source is skipped while the Spots tab is
    // polling it (its batch refreshes the same timestamp) — 0.9 × interval
    // tolerates poll jitter without dropping a whole cycle.
    const inFlight = new Set();
    const controllers = new Set();

    const pollSpotFeeds = () => {
      if (!getAlertSettings().enabled) return;
      if (buildFavoriteMatcher(favoritesService.getAll()).isEmpty) return;
      const now = Date.now();

      for (const feed of SPOT_FEEDS) {
        if (inFlight.has(feed.source)) continue;
        if (now - (lastBatchRef.current.get(feed.source) || 0) < feed.intervalMs * 0.9) continue;

        inFlight.add(feed.source);
        const controller = new AbortController();
        controllers.add(controller);
        fetch(feed.url, { signal: controller.signal })
          .then(res => (res.ok ? res.json() : null))
          .then(json => { if (json) processSpots(feed.source, json.spots || []); })
          .catch(() => { /* best-effort — a failed poll simply retries next tick */ })
          .finally(() => {
            inFlight.delete(feed.source);
            controllers.delete(controller);
          });
      }
    };

    const onSpots = payload => {
      const { source, spots } = payload || {};
      if (source) processSpots(source, spots);
    };

    const eibiId = setInterval(checkEibi, config.favorites.alertCheckMs);
    const spotId = setInterval(pollSpotFeeds, SPOT_TICK_MS);
    // Re-check immediately when the inputs change — this also makes a freshly
    // favorited soon-starting broadcast alert right away, and starts the spot
    // watch as soon as the first favorite exists / alerts are switched on.
    const onInputsChanged = () => {
      checkEibi();
      pollSpotFeeds();
    };
    eventBus.on('spots:data', onSpots);
    eventBus.on('favorites:changed', onInputsChanged);
    eventBus.on('favoriteAlerts:settingsChanged', onInputsChanged);
    eventBus.on('eibi:loaded', onInputsChanged);
    eventBus.on('eibi:refreshDone', onInputsChanged);
    checkEibi();
    pollSpotFeeds();

    return () => {
      clearInterval(eibiId);
      clearInterval(spotId);
      for (const c of controllers) c.abort();
      controllers.clear();
      eventBus.off('spots:data', onSpots);
      eventBus.off('favorites:changed', onInputsChanged);
      eventBus.off('favoriteAlerts:settingsChanged', onInputsChanged);
      eventBus.off('eibi:loaded', onInputsChanged);
      eventBus.off('eibi:refreshDone', onInputsChanged);
    };
  }, [enabled]);
}
