// Playing the radio on the guest's device ("Phone in the
// background"; measured in the spike, 2026-10-02):
//
// - The remote stream plays through a plain <audio> element (srcObject), no
//   Web Audio graph. iOS/iPadOS keep it playing on the lock screen with Now
//   Playing controls; navigator.audioSession.type = 'playback' is set where
//   the API exists (harmless elsewhere).
// - iOS needs a user gesture: Connect calls play() on the element inside the
//   click, BEFORE any await, so the later play() with the stream is allowed.
//   If it is still refused, the page shows "Tap to start the sound".
// - Android Chrome freezes a background tab whose only audio is WebRTC. A
//   second element looping 6 s of digital silence (started inside the same
//   gesture) keeps it alive; Media Session metadata plus a live position
//   state (duration Infinity, re-applied on the keep-alive's playing,
//   loadedmetadata, durationchange and seeked) make the notification look
//   like a live stream. Android only: other platforms do not need it.
// - Local volume is element.volume. Where it reads back 1 after being set
//   (iPhone, historically) the slider is hidden: the hardware buttons apply.

export const KEEPALIVE_SRC = '/bridge/keepalive-silence.wav';
const LIVE_EVENTS = ['playing', 'loadedmetadata', 'durationchange', 'seeked'];

export const isAndroid = (nav = globalThis.navigator) => /Android/i.test(nav?.userAgent ?? '');

/** play() without an unhandled rejection; the promise (or undefined) is returned, null when play() threw synchronously. */
function quietPlay(element) {
  try {
    const promise = element.play();
    promise?.catch?.(() => {});
    return promise;
  } catch {
    return null;
  }
}

/**
 * Call synchronously inside the Connect (or Try again) click, before any
 * await. Returns { keepAlive: boolean } — whether the keep-alive started.
 */
export function unlockAudio({ audio, keepAlive, nav = globalThis.navigator }) {
  if (nav?.audioSession) {
    try { nav.audioSession.type = 'playback'; } catch { /* read-only in some builds */ }
  }
  quietPlay(audio);
  if (!keepAlive || !isAndroid(nav)) return { keepAlive: false };
  if (!keepAlive.getAttribute('src')) keepAlive.src = KEEPALIVE_SRC;
  keepAlive.loop = true;
  return { keepAlive: quietPlay(keepAlive) !== null };
}

/** Attach the remote stream; false when the browser refuses to play it (tap needed). */
export async function startStream(audio, stream) {
  audio.srcObject = stream;
  try {
    await audio.play();
    return true;
  } catch (error) {
    // AbortError: a newer srcObject interrupted this play(); not a refusal.
    return error?.name === 'AbortError';
  }
}

/** Play or resume both elements; call inside a gesture. Resolves true when the radio plays. */
export function resumeAudio({ audio, keepAlive, nav = globalThis.navigator }) {
  const main = quietPlay(audio);
  if (keepAlive && isAndroid(nav) && keepAlive.getAttribute('src')) quietPlay(keepAlive);
  // play() threw synchronously: nothing is playing, the page must offer "Tap to play".
  if (main === null) return Promise.resolve(false);
  return Promise.resolve(main).then(() => true, () => false);
}

export function pauseAudio({ audio, keepAlive }) {
  audio.pause();
  keepAlive?.pause();
}

/** Both elements silent and detached (session over). */
export function stopAudio({ audio, keepAlive }) {
  audio.pause();
  audio.srcObject = null;
  if (keepAlive) {
    keepAlive.pause();
    keepAlive.removeAttribute('src');
    keepAlive.load?.();
  }
}

/** True when element.volume really changes the volume on this device. */
export function probeVolume(audio) {
  const before = audio.volume;
  try {
    audio.volume = 0.5;
    const works = audio.volume !== 1;
    audio.volume = before;
    return works;
  } catch {
    return false;
  }
}

/**
 * Media Session for the lock screen / notification: metadata, live position
 * state, play/pause handlers acting on both elements. Inert where the API is
 * missing. → { setTitle(title, artist), setPlaying(bool), dispose() }
 */
export function createMediaSession({ nav = globalThis.navigator, keepAlive, onPlay, onPause, MediaMetadataImpl = globalThis.MediaMetadata }) {
  const session = nav?.mediaSession;
  if (!session) return { setTitle() {}, setPlaying() {}, dispose() {} };
  const markLive = () => {
    try { session.setPositionState?.({ duration: Infinity, playbackRate: 1, position: 0 }); } catch { /* not supported here */ }
  };
  const handle = (action, fn) => {
    try { session.setActionHandler(action, fn); } catch { /* action not supported here */ }
  };
  for (const name of LIVE_EVENTS) keepAlive?.addEventListener(name, markLive);
  handle('play', onPlay);
  handle('pause', onPause);
  let title = null;
  return {
    setTitle(text, artist) {
      if (text === title || typeof MediaMetadataImpl !== 'function') return;
      title = text;
      session.metadata = new MediaMetadataImpl({ title: text, artist });
      markLive();
    },
    setPlaying(playing) {
      session.playbackState = playing ? 'playing' : 'paused';
      markLive();
    },
    dispose() {
      for (const name of LIVE_EVENTS) keepAlive?.removeEventListener(name, markLive);
      handle('play', null);
      handle('pause', null);
      session.metadata = null;
      session.playbackState = 'none';
      title = null;
    },
  };
}

/**
 * "Keep screen on": Screen Wake Lock, re-requested when the page becomes
 * visible again (the browser releases it on hide). → { supported, set(on) →
 * Promise<boolean held>, dispose() }
 */
export function createWakeLock({ nav = globalThis.navigator, doc = globalThis.document } = {}) {
  const supported = typeof nav?.wakeLock?.request === 'function';
  let wanted = false;
  let sentinel = null;
  let pending = null; // the request in flight: never two at once
  const acquire = async () => {
    if (pending) { await pending; return; }
    if (!supported || !wanted || sentinel || doc?.visibilityState !== 'visible') return;
    pending = (async () => {
      try {
        const next = await nav.wakeLock.request('screen');
        // No longer wanted by the time the browser granted it: give it back.
        if (!wanted) { await next.release?.().catch(() => {}); return; }
        sentinel = next;
        next.addEventListener?.('release', () => { if (sentinel === next) sentinel = null; });
      } catch {
        sentinel = null;
      } finally {
        pending = null;
      }
    })();
    await pending;
  };
  const onVisibility = () => { if (doc.visibilityState === 'visible') acquire(); };
  // Nothing is registered until the first set(true): creating this is free.
  const release = async () => {
    wanted = false;
    doc?.removeEventListener('visibilitychange', onVisibility);
    const held = sentinel;
    sentinel = null;
    await held?.release().catch(() => {});
  };
  return {
    supported,
    async set(on) {
      if (!on) { await release(); return false; }
      if (!wanted) doc?.addEventListener('visibilitychange', onVisibility);
      wanted = true;
      await acquire();
      return sentinel !== null;
    },
    dispose() { release(); },
  };
}
