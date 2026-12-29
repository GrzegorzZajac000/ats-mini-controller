'use client';

import eventBus from '@/class/EventBus';
import config from '@/const/config';

// Own database, separate from `ats-mini` (EibiService) and
// `ats-mini-favorites` (FavoritesService) — sharing a database would couple the
// version counters, forcing every service through the others' upgrade paths.
const DB_NAME = 'ats-mini-logbook';
const DB_VERSION = 1;
const STORE = 'entries';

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
        const store = db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
        store.createIndex('utc', 'utc', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open logbook DB'));
    // Another tab holding an older-schema connection would otherwise hang this
    // request silently until that tab closes.
    req.onblocked = () => reject(new Error('Logbook database upgrade blocked by another tab'));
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
 * Local SWL logbook entries persisted in IndexedDB. Owns the log of received
 * stations (frequency, mode, signal, station/grid, share state). Mirrors
 * FavoritesService's single-flight init() (dev StrictMode mounts hooks twice)
 * and in-memory cache for synchronous reads via getAll(); opens its own
 * database rather than sharing one with EibiService or FavoritesService (see
 * the DB_NAME comment above).
 */
class LogbookService {
  constructor() {
    this.db = null;
    this.entries = [];
    this.initialized = false;
    this.initPromise = null;
    // Keys ("freqHz|mode") for adds currently mid-write. The duplicate check
    // in add() reads this.entries, which isn't updated until after the
    // awaited IndexedDB write — without this in-flight guard, two quick
    // "Log it" presses for the same signal both pass the check and both
    // persist before either finishes.
    this.pendingKeys = new Set();
    // Bumped by clear(). An add() that started before a clear and settles
    // after it must not resurrect its row in memory (nor leave it on disk) —
    // see the generation check in add().
    this.generation = 0;
  }

  // Single-flight, mirroring FavoritesService: dev StrictMode mounts hooks
  // twice and two concurrent init() calls would race openDB/getAll.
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
    // NOT sorted here. `this.entries` carries NO order guarantee, by design,
    // and every consumer that needs one establishes it for itself: getAll()
    // returns a freshly sorted copy, _emit() publishes that copy, and add()'s
    // FIFO cap sorts by `utc` explicitly rather than trusting array position.
    // A sort here would be a fourth, redundant one that reads like the
    // invariant the other three exist because the code does NOT have.
    this.entries = (await reqDone(tx.objectStore(STORE).getAll())) || [];
    this.initialized = true;
    this._emit();
  }

  getAll() {
    // Defensive, freshly sorted copy: sorting on every read (rather than
    // relying on insertion order staying "newest first") mirrors
    // FavoritesService, and handing out a copy stops a consumer that
    // sort()s or push()es the result from corrupting the internal cache.
    return [...this.entries].sort((a, b) => b.utc - a.utc);
  }

  async add(entry) {
    const key = `${entry.freqHz}|${entry.mode}`;
    // Symmetric window: an existing entry within dupWindowMs on either side
    // (not just earlier) counts as the same reception.
    const duplicate =
      this.pendingKeys.has(key) ||
      this.entries.some(
        e =>
          e.freqHz === entry.freqHz &&
          e.mode === entry.mode &&
          Math.abs(e.utc - entry.utc) <= config.logbook.dupWindowMs
      );
    if (duplicate) return { added: false, reason: 'duplicate' };

    // Claim the key synchronously, before any await, so a second call that
    // arrives while this write is still in flight sees it above and bails
    // out as a duplicate instead of racing the same write. The generation is
    // captured in the same synchronous window, so a clear() landing anywhere
    // after this line is detected below.
    this.pendingKeys.add(key);
    const generation = this.generation;
    try {
      if (!this.db) await this.init();
      const tx = this.db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const id = await reqDone(store.add({ ...entry }));

      // FIFO cap: drop the oldest rows (by utc, not array position, so this
      // stays correct even if this.entries' order ever drifts) in the same
      // transaction so the store and the in-memory list never disagree.
      const byNewestFirst = [...this.entries].sort((a, b) => b.utc - a.utc);
      const overflow = byNewestFirst.length + 1 - config.logbook.maxEntries;
      const dropped = overflow > 0 ? byNewestFirst.slice(-overflow) : [];
      for (const old of dropped) store.delete(old.id);
      await txDone(tx);

      // A clear() ran while this write was in flight: the user emptied the
      // log, and this entry must stay gone rather than be resurrected in
      // memory. Which store the row survived in depends on transaction
      // order (readwrite transactions on one store commit in creation
      // order): a clear whose transaction was created AFTER this one wiped
      // the new row already; one created BEFORE it committed first, leaving
      // the row on disk — so it is deleted here, best-effort via _write,
      // matching the service's degradation rule (worst case: the row
      // reappears on reload).
      if (this.generation !== generation) {
        // _write never rejects (it swallows internally), so no .catch here.
        this._write(store2 => store2.delete(id));
        return { added: false, reason: 'cleared' };
      }

      const droppedIds = new Set(dropped.map(e => e.id));
      this.entries = [{ ...entry, id }, ...this.entries.filter(e => !droppedIds.has(e.id))];
      this._emit();
      // `id` is returned so the caller can patch this row later — the community
      // -feed publish runs detached from this write and reports its outcome
      // through setShareState(id, ...) once the request settles.
      return { added: true, id };
    } finally {
      this.pendingKeys.delete(key);
    }
  }

  /**
   * Record how the community-feed publish went for one entry:
   * `{ shared, skipReason }` from heardPublish.js. Called after the POST
   * settles, which is always after add() has already returned.
   *
   * A no-op when the entry is gone — deleting or clearing the log while a
   * publish is in flight is ordinary, and the row must not come back.
   *
   * Note what this cannot do: the entry is already in the public feed by the
   * time `shared: true` is written here, and nothing in this app can withdraw
   * it. This flag records what happened; it does not control it.
   */
  async setShareState(id, { shared, skipReason }) {
    const current = this.entries.find(e => e.id === id);
    if (!current) return;
    const updated = { ...current, shared, skipReason };
    this.entries = this.entries.map(e => (e.id === id ? updated : e));
    this._emit();
    await this._write(store => store.put(updated));
  }

  /**
   * Replace one entry's free-text note. Same optimistic shape as
   * setShareState: memory and subscribers first, IndexedDB via _write.
   * A no-op when the entry is gone (deleted while the note editor was open).
   */
  async setNotes(id, notes) {
    const current = this.entries.find(e => e.id === id);
    if (!current) return;
    const updated = { ...current, notes };
    this.entries = this.entries.map(e => (e.id === id ? updated : e));
    this._emit();
    await this._write(store => store.put(updated));
  }

  async remove(id) {
    if (!this.entries.some(e => e.id === id)) return;
    this.entries = this.entries.filter(e => e.id !== id);
    this._emit();
    await this._write(store => store.delete(id));
  }

  async clear() {
    // Invalidates any add() still mid-write — see the generation check there.
    this.generation++;
    this.entries = [];
    this._emit();
    await this._write(store => store.clear());
  }

  // Optimistic in-memory update happens first (the UI must not lag on IDB),
  // so a failed write here can't be surfaced to the caller after the fact.
  // A failed delete/clear degrades to the entry reappearing on the next
  // reload (memory said gone, disk still has it) — preferable to an
  // unhandled rejection from an action the UI already showed as complete.
  async _write(fn) {
    try {
      if (!this.db) await this.init();
      const tx = this.db.transaction(STORE, 'readwrite');
      fn(tx.objectStore(STORE));
      await txDone(tx);
    } catch {
      // See comment above: intentionally swallowed.
    }
  }

  _emit() {
    eventBus.emit('logbook:changed', this.getAll());
  }
}

const logbookService = new LogbookService();
export default logbookService;
