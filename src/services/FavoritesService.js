'use client';

import eventBus from '@/class/EventBus';

// Own database, separate from the `ats-mini` DB owned by EibiService — sharing
// a DB would couple the two version counters (any schema bump in one service
// would force an upgrade path through the other).
const DB_NAME = 'ats-mini-favorites';
const DB_VERSION = 1;
const STORE = 'favorites';

/**
 * EiBi has no stable per-row IDs (rows are re-parsed and renumbered on every
 * refresh), so favorite identity is the pair (station name, frequency in kHz):
 * it survives refreshes for as long as the schedule keeps that transmission,
 * and it intentionally matches ALL time windows of that station on that
 * frequency. Case-insensitive on the name to tolerate cosmetic edits.
 */
export function eibiFavoriteKey(record) {
  return 'eibi|' + String(record.station || '').trim().toLowerCase() + '|' + record.freqKHz;
}

export function callsignFavoriteKey(callsign) {
  return 'call|' + String(callsign || '').trim().toUpperCase();
}

export function makeEibiFavorite(record) {
  return {
    key: eibiFavoriteKey(record),
    type: 'eibi',
    station: record.station || '',
    freqKHz: record.freqKHz,
    freqHz: record.freqHz || Math.round(record.freqKHz * 1000),
    mode: record.mode || 'AM',
  };
}

export function makeCallsignFavorite(callsign, source) {
  return {
    key: callsignFavoriteKey(callsign),
    type: 'callsign',
    callsign: String(callsign || '').trim().toUpperCase(),
    source: source || '',
  };
}

function openDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open favorites DB'));
    // Another tab holds an older-schema connection — without this handler the
    // open request would silently hang until that tab closes.
    req.onblocked = () => {
      reject(new Error('Favorites database upgrade blocked by another tab'));
    };
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}

function reqDone(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Local favorites (EiBi stations + spot callsigns) persisted in IndexedDB.
 * Mirrors EibiService's patterns: single-flight init (dev StrictMode mounts
 * hooks twice) and an in-memory cache for synchronous reads. Emits
 * `favorites:changed` (full list) on the EventBus after load and every write.
 */
class FavoritesService {
  constructor() {
    this.db = null;
    this.byKey = new Map();
    this.initialized = false;
    this.initPromise = null;
  }

  init() {
    if (this.initialized) return Promise.resolve();
    if (this.initPromise) return this.initPromise;
    this.initPromise = this._doInit().finally(() => {
      this.initPromise = null;
    });
    return this.initPromise;
  }

  async _doInit() {
    if (this.initialized) return;
    this.db = await openDB();
    const tx = this.db.transaction(STORE, 'readonly');
    const all = (await reqDone(tx.objectStore(STORE).getAll())) || [];
    this.byKey = new Map(all.map(f => [f.key, f]));
    this.initialized = true;
    this._emit();
  }

  getAll() {
    // Newest first — a stable, meaningful order for the UI.
    return [...this.byKey.values()].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  }

  has(key) {
    return this.byKey.has(key);
  }

  async add(favorite) {
    if (!favorite?.key) return;
    const record = { ...favorite, addedAt: Date.now() };
    this.byKey.set(record.key, record);
    this._emit();
    await this._write(store => store.put(record));
  }

  async remove(key) {
    if (!this.byKey.has(key)) return;
    this.byKey.delete(key);
    this._emit();
    await this._write(store => store.delete(key));
  }

  async toggle(favorite) {
    if (!favorite?.key) return;
    if (this.byKey.has(favorite.key)) {
      await this.remove(favorite.key);
    } else {
      await this.add(favorite);
    }
  }

  // Optimistic in-memory update first (the UI star must not lag on IDB), then
  // persist; on failure the cache is re-synced from disk on next init.
  async _write(fn) {
    try {
      if (!this.db) await this.init();
      const tx = this.db.transaction(STORE, 'readwrite');
      fn(tx.objectStore(STORE));
      await txDone(tx);
    } catch {
      // Favorites are a convenience layer — persistence failures degrade to
      // session-only favorites rather than surfacing an error.
    }
  }

  _emit() {
    eventBus.emit('favorites:changed', this.getAll());
  }
}

const favoritesService = new FavoritesService();
export default favoritesService;
