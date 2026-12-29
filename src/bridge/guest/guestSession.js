// The guest page's session: one store React reads through
// useSyncExternalStore. It runs join attempts (joinRoom), applies the
// reducer's retry rules (guestState), keeps the listener model from the two
// DataChannels, sends intents, watches the link for a network change or a
// failure, and drives the <audio> elements.
//
// The password lives only in this closure, for re-joining; it is never in
// the snapshot, never stored.
import { validateHostCtl, validateState } from '../messages.js';
import { isRoomId } from '../protocol.js';
import { sendJson } from '../rtc.js';
import { readSdpPayload } from './frames.js';
import { initialGuestState, reduceGuest } from './guestState.js';
import { createIntents, refusalKey } from './intents.js';
import { joinRoom } from './joinRoom.js';
import { readLinkStats, restartIceOverCtl, watchLink } from './link.js';
import { applyCtl, applyState, initialListener, leaseOf } from './listenerModel.js';
import { createMediaSession, createWakeLock, pauseAudio, probeVolume, resumeAudio, startStream, stopAudio, unlockAudio } from './playback.js';
import { JoinError } from './signal.js';

export const STATS_INTERVAL_MS = 2000;
/** How long a command's outcome is awaited in the state stream before giving up the announcement. */
export const ANNOUNCE_WAIT_MS = 3000;
/** Each scheduled retry waits up to this much longer, so guests that lost the link together do not re-join together. */
export const RETRY_JITTER_MS = 1000;
/** Re-join this long before the guest's own TURN credentials expire, if it relays through them. */
export const OWN_TURN_MARGIN_MS = 10 * 60 * 1000;
export const REANSWER_TIMEOUT_MS = 15000;

const RETRY_PHASES = new Set(['connecting', 'reconnecting', 'waitingHost']);
const LIVE_PHASES = new Set(['connecting', 'reconnecting', 'waitingHost', 'listening']);

/** The status field a command changes; its new value is announced. */
export const COMMAND_FIELDS = Object.freeze({
  left: 'frequencyHz', right: 'frequencyHz',
  nextBand: 'bandName', previousBand: 'bandName',
  nextMode: 'mode', previousMode: 'mode',
  nextStep: 'stepIdx', previousStep: 'stepIdx',
  nextBandwidth: 'bandwidthIdx', previousBandwidth: 'bandwidthIdx',
  agcUp: 'agcIdx', agcDown: 'agcIdx',
});

/**
 * deps (tests and the e2e suite): join, joinDeps, now, random (retry jitter), win,
 * nav, doc, MediaMetadataImpl.
 */
export function createGuestSession({ roomId, deps = {} }) {
  const {
    join = joinRoom,
    joinDeps,
    now = Date.now,
    random = Math.random,
    win = globalThis.window,
    nav = globalThis.navigator,
    doc = globalThis.document,
    MediaMetadataImpl,
  } = deps;

  let password = null;
  let media = null; // { audio, keepAlive }
  let link = null;
  let intents = null;
  let abort = null;
  let unwatch = null;
  let retryTimer = null;
  let offlineWait = null; // the `online` listener of an attempt waiting for the network
  let keepWanted = false;
  let statsTimer = null;
  let turnTimer = null;
  let commandWatch = null; // { field, before, timer }
  let pendingReanswer = null;
  let restarting = false;
  let installing = false;
  let lostOnInstall = false;
  let lastStats = null;
  let mediaSession = null;
  let seq = 0;
  const wake = createWakeLock({ nav, doc });
  const subscribers = new Set();

  let snapshot = {
    ...initialGuestState(isRoomId(roomId)),
    listener: initialListener(),
    guestId: null,
    stats: { path: null, delayMs: null },
    playback: { playing: false, needsTap: false, volume: 1, volumeSupported: true },
    keepScreenOn: false,
    wakeLockSupported: wake.supported,
    announcement: null, // { seq, key, ...values }
    refusal: null, // { seq, group, key, number }
  };

  const notify = () => { for (const fn of subscribers) fn(); };
  const set = patch => {
    // Nothing changed (every patched value is the same reference): no new snapshot, no render.
    if (Object.keys(patch).every(key => Object.is(snapshot[key], patch[key]))) return;
    snapshot = { ...snapshot, ...patch };
    notify();
  };
  const setPlayback = patch => {
    if (Object.keys(patch).every(key => Object.is(snapshot.playback[key], patch[key]))) return;
    set({ playback: { ...snapshot.playback, ...patch } });
  };
  const dispatch = event => {
    const next = reduceGuest(snapshot, event);
    if (next !== snapshot) { snapshot = next; notify(); }
  };
  const announce = values => set({ announcement: { seq: ++seq, ...values } });

  // ── media ──
  /** needsTap: the browser refused to play without a gesture ("Tap to start the sound"). */
  function setPlaying(playing, needsTap = !playing) {
    setPlayback({ playing, needsTap });
    mediaSession?.setPlaying(playing);
  }

  async function attachStream(stream) {
    if (!media) return;
    const playing = await startStream(media.audio, stream);
    // The session ended (or the stream was replaced) while play() was pending.
    if (!media || media.audio.srcObject !== stream) return;
    setPlaying(playing);
  }

  function stopMedia() {
    if (media) stopAudio(media);
    mediaSession?.dispose();
    mediaSession = null;
    setPlaying(false, false);
    // The screen no longer needs to stay on: a terminal transition only
    // (a re-join keeps it).
    keepWanted = false;
    wake.set(false);
    set({ keepScreenOn: false });
  }

  // ── link ──
  function sendCtl(msg) {
    // sendJson refuses a frame over 16 KB (the host counts it as invalid);
    // createIntents then settles that intent as a refusal.
    return sendJson(link?.channels.ctl, msg);
  }

  function dropLink() {
    unwatch?.();
    unwatch = null;
    clearInterval(statsTimer);
    clearTimeout(turnTimer);
    clearTimeout(commandWatch?.timer);
    commandWatch = null;
    pendingReanswer?.(null);
    restarting = false;
    intents?.cancelAll();
    intents = null;
    link?.pc.close();
    link = null;
    lastStats = null;
  }

  /** → false when the link ended while it was being taken over (a replayed `stopping`). */
  function adopt(joined) {
    link = joined;
    const { pc, channels } = joined;
    set({ guestId: joined.guestId, listener: initialListener(), refusal: null, stats: { path: null, delayMs: null } });
    intents = createIntents({ send: sendCtl });
    // Messages that arrived between a channel opening and this hand-over
    // (the host sends `session` the moment `ctl` opens) were kept by joinRoom.
    const early = joined.takeEarly();
    channels.ctl.addEventListener('message', event => onCtl(event.data));
    channels.state.addEventListener('message', event => onState(event.data));
    early.ctl.forEach(onCtl);
    early.state.forEach(onState);
    if (link !== joined) return false;
    // watchLink reports a link that is already dead synchronously, before it
    // returns its disposer and before the phase is `listening`: note it and
    // let attempt() re-join once `connected` has been dispatched.
    installing = true;
    unwatch = watchLink({ pc, channels, win, nav, now, onLost: () => { if (installing) lostOnInstall = true; else lose(); } });
    installing = false;
    statsTimer = setInterval(sampleStats, STATS_INTERVAL_MS);
    sampleStats();
    if (joined.ownTurn) {
      turnTimer = setTimeout(() => { if (lastStats?.ownRelay) lose(); }, Math.max(0, joined.ownTurn.expiresAt - OWN_TURN_MARGIN_MS - now()));
    }
    return true;
  }

  async function sampleStats() {
    const pc = link?.pc;
    if (!pc) return;
    const stats = await readLinkStats(pc, lastStats);
    if (!stats || link?.pc !== pc) return;
    lastStats = stats;
    // A path that moved to the guest's own relay after the expiry timer last
    // looked is renewed here, while there is still the margin.
    if (stats.ownRelay && link.ownTurn && now() >= link.ownTurn.expiresAt - OWN_TURN_MARGIN_MS) { lose(); return; }
    if (stats.path !== snapshot.stats.path || stats.delayMs !== snapshot.stats.delayMs) set({ stats: { path: stats.path, delayMs: stats.delayMs } });
  }

  function onCtl(raw) {
    const checked = validateHostCtl(raw);
    if (!checked.ok) return;
    const { model, events } = applyCtl(snapshot.listener, checked.msg);
    if (model !== snapshot.listener) set({ listener: model });
    for (const event of events) {
      if (event.type === 'result') intents?.handleResult(event.msg);
      else if (event.type === 'reanswer') pendingReanswer?.(readSdpPayload(event.msg));
      else if (event.type === 'notice') announce({ key: 'notice', kind: event.kind });
      else if (event.type === 'iceRestart') restartIce();
      else if (event.type === 'stopped' || event.type === 'kicked') end(event.type);
    }
  }

  function onState(raw) {
    const checked = validateState(raw);
    if (!checked.ok) return;
    const listener = applyState(snapshot.listener, checked.msg);
    if (listener === snapshot.listener) return;
    set({ listener });
    if (commandWatch && listener.state[commandWatch.field] !== commandWatch.before) {
      const { field } = commandWatch;
      clearTimeout(commandWatch.timer);
      commandWatch = null;
      // An encoder step (left/right) is a hidden 'changed' like the other presses: the stepper shows the
      // frequency, a toast per press would pile up. The Tune button keeps its 'tuned' toast (tune()).
      announce({ key: 'changed', field, value: listener.state[field], ...(field === 'frequencyHz' ? { mode: listener.state.mode } : {}) });
    }
  }

  async function restartIce() {
    if (!link || restarting) return;
    const mine = link;
    restarting = true;
    const nextReanswer = () => new Promise(resolve => {
      const timer = setTimeout(() => { pendingReanswer = null; resolve(null); }, REANSWER_TIMEOUT_MS);
      pendingReanswer = answer => { clearTimeout(timer); pendingReanswer = null; resolve(answer); };
    });
    // A failed restart leaves the old path playing; if it then dies, the
    // watcher re-joins through the server.
    try {
      await restartIceOverCtl({ pc: link.pc, send: sendCtl, nextReanswer, keys: link.keys, transcript: link.transcript });
    } finally {
      // Per link: a restart that outlives its link must not clear a newer one's guard.
      if (link === mine) restarting = false;
    }
  }

  // ── attempts ──
  async function attempt() {
    clearRetry();
    // Belt: a retry timer that survived the end of the session never joins.
    if (!RETRY_PHASES.has(snapshot.phase)) return;
    // Offline: no attempt (it would only burn one of the three); the browser
    // says when the network is back, and the attempt counter is untouched.
    if (nav?.onLine === false) { waitForNetwork(); return; }
    dispatch({ type: 'attemptStart' });
    const mine = new AbortController();
    abort = mine;
    try {
      const joined = await join({
        roomId,
        password,
        signal: mine.signal,
        onStep: step => { if (abort === mine) dispatch({ type: 'step', step }); },
        onTrack: stream => { if (abort === mine) attachStream(stream); },
        deps: joinDeps,
      });
      if (abort !== mine) { joined.pc.close(); return; }
      lostOnInstall = false;
      if (!adopt(joined)) return;
      dispatch({ type: 'connected' });
      if (lostOnInstall) { lostOnInstall = false; lose(); }
    } catch (error) {
      if (abort !== mine) return;
      const kind = error instanceof JoinError ? error.kind : 'failed';
      if (kind === 'cancelled') return;
      dispatch({ type: 'attemptFailed', kind, retryAfter: error?.retryAfter, now: now() });
      scheduleRetry();
    }
  }

  const jitter = () => Math.floor(random() * RETRY_JITTER_MS);

  function stopWaitingForNetwork() {
    if (offlineWait) win?.removeEventListener('online', offlineWait);
    offlineWait = null;
  }

  function waitForNetwork() {
    if (offlineWait) return;
    offlineWait = () => {
      stopWaitingForNetwork();
      clearTimeout(retryTimer);
      retryTimer = setTimeout(attempt, jitter());
    };
    win?.addEventListener('online', offlineWait);
  }

  function clearRetry() {
    clearTimeout(retryTimer);
    stopWaitingForNetwork();
  }

  function scheduleRetry() {
    clearRetry();
    if (RETRY_PHASES.has(snapshot.phase) && snapshot.retryAt !== null) {
      retryTimer = setTimeout(attempt, Math.max(0, snapshot.retryAt - now()) + jitter());
    } else if (!LIVE_PHASES.has(snapshot.phase)) {
      stopMedia();
    }
  }

  function lose() {
    if (snapshot.phase !== 'listening') return;
    dropLink();
    // The stream is dead until the re-join brings a new one (the keep-alive plays on).
    setPlayback({ playing: false, needsTap: false });
    dispatch({ type: 'lost', now: now() });
    scheduleRetry();
  }

  function end(type) {
    abort?.abort();
    abort = null;
    clearRetry();
    dropLink();
    stopMedia();
    dispatch({ type });
  }

  function start() {
    // MUST run synchronously inside the user's click (iOS gesture, Android keep-alive).
    if (media) {
      unlockAudio({ ...media, nav });
      mediaSession ??= createMediaSession({ nav, keepAlive: media.keepAlive, onPlay: play, onPause: pause, MediaMetadataImpl });
    }
    dispatch({ type: 'connect' });
    attempt();
  }

  // ── actions on behalf of the guest ──
  async function act(group, run, onOk) {
    if (!intents) return { ok: false, reason: 'disconnected' };
    set({ refusal: null });
    const outcome = await run(intents);
    if (outcome.ok) onOk?.();
    else {
      const key = refusalKey(outcome.reason);
      if (key) set({ refusal: { seq: ++seq, group, key, number: snapshot.listener.lease.number } });
    }
    return outcome;
  }

  function play() {
    if (!media) return Promise.resolve(false);
    return resumeAudio({ ...media, nav }).then(ok => { setPlaying(ok); return ok; });
  }

  function disconnect() {
    if (leaseOf(snapshot.listener, snapshot.guestId) === 'mine') intents?.release();
    abort?.abort();
    abort = null;
    clearRetry();
    dropLink();
    stopMedia();
    dispatch({ type: 'disconnect' });
  }

  function pause() {
    if (!media) return;
    pauseAudio(media);
    setPlaying(false, false);
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    /** The page's two <audio> elements, once mounted. */
    bindMedia(elements) {
      media = elements;
      setPlayback({ volumeSupported: probeVolume(elements.audio), volume: elements.audio.volume });
    },
    /** Connect with the typed password. Call inside the submit handler. */
    connect(typed) {
      if (snapshot.phase === 'invalid' || LIVE_PHASES.has(snapshot.phase)) return;
      password = typed;
      start();
    },
    /** "Try again" / "Join again": same password, new attempts. Inside the click. */
    retry() {
      if (password === null || snapshot.phase === 'invalid' || LIVE_PHASES.has(snapshot.phase)) return;
      start();
    },
    cancel() {
      abort?.abort();
      abort = null;
      clearRetry();
      dropLink();
      stopMedia();
      dispatch({ type: 'cancel' });
    },
    disconnect,
    play,
    pause,
    setVolume(volume) {
      if (media) media.audio.volume = volume;
      setPlayback({ volume });
    },
    /** → whether the screen lock is held. `keepScreenOn` shows true only once the browser granted it. */
    async setKeepScreenOn(on) {
      keepWanted = on;
      if (!on) set({ keepScreenOn: false });
      const held = await wake.set(on);
      // Withdrawn (or the session ended) while the request was pending: not held.
      const shown = held && keepWanted;
      set({ keepScreenOn: shown });
      return shown;
    },
    /** Lock-screen title; the page formats it (locale) when the frequency changes. */
    setMediaTitle(title, artist) { mediaSession?.setTitle(title, artist); },
    tune(hz, mode) {
      return act('tune', i => i.tune(hz, mode), () => announce({ key: 'tuned', hz, mode: mode ?? snapshot.listener.state?.mode ?? null }));
    },
    command(name) {
      const field = Object.hasOwn(COMMAND_FIELDS, name) ? COMMAND_FIELDS[name] : null;
      const before = field ? snapshot.listener.state?.[field] : undefined;
      return act('steps', i => i.command(name), () => {
        if (!field) return;
        clearTimeout(commandWatch?.timer);
        commandWatch = { field, before, timer: setTimeout(() => { commandWatch = null; }, ANNOUNCE_WAIT_MS) };
      });
    },
    recall(slot) {
      return act('memory', i => i.recall(slot.slotNumber), () => announce({ key: 'recalled', slotNumber: slot.slotNumber, name: slot.name, hz: slot.frequency, mode: slot.mode }));
    },
    /**
     * The page is going away (unmount, pagehide): leave like Disconnect. Not
     * final: React's StrictMode unmounts and remounts once in development,
     * and the same session must still work afterwards.
     */
    dispose() {
      if (LIVE_PHASES.has(snapshot.phase)) disconnect();
      wake.dispose();
      set({ keepScreenOn: false });
    },
  };
}
