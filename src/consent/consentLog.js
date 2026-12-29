// Client half of the consent log (proof of consent, GDPR art. 7(1)); the
// server half is src/app/api/consent/route.js.
//
// A change is queued in localStorage BEFORE it is sent and leaves the queue
// only when the server has dealt with it, so a request lost to a closed tab or
// a dropped connection goes out at the next start (flushConsentQueue). The
// choice itself never waits for any of this. The first refusal is never sent
// at all: saveChoice reports no action for it, and the law asks to prove
// consent, not refusal.
//
// ORDER IS THE POINT. The server stamps created_at on arrival and the newest
// row of a consent_id is that browser's current choice, so a grant delivered
// after a withdrawal would turn a withdrawn consent into a current one for
// good. Nothing overtakes the head of the queue: one drain per page, one per
// browser while it holds the Web Lock, and it stops at the first entry the
// server did not deal with.
//
// Nothing here may read or send anything but the eight fields of the body.

export const QUEUE_KEY = 'ats-mini-consent-queue';
const ENDPOINT = '/api/consent';
// A browser that is offline for good must not grow this without end.
const MAX_QUEUE = 20;
const LOCK = 'ats-mini-consent-queue';

// The commit this page was built from (next.config.mjs), "dev" when unknown.
export const BUILD_ID = process.env.NEXT_PUBLIC_BUILD_ID || 'dev';

// Held only while storage refuses writes, so it is newer than what storage has.
let memoryQueue = null;

function readQueue() {
  if (memoryQueue) return memoryQueue;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(QUEUE_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(item => item && typeof item.qid === 'string' && item.body) : [];
  } catch {
    return [];
  }
}

function writeQueue(queue) {
  const kept = queue.slice(-MAX_QUEUE);
  try {
    if (kept.length === 0) window.localStorage.removeItem(QUEUE_KEY);
    else window.localStorage.setItem(QUEUE_KEY, JSON.stringify(kept));
    memoryQueue = null;
  } catch {
    // Storage blocked: this page still delivers; the next visit cannot retry.
    memoryQueue = kept;
  }
}

/** How many entries still wait to be delivered (the dialog shows the consent ID once none do). */
export const pendingConsentLogs = () => readQueue().length;

export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  // crypto.subtle exists only in a secure context; the hash library does not care.
  const digest = globalThis.crypto?.subtle
    ? new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes))
    : (await import('@noble/hashes/sha2.js')).sha256(bytes);
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

// true: delivered, or refused for good (resending the same body cannot help).
// false: try again at the next start.
async function deliver(body) {
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      keepalive: true,
    });
    if (res.ok) return true;
    return res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
  } catch {
    return false;
  }
}

function dequeue(qid) {
  writeQueue(readQueue().filter(item => item.qid !== qid));
}

// Reads the queue anew each round, so it also takes what another tab or a
// later change has added meanwhile.
async function drainInOrder() {
  for (let head = readQueue()[0]; head; head = readQueue()[0]) {
    if (!(await deliver(head.body))) return;
    dequeue(head.qid);
  }
}

// A lock that cannot be taken (no API, or refused) must not lose the log; only
// a second tab could then send an entry twice, which the log can live with.
async function withQueueLock(work) {
  if (!navigator.locks?.request) return work();
  let started = false;
  try {
    return await navigator.locks.request(LOCK, () => {
      started = true;
      return work();
    });
  } catch (error) {
    if (started) throw error;
    return work();
  }
}

let draining = null;
let drainAgain = false;

function drain() {
  if (draining) {
    // The running drain may have looked at the queue for the last time already.
    drainAgain = true;
    return draining;
  }
  draining = withQueueLock(drainInOrder).catch(() => {}).then(() => {
    draining = null;
    if (!drainAgain) return undefined;
    drainAgain = false;
    return drain();
  });
  return draining;
}

// Hashing takes an unknown time: this keeps entries in the order they were made.
let enqueueing = Promise.resolve();

/**
 * Records a change. `state` is what saveChoice / allowNewVendors returned,
 * `text` the consent text the person saw (only its hash leaves the browser).
 * Returns when the queue has been tried once; callers do not wait for it.
 */
export function sendConsentLog({ action, source, state, locale, text }) {
  if (!action || !state?.consentId) return Promise.resolve();
  const enqueued = enqueueing.then(async () => {
    const body = {
      consent_id: state.consentId,
      version: state.version,
      locale,
      action,
      source,
      analytics: state.analytics,
      build: BUILD_ID,
      text_sha256: await sha256Hex(text ?? ''),
    };
    // Only tells queue entries apart, so it needs no secure context or randomness.
    const qid = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
    writeQueue([...readQueue(), { qid, body }]);
  });
  enqueueing = enqueued.catch(() => {});
  return enqueued.then(drain);
}

/** At start: sends what an earlier visit could not. */
export function flushConsentQueue() {
  return drain();
}
