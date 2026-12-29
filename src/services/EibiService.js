'use client';

import eventBus from '@/class/EventBus';
import computeSeason from '@/functions/computeSeason';
import parseEibiLine from '@/functions/parseEibiLine';
import { t } from '@/i18n/t';

const DB_NAME = 'ats-mini';
// v3: records now carry `mode`/`modeLabel` derived from the EiBi Language and
// Days columns. Bumping the version wipes the old AM-only cache so the new
// schema is re-parsed on next load (see parseEibiLine + discussion #324).
const DB_VERSION = 3;
const STORE_STATIONS = 'eibi-stations';
const STORE_META = 'eibi-meta';
const META_KEY = 'current';
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PROXY_URL = '/api/eibi';
const PARSE_DATE_RE = /(\d{1,2}\s+[A-Za-z]+\s+20\d{2})|(20\d{2}-\d{2}-\d{2})/;

function openDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error(t('eibi.errors.indexedDbUnavailable')));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      // Wipe and recreate — records are derived data, no migration needed
      if (db.objectStoreNames.contains(STORE_STATIONS)) {
        db.deleteObjectStore(STORE_STATIONS);
      }
      if (db.objectStoreNames.contains(STORE_META)) {
        db.deleteObjectStore(STORE_META);
      }
      const store = db.createObjectStore(STORE_STATIONS, { keyPath: 'id', autoIncrement: true });
      store.createIndex('freqKHz', 'freqKHz', { unique: false });
      db.createObjectStore(STORE_META, { keyPath: 'key' });
    };
    let gaveUp = false;
    req.onsuccess = () => {
      // Blocked, we answered already; the open went on and completed when
      // the other tab let go. Nobody holds this connection: close it, or it
      // would block that tab's next upgrade in turn.
      if (gaveUp) req.result.close();
      else resolve(req.result);
    };
    req.onerror = () => reject(req.error || new Error(t('eibi.errors.openFailed')));
    // Another tab holds an older-schema connection — without this handler the
    // open request would silently hang until that tab closes.
    req.onblocked = () => {
      gaveUp = true;
      reject(new Error(t('eibi.errors.upgradeBlocked')));
    };
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error(t('eibi.errors.transactionFailed')));
    tx.onabort = () => reject(tx.error || new Error(t('eibi.errors.transactionAborted')));
  });
}

function reqDone(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function parseText(text) {
  const lines = text.split(/\r?\n/);
  const records = [];
  let publishDate = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!publishDate && line && line.length > 0) {
      const head = line.slice(0, 80);
      const m = PARSE_DATE_RE.exec(head);
      if (m && (/valid/i.test(head) || /last update/i.test(head) || /compiled/i.test(head))) {
        publishDate = m[0];
      }
    }
    const rec = parseEibiLine(line);
    if (rec) {
      rec.id = records.length + 1;
      records.push(rec);
    }
  }
  return { records, publishDate };
}

class EibiService {
  constructor() {
    this.db = null;
    this.stations = [];
    this.meta = null;
    this.initialized = false;
    this.initPromise = null;
    this.refreshInFlight = null;
    this.dbOpening = null;
  }

  // One connection for every reader: peek() and peekMeta() run together, and
  // two openDB() calls would keep the first connection open forever, which
  // blocks a later DB_VERSION upgrade in another tab. Another tab's upgrade
  // asks us to let go (versionchange): the connection closes and is
  // forgotten, and the next read or write opens one again.
  _openDb() {
    if (this.db) return Promise.resolve(this.db);
    if (!this.dbOpening) {
      this.dbOpening = openDB().then(db => {
        db.onversionchange = () => {
          db.close();
          if (this.db === db) this.db = null;
          this.dbOpening = null;
        };
        this.db = db;
        return db;
      }).finally(() => {
        this.dbOpening = null;
      });
    }
    return this.dbOpening;
  }

  // Single-flight, mirroring refreshInFlight: dev StrictMode mounts useEibi
  // twice, and two concurrent init() calls would race openDB/getAll.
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
    try {
      await this._openDb();
      this.meta = await this._readMeta();
      this.stations = await this._readAllStations();
      this.initialized = true;
      eventBus.emit('eibi:loaded', { count: this.stations.length, meta: this.meta });

      const reason = this._needsRefreshReason();
      if (reason) {
        this.refresh({ reason }).catch(err => {
          eventBus.emit('eibi:refreshError', { error: err?.message || String(err) });
        });
      }
    } catch (err) {
      eventBus.emit('eibi:refreshError', { error: err?.message || String(err) });
      throw err;
    }
  }

  getAll() {
    return this.stations;
  }

  // The stations for a reader that must never cause a download (the search
  // palette, on any page): what is in memory, else what IndexedDB already
  // holds, else nothing. Unlike init() it never starts a refresh.
  async peek() {
    if (this.initialized || this.stations.length) return this.stations;
    try {
      await this._openDb();
      return await this._readAllStations();
    } catch {
      return [];
    }
  }

  getMeta() {
    return this.meta;
  }

  // The meta (when the schedule was fetched, its publish date) for the same
  // never-download readers as peek(): memory, else IndexedDB, else null.
  async peekMeta() {
    if (this.meta) return this.meta;
    try {
      await this._openDb();
      return await this._readMeta();
    } catch {
      return null;
    }
  }

  _needsRefreshReason() {
    if (!this.meta || !this.stations.length) return 'no-data';
    const currentSeason = computeSeason(new Date());
    if (this.meta.season !== currentSeason) return 'season-change';
    if (Date.now() - (this.meta.lastFetchedAt || 0) > TTL_MS) return 'ttl';
    return null;
  }

  refresh(opts = {}) {
    if (this.refreshInFlight) return this.refreshInFlight;
    this.refreshInFlight = this._doRefresh(opts).finally(() => {
      this.refreshInFlight = null;
    });
    return this.refreshInFlight;
  }

  async _doRefresh({ force = false, reason = 'manual' } = {}) {
    eventBus.emit('eibi:refreshStart', { reason });
    eventBus.emit('eibi:refreshProgress', { phase: 'download', pct: 0 });

    const headers = {};
    if (!force && this.meta) {
      if (this.meta.lastModified) headers['If-Modified-Since'] = this.meta.lastModified;
      if (this.meta.etag) headers['If-None-Match'] = this.meta.etag;
    }

    let res;
    try {
      res = await fetch(PROXY_URL, { headers, cache: 'no-store' });
    } catch (err) {
      eventBus.emit('eibi:refreshError', { error: err?.message || t('eibi.errors.networkError') });
      throw err;
    }

    if (res.status === 304) {
      const newMeta = { ...(this.meta || {}), key: META_KEY, lastFetchedAt: Date.now() };
      await this._writeMeta(newMeta);
      this.meta = newMeta;
      eventBus.emit('eibi:refreshDone', { count: this.stations.length, meta: this.meta, unchanged: true });
      return;
    }

    if (!res.ok) {
      const err = new Error(t('eibi.errors.proxyError', { status: res.status }));
      eventBus.emit('eibi:refreshError', { error: err.message });
      throw err;
    }

    const text = await res.text();
    const lastModified = res.headers.get('last-modified') || null;
    const etag = res.headers.get('etag') || null;

    eventBus.emit('eibi:refreshProgress', { phase: 'parse', pct: 0 });
    // Yield to the event loop so the progress paint lands before the parse
    // hogs the main thread for ~30-50ms.
    await new Promise(r => setTimeout(r, 0));
    const { records, publishDate } = parseText(text);

    if (records.length === 0) {
      const err = new Error(t('eibi.errors.noRecordsParsed'));
      eventBus.emit('eibi:refreshError', { error: err.message });
      throw err;
    }

    eventBus.emit('eibi:refreshProgress', { phase: 'store', pct: 0 });
    await this._writeStations(records);

    const newMeta = {
      key: META_KEY,
      lastFetchedAt: Date.now(),
      lastModified,
      etag,
      publishDate,
      season: computeSeason(new Date()),
      recordCount: records.length,
      schemaVersion: 3,
    };
    await this._writeMeta(newMeta);

    this.stations = records;
    this.meta = newMeta;
    eventBus.emit('eibi:refreshDone', { count: records.length, meta: newMeta, unchanged: false });
  }

  async _readMeta() {
    const tx = (await this._openDb()).transaction(STORE_META, 'readonly');
    const result = await reqDone(tx.objectStore(STORE_META).get(META_KEY));
    return result || null;
  }

  async _writeMeta(meta) {
    const tx = (await this._openDb()).transaction(STORE_META, 'readwrite');
    tx.objectStore(STORE_META).put(meta);
    await txDone(tx);
  }

  async _readAllStations() {
    const tx = (await this._openDb()).transaction(STORE_STATIONS, 'readonly');
    const result = await reqDone(tx.objectStore(STORE_STATIONS).getAll());
    return result || [];
  }

  async _writeStations(records) {
    const tx = (await this._openDb()).transaction(STORE_STATIONS, 'readwrite');
    const store = tx.objectStore(STORE_STATIONS);
    store.clear();
    for (let i = 0; i < records.length; i++) {
      store.put(records[i]);
      if ((i + 1) % 2000 === 0) {
        eventBus.emit('eibi:refreshProgress', { phase: 'store', pct: (i + 1) / records.length });
      }
    }
    await txDone(tx);
  }
}

const eibiService = new EibiService();
export default eibiService;
