// The host side of the remote bridge as one long-lived object.
// It lives at module level in the lazily loaded bridge chunk, so a React
// remount (a language switch remounts the [locale] layout) never ends a
// share: the components only bind their current context values to it and
// render its snapshot.
//
// Start: lock the volume and ramp it to 47/63, clone the capture track (the
// controller page stopping its own track on unmount does not end a clone),
// open the room, show the link. While sharing: forward status frames, undo
// knob changes, survive the radio and the sound card going away, run guest
// intents through the controller's own paths. Stop, or the room expiring
// (a host away for more than 2 minutes needs a new link):
// tell guests, close the room, give the volume back.
import { BAND_ORDER } from '@/const/bands';
import { guestCommandsFor } from '@/bridge/commands';
import { createGuestPeer } from '@/bridge/host/guestPeer';
import { createHostSession } from '@/bridge/host/hostSession';
import { createHostSignaling, signalingUrl } from '@/bridge/host/signaling';
import { firmwareLabel } from '@/bridge/host/stateFrames';
import { createVolumeGuard } from '@/bridge/host/volumeGuard';
import { validatePassword } from '@/bridge/password';
import { SHARE_VOLUME, newHostToken, newRoomId } from '@/bridge/protocol';
import { setBridgeState } from '@/shell/bridgeStore';

export const VOLUME_REFUSED_TOAST_MS = 6000;
/** One auto-capture is asked this long after the LAST guest command (a burst of presses must not run captures back to back). */
export const GUEST_CAPTURE_DELAY_MS = 700;
/** A guest joining reads the radio's memory again at most this often. */
export const SLOTS_REREAD_MS = 10_000;
/** A share starting or control switched on reads it at most this often (a host toggling control). */
export const SLOTS_FORCED_FLOOR_MS = 2000;
/** After `$` goes out, an empty list is not told to guests for this long: the dump may still be on its way. */
export const SLOTS_REPLY_MS = 1500;
/** The app's slot list changes once per dump line batch: guests get one `slots` message per this window. */
export const SLOTS_COALESCE_MS = 50;
// What guests are offered: names and ranges only.
const GUEST_BANDS = Object.freeze(BAND_ORDER.map(({ name, minHz, maxHz }) => Object.freeze({ name, minHz, maxHz })));
const STEPS_IDLE = Object.freeze({ volume: 'todo', session: 'todo', link: 'todo' });

const INITIAL_VIEW = Object.freeze({
  dialogOpen: false, panelOpen: false, confirm: null,
  stage: 'setup', steps: STEPS_IDLE, volume: null, error: null,
  link: null, password: null, control: false, session: null, tabMuted: false,
});

function defaultCreateSession({ origin, ...opts }) {
  return createHostSession({
    ...opts,
    signalingFactory: o => createHostSignaling({ url: signalingUrl(origin, opts.roomId), ...o }),
    peerFactory: o => createGuestPeer({ ...o, RTCPeerConnectionImpl: globalThis.RTCPeerConnection }),
  });
}

export function createHostController({
  serial, bus, createSession = defaultCreateSession, createGuard = createVolumeGuard,
  newRoom = newRoomId, newToken = newHostToken, origin = () => window.location.origin,
  now = () => performance.now(), wallClock = () => Date.now(),
  setTimer = setTimeout, clearTimer = clearTimeout, publish = setBridgeState,
  MediaStreamImpl = globalThis.MediaStream,
}) {
  let view = INITIAL_VIEW;
  const listeners = new Set();
  let deps = null;
  let guard = null;
  let session = null;
  let abort = null;
  let clone = null;
  let lastFrame = null;
  let radioWaiting = false; // the radio came back: ramp to 47 before guests hear it
  let radioManual = false; // that ramp failed: guests hear it at the first frame at 47 (set by hand)
  let radioDown = false; // guests were told the radio is gone (one notice per outage)
  let restoreWarned = false; // "couldn't restore the volume" was said and nothing reached 47 since
  let lastRefusalToast = -Infinity;
  let stopping = false; // Stop is closing the room
  let signalingLost = false; // the room's signaling is down (the panel says "offline")
  let lastSlotsRead = -Infinity;
  let slotsPending = false; // a `$` went out and its reply window runs (slotsReplyTimer)
  let slotsDeferred = false; // a read is wanted, but the radio is sending a screenshot
  let slotsLost = false; // that deferred read replaces one a capture may have swallowed
  let slotsResent = false; // the read in flight is already such a replacement (sent again once, not more)
  let slotsReplyTimer = null;
  let slotsFlushTimer = null;
  const waiters = new Set();

  const set = patch => {
    view = Object.freeze({ ...view, ...patch });
    // Local "Mute this tab": only while a share is active, so every way a share ends clears it.
    if (view.tabMuted && view.stage !== 'active') view = Object.freeze({ ...view, tabMuted: false });
    publish({
      active: view.stage === 'active', guests: view.session?.guests.length ?? 0, panelOpen: view.panelOpen,
      busy: view.stage === 'starting' || stopping, audioLost: Boolean(view.session?.audioLost), signalingLost,
      tabMuted: view.tabMuted,
    });
    listeners.forEach(listener => listener());
  };
  const notify = (kind, values, tone) => deps?.notify?.(kind, values, tone);

  // Status frames as the volume guard reads them.
  const frames = {
    latest: () => lastFrame,
    next: timeoutMs => new Promise(resolve => {
      const waiter = { resolve, timer: setTimer(() => { waiters.delete(waiter); resolve(null); }, timeoutMs) };
      waiters.add(waiter);
    }),
  };

  // A guest tune takes the one auto-capture useTuning asks for when it ends. A guest COMMAND is quiet
  // (screenshot: false): every press captured would run the captures back to back and starve all guests
  // of status frames. Instead ONE capture is asked 700 ms after the LAST guest command (each new one
  // restarts the wait), following the host's own auto-capture toggle. Stop and a lost radio cancel it.
  // A tune cancels a pending one while it runs (a capture mid-tune would wait for the radio to settle and
  // the tune would then take its own, two images) and puts it back afterwards only when the tune took no
  // capture of its own: useTuning asks for one on success, partial and unverifiable, never on a refusal
  // or an error.
  // The session calls tune and recall through its tune queue and re-checks the guest's
  // lease when each one runs, so these stay plain calls.
  let captureTimer = null;
  const cancelCapture = () => { if (captureTimer !== null) clearTimer(captureTimer); captureTimer = null; };
  const scheduleCapture = () => {
    cancelCapture();
    captureTimer = setTimer(() => { captureTimer = null; bus.emit('autoScreenshotRequest'); }, GUEST_CAPTURE_DELAY_MS);
  };
  const executor = {
    tune: async (hz, mode) => {
      if (!deps) return { ok: false, reason: 'not-ready' };
      const pending = captureTimer !== null;
      cancelCapture();
      let tookCapture = false;
      try {
        const result = await deps.tuneToFreqHz(hz, mode, { notify: false });
        tookCapture = Boolean(result) && !result.error && (result.ok || result.reason === 'partial' || result.reason === 'unverifiable');
        return result;
      } finally {
        // A rejected tune took no capture; a radio lost mid-tune already cancelled the pending one for good.
        if (pending && !tookCapture && captureTimer === null && session && serial.connected) scheduleCapture();
      }
    },
    command: async name => {
      if (!serial.connected) return { ok: false, reason: 'not-ready' };
      bus.emit('command', { command: name, screenshot: false });
      scheduleCapture();
      return { ok: true };
    },
    recall: async slot => {
      if (deps && await deps.recallSlot(slot)) {
        // The one-command recall (Monster's `*N`) bypasses useTuning, which is where a tune asks for its
        // capture: it joins the guest commands' single trailing capture.
        scheduleCapture();
        return { ok: true };
      }
      return executor.tune(slot.frequency, slot.mode);
    },
  };
  // ── The radio's memory slots for guests ──
  // Guests get deps.memorySlots, which the app reads from the radio once, at
  // connect, on the controller page: a slot stored since then with the
  // radio's own Memory menu was missing for them. Read it again (`$`) when
  // guests get control: the share starts with it, the host switches it on, a
  // guest joins (at most once per SLOTS_REREAD_MS; the first two at most once
  // per SLOTS_FORCED_FLOOR_MS), the radio is back. The reply comes back as
  // memorySlot events into useMemorySlots and reaches guests through bind().
  // Never while the host has unsaved slot edits (`modified`, a file loaded
  // and not uploaded), an edit dialog is open or an upload runs: a reply
  // replaces those slots, and during an upload it would also answer the
  // upload's own slot acknowledgements. Never during a screenshot either: the
  // radio reads no input while it sends one, and a dump that follows a hex
  // image is taken for part of it; the read waits for the capture's end. A
  // capture that starts while a read is on its way (queued, or its dump still
  // arriving) can swallow the dump the same way on hex firmware: that read is
  // sent again, once, when the capture ends.
  const hasUsedSlot = list => Array.isArray(list) && list.some(slot => slot && slot.frequency > 0);
  const slotsBlocked = () => !serial.connected || Boolean(deps?.memoryBusy) || Boolean(deps?.memoryEditing)
    || Boolean(deps?.memorySlots?.some(slot => slot?.modified));
  // An empty list is "the radio has none" only when nothing is on its way:
  // no read in flight (ours or the upload's read-back) and the radio is here
  // (while it is lost the app's list is cleared, and guests keep theirs).
  const slotsSettled = () => !slotsPending && !slotsDeferred && !deps?.memoryBusy && !radioWaiting && !radioDown;
  /** The list guests may be given now, or null while an empty one would be a guess. */
  function guestSlots() {
    const list = deps?.memorySlots ?? [];
    return hasUsedSlot(list) || slotsSettled() ? list : null;
  }
  function flushSlots() {
    if (slotsFlushTimer !== null) clearTimer(slotsFlushTimer);
    slotsFlushTimer = null;
    const list = guestSlots();
    if (list) session?.slotsChanged(list);
  }
  const scheduleSlots = () => {
    if (slotsFlushTimer === null) slotsFlushTimer = setTimer(flushSlots, SLOTS_COALESCE_MS);
  };
  /** The read in flight may have gone into a screenshot: wait for the capture's end and send it again. */
  function slotsReadLost() {
    if (slotsReplyTimer !== null) clearTimer(slotsReplyTimer);
    slotsReplyTimer = null;
    slotsPending = false;
    slotsDeferred = true;
    slotsLost = true;
  }
  function sendSlotsRead(resend = false) {
    slotsDeferred = false;
    slotsLost = false;
    slotsResent = resend;
    slotsPending = true;
    lastSlotsRead = now();
    if (slotsReplyTimer !== null) clearTimer(slotsReplyTimer);
    slotsReplyTimer = setTimer(() => {
      slotsReplyTimer = null;
      // A capture still running took over the wire inside the window.
      if (serial.screenshotMode && !slotsResent) { slotsReadLost(); return; }
      slotsPending = false;
      flushSlots();
    }, SLOTS_REPLY_MS);
    Promise.resolve(serial.sendCommand('showMemorySlots')).catch(() => { /* the radio went away: the next connect reads it */ });
  }
  function readSlots({ force = false } = {}) {
    if (slotsBlocked()) return;
    if (now() - lastSlotsRead < (force ? SLOTS_FORCED_FLOOR_MS : SLOTS_REREAD_MS)) return;
    if (serial.screenshotMode) { slotsDeferred = true; return; } // nothing stamped: sent when the capture ends
    sendSlotsRead();
  }
  /** A capture ended, or status frames flow again: a read that waited goes out now (or is dropped). */
  function resumeSlotsRead() {
    if (!slotsDeferred || serial.screenshotMode) return;
    if (slotsBlocked() || view.stage !== 'active' || !view.control) { slotsDeferred = false; slotsLost = false; scheduleSlots(); return; }
    sendSlotsRead(slotsLost);
  }
  function resetSlots() {
    if (slotsReplyTimer !== null) clearTimer(slotsReplyTimer);
    if (slotsFlushTimer !== null) clearTimer(slotsFlushTimer);
    slotsReplyTimer = null;
    slotsFlushTimer = null;
    slotsPending = false;
    slotsDeferred = false;
    slotsLost = false;
    slotsResent = false;
  }

  const radio = {
    commands: () => guestCommandsFor(deps?.device),
    firmware: () => firmwareLabel(deps?.device?.id, deps?.versionLabel),
    bands: GUEST_BANDS,
    slots: () => deps?.memorySlots ?? [],
    guestSlots,
  };

  // A restore that failed is said once (the volume guard then stops restoring by
  // itself); one that reaches 47 again re-arms the notice.
  function restoreFailed() {
    if (restoreWarned) return;
    restoreWarned = true;
    notify('volumeRestoreFailed', undefined, 'warning');
  }
  function onRestored(r) {
    if (r.ok) { restoreWarned = false; notify('volumeRestored'); } else restoreFailed();
  }

  // Sharing resumed (the volume is back at 47): guests hear the radio again.
  function radioIsBack() {
    session.radioBack();
    if (radioDown) { radioDown = false; notify('radioBack', undefined, 'info'); }
    // Guests kept their slot list while the radio was away: check it against the radio again.
    if (view.control) readSlots({ force: true });
    scheduleSlots();
  }

  function onEvent(e) {
    switch (e.type) {
      case 'guestJoined': notify('joined', { n: e.label }); if (view.control) readSlots(); break;
      case 'guestLeft': notify(e.reason === 'kicked' ? 'kicked' : 'left', { n: e.label }); break;
      case 'audioLost': notify('audioLost', undefined, 'error'); break;
      case 'deploy': notify(e.type); break;
      case 'signalingBack': signalingLost = false; set({}); notify(e.type); break;
      case 'signalingLost': signalingLost = true; set({}); notify(e.type, undefined, 'warning'); break;
      case 'turnUnavailable': case 'lockedOut': notify(e.type, undefined, 'warning'); break;
      // The room is gone (deleted after the 2-minute grace, or signaling gave
      // up): the share is over and a new one needs a new link.
      case 'expired': if (view.stage === 'active') endShare('expired', 'warning').catch(err => globalThis.reportError?.(err)); break;
      // The session's own `stopped` (one per Stop): endShare announces the end once.
      default: break;
    }
  }

  function takeClone() {
    const source = deps?.audioStreamRef?.current?.getAudioTracks?.()[0];
    if (!source || source.readyState === 'ended') return null;
    const track = source.clone();
    track.addEventListener('ended', () => { if (clone === track) session?.audioLost(); });
    return track;
  }

  function reset() {
    cancelCapture();
    abort?.abort();
    abort = null;
    guard?.release();
    guard = null;
    clone?.stop();
    clone = null;
    session = null;
    radioWaiting = false;
    radioManual = false;
    radioDown = false;
    restoreWarned = false;
    signalingLost = false;
    resetSlots();
  }

  /** The share is over (Stop, or the room expired): ended and announced once, whichever comes first. */
  async function endShare(notice, tone) {
    const ending = session;
    stopping = true;
    set({ confirm: null });
    await ending?.stop(); // the session memoizes it and always resolves
    if (session !== ending) return; // the other path got here first (it clears `stopping`)
    stopping = false;
    reset(); // releases the guard: the volume is unlocked
    set({ stage: 'setup', steps: STEPS_IDLE, volume: null, link: null, password: null, session: null, panelOpen: false, dialogOpen: false });
    notify(notice, undefined, tone);
  }

  const controller = {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    getSnapshot: () => view,
    /** The latest React context values: tuneToFreqHz, recallSlot, memorySlots, device, versionLabel, audioStreamRef, locale, notify. */
    bind(next) {
      // An upload ending settles the list too (its read-back may leave it as it was).
      const slotsMoved = deps && (next.memorySlots !== deps.memorySlots || Boolean(next.memoryBusy) !== Boolean(deps.memoryBusy));
      deps = next;
      if (slotsMoved && session) scheduleSlots();
    },

    openDialog() { set({ dialogOpen: true }); },
    closeDialog() {
      if (view.stage === 'starting') controller.cancel();
      set({ dialogOpen: false, ...(view.stage === 'error' ? { stage: 'setup', error: null, steps: STEPS_IDLE } : {}) });
    },
    togglePanel(force) { set({ panelOpen: typeof force === 'boolean' ? force : !view.panelOpen }); },
    closePanel() { set({ panelOpen: false }); },
    /** Silences this tab's own playback (AudioPanel applies it); guests and the radio are untouched. */
    setTabMuted(on) { set({ tabMuted: view.stage === 'active' && Boolean(on) }); },
    askStop() { set({ confirm: { kind: 'stop' } }); },
    /** `returnTo`: where "Stay here" goes when the installer was reached some other way (href null). */
    askFirmware(href, returnTo) { set({ confirm: { kind: 'firmware', href, returnTo } }); },
    dismissConfirm() { set({ confirm: null }); },

    /** "Start sharing" with a password the dialog already checked. */
    async start({ password, control }) {
      if (view.stage === 'starting' || view.stage === 'active') return;
      if (!validatePassword(password).ok) return;
      abort = new AbortController();
      const { signal } = abort;
      set({ stage: 'starting', steps: { ...STEPS_IDLE, volume: 'busy' }, volume: lastFrame?.volume ?? null, error: null, password, control: Boolean(control) });

      guard = createGuard({ serial, frames, now, setTimer, clearTimer, onRestored });
      const ramp = await guard.ramp({ signal, onProgress: volume => set({ volume }) }).catch(() => ({ ok: false, reason: 'error' }));
      if (signal.aborted) return;
      if (!ramp.ok) { reset(); set({ stage: 'error', error: 'volume', steps: { ...STEPS_IDLE, volume: 'failed' } }); return; }

      set({ steps: { volume: 'done', session: 'busy', link: 'todo' } });
      clone = takeClone();
      if (!clone) { reset(); set({ stage: 'error', error: 'audio', steps: { volume: 'done', session: 'failed', link: 'todo' } }); return; }
      const roomId = newRoom();
      // A session that throws or rejects here must not leave the dialog on
      // 'starting' with the volume locked: it is a failed start like any other.
      let started;
      try {
        // Snapshots and events only from the current session: a failed,
        // cancelled or stopped one still reports when its stop() settles,
        // after `session` moved on.
        let own = null;
        own = createSession({
          origin: origin(), roomId, password, hostToken: newToken(), track: clone, stream: new MediaStreamImpl([clone]),
          control, executor, radio, now, wallClock, setTimer, clearTimer,
          onChange: snapshot => { if (own !== null && session === own) set({ session: snapshot, control: snapshot.control }); },
          // Events too: a late `expired` from a share that already ended
          // must not end the next one.
          onEvent: e => { if (own !== null && session === own) onEvent(e); },
        });
        session = own;
        started = await session.start();
      } catch {
        started = { ok: false, reason: 'error' };
      }
      if (signal.aborted) return;
      if (!started?.ok) { session?.stop(); reset(); set({ stage: 'error', error: 'server', steps: { volume: 'done', session: 'failed', link: 'todo' } }); return; }

      set({ steps: { volume: 'done', session: 'done', link: 'busy' } });
      const link = `${origin()}/${deps?.locale ?? 'en'}/remote#${roomId}`;
      set({ stage: 'active', steps: { volume: 'done', session: 'done', link: 'done' }, link, session: session.snapshot() });
      // The radio went away after the ramp, while the room was being claimed:
      // connectionChanged() then had no share to report it to.
      if (!serial.connected) controller.connectionChanged(false);
      else if (lastFrame) session.statusFrame(lastFrame);
      if (control) readSlots({ force: true });
    },
    /** Cancel while starting: stop the ramp, give the volume back. */
    cancel() {
      if (view.stage !== 'starting') return;
      session?.stop();
      reset();
      set({ stage: 'setup', steps: STEPS_IDLE, volume: null });
    },
    async stop() {
      if (view.stage !== 'active') { set({ confirm: null }); return; }
      await endShare('stopped');
    },
    setControl(on) {
      // The read goes first: while it runs, the session does not tell guests an empty list.
      if (on && session) readSlots({ force: true });
      session?.setControl(on);
    },
    takeControlBack() { return session?.takeControlBack() ?? null; },
    kick(guestId) { session?.kick(guestId); },

    // ── The app's own events (useBridgeHost subscribes) ──
    statusFrame(status) {
      lastFrame = status;
      if (slotsDeferred) resumeSlotsRead(); // frames flow again: no capture is running
      for (const w of waiters) { clearTimer(w.timer); w.resolve(status); }
      waiters.clear();
      if (view.stage !== 'active' || !session) return;
      if (radioWaiting) {
        if (!Number.isInteger(status?.volume)) return;
        radioWaiting = false;
        const s = session;
        // Guests hear the radio is back only once it is at the shared level.
        guard.ramp()
          .then(r => {
            if (session !== s || r.reason === 'aborted') return;
            if (r.ok) { restoreWarned = false; radioIsBack(); s.statusFrame(lastFrame); return; }
            radioManual = true;
            restoreFailed();
          })
          .catch(() => { if (session === s) { radioManual = true; restoreFailed(); } });
        return;
      }
      if (radioManual) {
        // The host was asked to set the level on the radio: the first frame
        // at the shared level brings the guests the radio back.
        if (status?.volume !== SHARE_VOLUME) { session.statusFrame(status); return; }
        radioManual = false;
        restoreWarned = false;
        radioIsBack();
      }
      guard.frame(status);
      session.statusFrame(status);
    },
    connectionChanged(connected) {
      if (connected) return;
      lastFrame = null;
      cancelCapture();
      if (view.stage === 'active' && session) {
        radioWaiting = true;
        radioManual = false;
        session.radioLost();
        if (!radioDown) { radioDown = true; notify('radioLost', undefined, 'warning'); }
      }
    },
    /** The host picked an input again after the sound card went away. */
    audioChanged() {
      if (view.stage !== 'active' || !session || !view.session?.audioLost) return;
      const next = takeClone();
      if (!next) return;
      const old = clone;
      const s = session;
      clone = next;
      session.replaceTrack(next)
        .then(() => {
          old?.stop();
          if (session === s) notify('audioBack');
        }, err => {
          // Nothing sends the new clone: stop it, or the microphone stays
          // captured until the share ends. The audio is still lost, and the
          // panel still offers the input picker.
          next.stop();
          if (clone === next) clone = old;
          throw err;
        })
        .catch(err => globalThis.reportError?.(err));
    },
    /** A screenshot ended (EventBus `screenshotEnd`): a memory read that waited for it goes out. */
    captureEnded() {
      // A capture that ended inside a read's window began after that `$`: its dump may be in the image.
      if (slotsPending && !slotsResent) slotsReadLost();
      // After every screenshotEnd handler: useScreenshot clears screenshotMode, or starts the next capture.
      if (slotsDeferred) setTimer(resumeSlotsRead, 0);
    },
    /**
     * The tab is going away (pagehide): guests hear "stopped" now, not after
     * a timeout. It cannot end the share itself (nothing async runs after
     * pagehide); a page that comes back from the back/forward cache is
     * stopped then (useBridgeHost's pageshow), and a page that is gone takes
     * its connections with it.
     */
    pageHide() { if (view.stage === 'active') session?.notifyStopping(); },
    /** ConnectionService refused a volume press: say why, at most once per toast lifetime. */
    volumeRefused() {
      const t = now();
      if (t - lastRefusalToast < VOLUME_REFUSED_TOAST_MS) return;
      lastRefusalToast = t;
      notify('volumeLocked');
    },
  };
  return controller;
}
