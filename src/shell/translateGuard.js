// App code (not a port).
//
// Keeps React alive under a page translator. Chrome's and Edge's translators
// replace text nodes with <font> elements (or move them into one); React still
// holds the old node and its next removeChild/insertBefore on it throws
// NotFoundError, which unmounts the page into the error view. Production saw
// this on the firmware installer, the controller and /remote.
//
// Only those two shapes are tolerated: a node that has left the tree, or one
// that now sits deeper inside the parent React names. Anything else still
// throws, so a real bug is not hidden. Turning translation off (translate="no")
// would also stop the crash, but leave people who need it with English.

let installed = null;

// Each tolerated call is counted, so the error report can tell that the guard
// ran (src/reporting/ClientErrorListener.js sends one app_error per kind per
// page, after analytics consent). This module imports nothing and sends
// nothing. A count is not proof of a translator: extensions that move nodes
// (Grammarly, Dark Reader, password managers) are absorbed the same way.
export const GUARD_CODES = Object.freeze(['removeChild', 'insertBefore']);
const hits = { removeChild: 0, insertBefore: 0 };
let listeners = [];

function hit(code) {
  hits[code] += 1;
  for (let i = 0; i < listeners.length; i += 1) {
    try {
      listeners[i](code);
    } catch {
      /* a listener must never break the DOM call it watched */
    }
  }
}

/** How many calls of that kind the guard has absorbed in this page. */
export const guardHits = code => hits[code] ?? 0;

/** Calls `listener(code)` on every absorbed call; returns the unsubscribe. */
export function subscribeGuardHits(listener) {
  listeners = [...listeners, listener];
  return () => {
    listeners = listeners.filter(l => l !== listener);
  };
}

function childOf(parent, node) {
  let current = node;
  while (current && current.parentNode !== parent) current = current.parentNode;
  return current;
}

/** Patches Node.prototype once; returns a function that undoes it (tests). */
export function installTranslateGuard() {
  if (typeof Node !== 'function') return () => {};
  if (installed) return () => {};

  const { removeChild, insertBefore } = Node.prototype;

  Node.prototype.removeChild = function guardedRemoveChild(child) {
    if (child?.parentNode !== this) {
      if (child && !child.parentNode) {
        hit('removeChild');
        return child;
      }
      const wrapper = child && childOf(this, child);
      if (wrapper) {
        hit('removeChild');
        return removeChild.call(child.parentNode, child);
      }
    }
    return removeChild.call(this, child);
  };

  Node.prototype.insertBefore = function guardedInsertBefore(node, reference) {
    if (reference && reference.parentNode !== this) {
      if (!reference.parentNode) {
        hit('insertBefore');
        return insertBefore.call(this, node, null);
      }
      const wrapper = childOf(this, reference);
      if (wrapper) {
        hit('insertBefore');
        return insertBefore.call(this, node, wrapper);
      }
    }
    return insertBefore.call(this, node, reference);
  };

  installed = { removeChild, insertBefore };
  return () => {
    if (!installed) return;
    Node.prototype.removeChild = installed.removeChild;
    Node.prototype.insertBefore = installed.insertBefore;
    installed = null;
  };
}
