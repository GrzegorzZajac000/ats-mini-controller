// An in-memory Web Locks LockManager (navigator.locks) for jsdom, which has
// none. Only what src/services/portLock.js uses: request(name, { mode },
// callback) and query(). Shared locks are granted at once (asynchronously, as
// the spec has it) and held until the callback's promise settles; query()
// answers { held, pending } with the held locks.
//
// Two pages are two module instances of portLock.js (vi.resetModules), each
// with its own page id, over one fake. `hang: true` makes query() never
// answer; `fail: true` makes it reject.

export function createFakeLocks({ hang = false, fail = false } = {}) {
  const held = [];
  const manager = {
    request(name, options, callback) {
      const cb = typeof options === 'function' ? options : callback;
      const mode = typeof options === 'object' && options?.mode ? options.mode : 'exclusive';
      return new Promise((resolve, reject) => {
        queueMicrotask(() => {
          const lock = { name, mode };
          held.push(lock);
          Promise.resolve()
            .then(() => cb(lock))
            .then(resolve, reject)
            .finally(() => {
              const at = held.indexOf(lock);
              if (at >= 0) held.splice(at, 1);
            });
        });
      });
    },
    query() {
      if (fail) return Promise.reject(new DOMException('query failed', 'InvalidStateError'));
      if (hang) return new Promise(() => {});
      return Promise.resolve({ held: held.map(lock => ({ ...lock, clientId: 'fake' })), pending: [] });
    },
  };
  return { manager, held };
}
