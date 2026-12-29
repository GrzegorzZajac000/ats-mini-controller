// The guest page's connection phases as a pure reducer.
// The session (guestSession.js) owns the
// timers and the network; this file owns the RULES: which failure retries by
// itself, how often, for how long the host may be away, and which screen
// follows. No timers, no I/O: `now` arrives with the events.
//
// Phases:
//   invalid      the link has no valid room id (nothing else is possible)
//   password     the form; `error` may hold a wrong-password message
//   connecting   a join attempt runs; `step` is server | password | radio
//   waitingHost  the host is away (grace period); retries every 5 s
//   listening    connected
//   reconnecting connection lost; up to MAX_ATTEMPTS automatic re-joins
//   error        a screen with "Try again": full | version | failed | server
//   ended        the DO says the room is gone, before we ever listened
//   stopped      the host stopped sharing while we listened (or had listened)
//   kicked       the host disconnected us
import { HOST_GRACE_MS } from '../protocol.js';

export const MAX_ATTEMPTS = 3;
export const HOST_RETRY_MS = 5000;
/** The DO's grace alarm can fire a little late; keep asking a bit longer. */
export const HOST_WAIT_MS = HOST_GRACE_MS + 15000;
export const BACKOFF_MS = [1000, 2000, 4000];
/**
 * `busy` and `rate` (the room is full of joins right now, e.g. a herd of
 * guests re-joining after the host's page reloaded) do not use up attempts:
 * they are retried for as long as an away host is, each wait capped at
 * MAX_WAIT_S, then the guest sees the error screen.
 */
export const BUSY_WAIT_MS = HOST_WAIT_MS;
/** Wait after a busy refusal that names no wait of its own. */
export const BUSY_RETRY_MS = HOST_RETRY_MS;

/** Failures that retry by themselves while attempts remain. */
const TRANSIENT = new Set(['dropped', 'timeout', 'server']);

export function initialGuestState(roomIdValid) {
  return {
    phase: roomIdValid ? 'password' : 'invalid',
    step: null,
    error: null,
    attempt: 0,
    retryAt: null,
    hostAwaySince: null,
    busySince: null,
    connectedOnce: false,
    // A connection was made and then lost: failed attempts keep retrying
    // (through waitingHost too), unlike on a first join.
    rejoining: false,
  };
}

/** Longest wait taken from a server or host `retryAfter` (the frame parser allows up to an hour). */
const MAX_WAIT_S = 60;
/** Phases where an attempt is in flight or scheduled: the only ones attempt events apply to. */
const ATTEMPT_PHASES = new Set(['connecting', 'waitingHost', 'reconnecting']);
/** Phases `stopped` / `kicked` can arrive in. */
const LIVE = new Set(['connecting', 'waitingHost', 'listening', 'reconnecting']);

const terminal = (state, phase, error = null) => ({ ...state, phase, step: null, error, retryAt: null, hostAwaySince: null, busySince: null, rejoining: false });

export function reduceGuest(state, event) {
  if (state.phase === 'invalid' || !event) return state;
  // Terminal phases (error, ended, stopped, kicked) and the form only leave
  // through connect / cancel / disconnect: a late event from an aborted
  // attempt or a closing link must not revive them or schedule a re-join.
  const inAttempt = ATTEMPT_PHASES.has(state.phase);
  switch (event.type) {
    case 'connect':
      return { ...state, phase: 'connecting', step: null, error: null, attempt: 0, retryAt: null, hostAwaySince: null, busySince: null, rejoining: false };
    case 'attemptStart':
      if (!inAttempt) return state;
      return { ...state, attempt: state.attempt + 1, step: 'server', retryAt: null };
    case 'step':
      if (!inAttempt) return state;
      return { ...state, step: event.step };
    case 'connected':
      if (!inAttempt) return state;
      return { ...state, phase: 'listening', step: null, error: null, attempt: 0, retryAt: null, hostAwaySince: null, busySince: null, rejoining: false, connectedOnce: true };
    case 'lost':
      return state.phase === 'listening' ? { ...state, phase: 'reconnecting', step: null, attempt: 0, retryAt: event.now, rejoining: true, busySince: null } : state;
    case 'attemptFailed':
      return inAttempt ? failed(state, event) : state;
    case 'stopped':
      return LIVE.has(state.phase) ? terminal(state, 'stopped') : state;
    case 'kicked':
      return LIVE.has(state.phase) ? terminal(state, 'kicked') : state;
    case 'cancel':
    case 'disconnect':
      return terminal({ ...state, attempt: 0 }, 'password');
    default:
      return state;
  }
}

function failed(state, { kind, retryAfter: rawRetryAfter, now }) {
  const retryAfter = rawRetryAfter ? Math.min(rawRetryAfter, MAX_WAIT_S) : rawRetryAfter;
  const ended = () => terminal(state, state.connectedOnce ? 'stopped' : 'ended');
  switch (kind) {
    case 'password':
      return terminal(state, 'password', { kind: 'password', retryAt: retryAfter ? now + retryAfter * 1000 : null, seconds: retryAfter || null });
    case 'protocol':
      return terminal(state, 'error', { kind: 'version' });
    case 'full':
      return terminal(state, 'error', { kind: 'full' });
    case 'ended':
      return ended();
    case 'hostOffline': {
      const since = state.hostAwaySince ?? now;
      if (now - since >= HOST_WAIT_MS) return ended();
      return { ...state, phase: 'waitingHost', step: null, attempt: 0, hostAwaySince: since, retryAt: now + HOST_RETRY_MS };
    }
    case 'busy':
    case 'rate': {
      const since = state.busySince ?? now;
      if (now - since >= BUSY_WAIT_MS) return terminal(state, 'error', { kind: 'busy' });
      return { ...state, step: null, attempt: 0, busySince: since, retryAt: now + (retryAfter ? retryAfter * 1000 : BUSY_RETRY_MS) };
    }
    default: {
      const retryable = TRANSIENT.has(kind) || (kind === 'failed' && state.rejoining);
      if (retryable && state.attempt < MAX_ATTEMPTS) {
        const wait = retryAfter ? retryAfter * 1000 : BACKOFF_MS[Math.min(BACKOFF_MS.length - 1, Math.max(0, state.attempt - 1))];
        return { ...state, step: null, retryAt: now + wait };
      }
      return terminal(state, 'error', { kind: kind === 'server' ? 'server' : 'failed' });
    }
  }
}
