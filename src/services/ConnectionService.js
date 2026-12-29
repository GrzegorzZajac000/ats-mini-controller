// Relative imports with an explicit `.js` extension, not the `@/` alias:
// this module resolves under plain Node's own ESM resolution, without
// relying on scripts/firmware-test-loader.mjs — the loader hook the
// plain-Node test suite (scripts/test-devices.mjs) registers to reach
// every OTHER `@/`-aliased module. See src/devices/registry.js for the
// established pattern. `@/` still works fine for every OTHER (bundled)
// caller of this file.
import eventBus from '../class/EventBus.js';
import { t } from '../i18n/t.js';
import { getDevice, resolveDeviceForSwitch, DEFAULT_DEVICE_ID, DEVICE_IDS } from '../devices/registry.js';
import { createFirmwareDetector, DETECTOR_STATUS, CAT_PROBE, isRecheckDue } from './FirmwareDetector.js';
import { pacingFloorMs, UNIDENTIFIED_COMMAND_GAP_MS } from './firmwareIdentityPacing.js';
import { effectiveGapMs } from './transports/writePacer.js';
import {
  readPersistedFirmwareChoice,
  writePersistedFirmwareChoice,
  clearPersistedFirmwareChoice,
} from './firmwareProfileStorage.js';
import UsbSerialTransport from './transports/UsbSerialTransport.js';
import BleTransport from './transports/BleTransport.js';
import { cancelScreenshotOnTransport } from './transports/cancelScreenshot.js';
import { createVolumeLock, isVolumeCommand, isVolumeWrite, VolumeLockedError } from './volumeLock.js';
import { setDemoStatus } from '../demo/demoState.js';
import { forgetRadio } from '../const/radioTraits.js';
import { createDialGuard, isRotateCommand, isRotateWrite, DialVolumeError } from './dialGuard.js';

// How often to drive the firmware detector's own clock (FirmwareDetector.tick)
// while a connection hasn't yet been confirmed. Coarser than the device's
// ~2 Hz status stream (which reaches the detector immediately, per line, via
// WireDecoder) — this timer exists only to notice SILENCE, so it only needs
// to resolve to within a fraction of AMBIGUITY_TIMEOUT_MS (4000 ms).
const DETECTOR_TICK_INTERVAL_MS = 1000;

// "Check again" on the no-reply banner (checkSilentRadio). How long the `$`
// may take to draw the memory dump (tens of ms on hardware once the port
// reads input; BLE notifications and pacing add a little), how long a status
// frame may take to show that the log is already on (two frames of the ~2 Hz
// stream, plus latency), how long the first frame may take after a 't' that
// switched the log on (the firmware prints it on its next 500 ms tick at the
// latest; five ticks of margin), how long one write may hang before the check
// stops waiting for it, and the poll step of the waits.
const SILENCE_CHECK_REPLY_MS = 2000;
const SILENCE_CHECK_FRAME_MS = 1200;
const SILENCE_CHECK_TOGGLE_MS = 2500;
const SILENCE_CHECK_WRITE_MS = 1000;
const SILENCE_CHECK_POLL_MS = 50;

/**
 * Facade over every transport implementation.
 *
 * Holds at most one active transport at a time. Every public method and
 * getter delegates to it, so hooks and helpers can keep calling
 * `serialService.sendCommand(...)`, `serialService.writeRaw(...)`,
 * `serialService.writer`, and `serialService.screenshotMode` without
 * caring whether the live link is USB or BLE.
 *
 * Switching transports requires an explicit disconnect — `connect()`
 * auto-disconnects only when the requested transport differs from the
 * current one.
 */
class ConnectionService {
  constructor() {
    this.transports = {
      usb: new UsbSerialTransport(),
      ble: new BleTransport(),
    };
    this.active = null; // 'usb' | 'ble' | 'demo' | null
    // Tracks the device sleep state, inferred from the sleepOn/sleepOff
    // commands (the status frame carries no sleep flag). Used to block a
    // screenshot of a sleeping device, which would otherwise return no data.
    this._asleep = false;
    // Both transports already default to the official profile on their own
    // (see UsbSerialTransport/BleTransport constructors), but ConnectionService
    // is the single source of truth an app-level `serialService.profile`
    // getter reads from — push explicitly so the two can never drift apart.
    this._profile = getDevice(DEFAULT_DEVICE_ID);
    // Minimum write spacing that does NOT come from the active profile — see
    // _syncPacingFloor. Mirrored into both transports, exactly like the
    // profile itself.
    this._pacingFloorMs = 0;
    this._applyProfile(this._profile);
    // Firmware-detection state machine for the CURRENT connection — see
    // FirmwareDetector.js. Re-created fresh on every connect() (seeded from
    // this device's persisted choice, if any) and torn down on disconnect().
    this._detector = null;
    this._deviceKey = null;
    this._connectedAtMs = 0;
    // Whether this connection already sent the CAT probe (FirmwareDetector's
    // CAT_PROBE): once per connection.
    this._catProbeSent = false;
    // The detector's last 'ask' this connection (silence, cat or fingerprint),
    // or null: "Check again" is offered for the silence ask only.
    this._lastAsk = null;
    // Whether a "Check again" (checkSilentRadio) is running: one at a time.
    this._silenceCheck = null;
    this._detectorTimerId = null;
    // The remote bridge's volume lock (src/services/volumeLock.js). It belongs
    // to the sharing session, not to a connection: a radio lost and found
    // again while sharing is still locked.
    this._volumeLock = createVolumeLock();
    // Official 2.49+ "Dial: Volume" (src/services/dialGuard.js): R/r change
    // the volume instead of the frequency, learned from the status frames.
    // The listener is (re)attached on every connect. Order among listeners
    // does not matter: a scan or seek waiting for a frame resumes in a
    // microtask, after every listener has seen it.
    this._dialGuard = createDialGuard();
    this._dialRefusalLogged = false;
    this._onDialFrame = this._onDialFrame.bind(this);
  }

  // ── Dial function (official 2.49+) ──────────────────────────────────
  /** { tripped, restoring }: the same object until it changes (useSyncExternalStore). */
  get dialVolume() {
    return this._dialGuard.state;
  }

  /** The person switched the radio's dial back to tuning: R/r go out again. */
  resetDialGuard() {
    this._dialGuard.reset();
    this._dialRefusalLogged = false;
    eventBus.emit('dialVolume', this._dialGuard.state);
  }

  _onDialFrame(frame) {
    const before = this._dialGuard.state;
    const { tripped, restore } = this._dialGuard.observe(frame);
    if (tripped) {
      this._dialRefusalLogged = false;
      eventBus.emit('addLog', { message: t('connection.dialVolumeDetected') });
    }
    // Puts back what our own presses changed. Straight to the transport: the
    // bridge's volume lock guards the level these presses restore.
    if (restore) {
      const name = restore > 0 ? 'volumeUp' : 'volumeDown';
      for (let i = 0; i < Math.abs(restore); i++) this.activeTransport?.sendCommand(name)?.catch?.(() => {});
    }
    if (this._dialGuard.state !== before) eventBus.emit('dialVolume', this._dialGuard.state);
  }

  _refuseDial(name) {
    if (!this._dialRefusalLogged) eventBus.emit('addLog', { message: t('connection.dialVolumeRefused', { name }) });
    this._dialRefusalLogged = true;
    eventBus.emit('dialVolumeRefused', { name });
  }

  // ── Volume lock (remote bridge) ─────────────────────────────────────
  // While the radio is shared its volume stays at the shared level for the
  // host and every guest. lockVolume() returns the one key that may still
  // move it (the bridge's own ramp passes it as `{ volumeKey }`).
  lockVolume(level) {
    const key = this._volumeLock.lock(level);
    eventBus.emit('volumeLock', this._volumeLock.state);
    return key;
  }

  unlockVolume(key) {
    if (!this._volumeLock.unlock(key)) return false;
    eventBus.emit('volumeLock', this._volumeLock.state);
    return true;
  }

  /** { locked, level }: the same object until the lock changes (useSyncExternalStore). */
  get volumeLock() {
    return this._volumeLock.state;
  }

  _refuseVolume(name) {
    const { level } = this._volumeLock.state;
    eventBus.emit('addLog', { message: t('connection.volumeLocked', { name, level }) });
    eventBus.emit('volumeLocked', { name, level });
  }

  get activeTransport() {
    return this.active ? this.transports[this.active] : null;
  }

  get profile() {
    return this._profile;
  }

  // Switch the active firmware profile. Idempotent — re-selecting the
  // already-active profile neither re-pushes it into the transports nor
  // logs a second time. Pushed into both transport instances up front (not
  // just the currently-active one), mirroring setRawTap below, so a choice
  // made before connecting — or before a later transport switch — survives.
  //
  // REFUSES (returns `false`, applies nothing) when `id` does not resolve
  // to itself — see resolveDeviceForSwitch's own doc comment. This covers
  // a plain typo AND a device id that is DECLARED (DEVICE_IDS has it) but
  // not backed by a registered module. Without this guard, confirming an
  // unregistered device would apply getDevice()'s fallback (the OFFICIAL
  // profile) as the "active" one while every other signal — detector
  // state, localStorage, the banner, even this method's own confirmation
  // log line — said otherwise: official's command map stays live on
  // hardware where the same characters mean different things.
  //
  // `silent: true` suppresses the "Switched firmware profile" log line —
  // used for the automatic official<->monster path (see
  // _handleDetectorDecision), which is silent by design: those two share a
  // command vocabulary, so there is nothing for the user to notice, let
  // alone confirm. An explicit user confirmation (confirmProfile below)
  // logs normally.
  //
  // @returns {boolean} true if the profile was actually applied (or was
  //   already active), false if the switch was refused.
  setProfile(id, { silent = false } = {}) {
    const device = resolveDeviceForSwitch(id);
    if (!device) {
      eventBus.emit('addLog', { message: t('connection.profileNotSupported', { id }) });
      return false;
    }
    if (this._profile.id === device.id) return true;
    this._profile = device;
    this._applyProfile(device);
    // The app-level "which profile is active" state (useFirmware()) must
    // not learn this ONLY from a `serialLog` status frame — a sparse-status
    // profile (Berndt) never sends one, because it has no monolithic frame
    // at all (see WireDecoder._ingestSparseFragment, which emits
    // `serialLog` from fragments, but still only once one has actually
    // arrived). This is the SECOND, frame-independent source:
    // this method is the one and only place `this._profile` changes, so
    // emitting here — unconditionally, `silent` only ever suppressing the
    // human-readable terminal line below — reaches every path that assigns
    // a profile: the silent official<->monster auto-switch
    // (_handleDetectorDecision), an explicit user confirmation
    // (confirmProfile), AND a returning device restored from a persisted
    // choice at connect time (_beginDetection) — the last of which never
    // goes through _handleDetectorDecision's 'firmwareDetection' event at
    // all, which is why this is a distinct event rather than a reuse of
    // that one.
    eventBus.emit('profileChanged', { profileId: device.id });
    // The pace can change without the floor changing — switching to a paced
    // profile is exactly that case — and the UI reads one number, not two.
    eventBus.emit('commandGapChanged', { commandGapMs: this.commandGapMs });
    if (!silent) {
      eventBus.emit('addLog', { message: t('connection.profileSwitched', { label: device.label }) });
    }
    return true;
  }

  // The detector's current state for this connection, or null before any
  // connection has started detection (see _beginDetection). Read by the
  // FirmwareBanner-driving hook to know when to seed itself.
  get detectorState() {
    return this._detector ? this._detector.state : null;
  }

  // Called by the FirmwareBanner when the user explicitly confirms a
  // suggestion — either the primary "yes, this is Berndt" action, or the
  // "actually, this is Berndt" escape hatch on the ad-hoc-mode suggestion.
  //
  // Only the profile id is persisted. The baud rate is NOT: it belongs to
  // the device module, which a deploy can correct, whereas a rate written
  // into a browser's localStorage would pin that device forever (see
  // firmwareProfileStorage.js).
  //
  // Checks setProfile's result BEFORE touching the detector or localStorage
  // — a refused switch (id declared but not yet registered, see setProfile)
  // must leave the detector's own state, the persisted choice, and any
  // baud-rate reopen untouched too. The caller (useFirmwareDetection) mirrors
  // this ordering: it must not call reopenAt() until AFTER confirming this
  // returned true, or a refused profile would still leave the port
  // physically reopened at the wrong-for-official-firmware speed.
  //
  // `provisional`: the person answered a banner that rests on NO output the
  // radio sent — the silence ask or the unidentified verdict ("Actually, this
  // is Berndt firmware"). The choice is stored without a check time, so the
  // next connection re-checks it (FirmwareDetector's RECHECK_SILENCE_MS). A
  // stock radio with USB Port → Off shows exactly that banner, the key is
  // shared by every ATS Mini in the browser, and Berndt never sends 't': a
  // dated choice locked official radios into silence for RECHECK_AFTER_MS.
  //
  // @returns {boolean} true if the confirmation was actually applied.
  confirmProfile(profileId, { provisional = false } = {}) {
    const applied = this.setProfile(profileId, { silent: true });
    if (!applied) return false;
    if (this._detector) this._detector.confirm(profileId);
    writePersistedFirmwareChoice(this._deviceKey, provisional ? { profileId } : { profileId, checkedAt: Date.now() });
    this._stopDetectorTimer();
    // An answer is an answer: whatever floor an earlier 'unidentified'
    // verdict raised comes back down here, and the confirmed profile's own
    // gap is the only one left.
    this._syncPacingFloor();
    eventBus.emit('addLog', { message: t('connection.profileConfirmed', { label: this._profile.label }) });
    eventBus.emit('profileConfirmed', { profileId, provisional });
    return true;
  }

  // The "not this firmware?" escape hatch. Before this existed, a confirmed
  // choice — automatic OR explicit — was a ONE-WAY DOOR: nothing anywhere
  // cleared it, and recovering from a wrong one needed devtools. Clears
  // whatever choice is persisted for THIS device, drops the active profile
  // back to the default, and restarts detection from scratch — reusing
  // `_beginDetection`'s own wiring (its DEFAULT_DEVICE_ID else-branch reset
  // below in `_beginDetection`) rather than duplicating it. Safe to call
  // while disconnected (a no-op beyond clearing
  // storage) or connected (re-arms detection live, without forcing a
  // disconnect). NOTE: the port stays open at whatever rate it already is —
  // this does not reopen it. A disconnect + reconnect (now seeing no
  // persisted choice) is what picks up the UI's own baud-rate selection
  // again.
  // "It is still this firmware": the answer to a 'recheck' decision. Stamps
  // a new check time on the choice already remembered for this device and
  // changes nothing else; with nothing remembered it writes nothing, so it can
  // never create a choice the person did not make. It is a confirmation all
  // the same, so `profileConfirmed` reports it: connect() does not report a
  // choice due for a re-check, and this answer is what the analytics wait for.
  keepFirmwareChoice() {
    const persisted = readPersistedFirmwareChoice(this._deviceKey);
    if (!persisted) return;
    writePersistedFirmwareChoice(this._deviceKey, { profileId: persisted.profileId, checkedAt: Date.now() });
    eventBus.emit('addLog', { message: t('connection.firmwareChoiceKept', { label: this._profile.label }) });
    eventBus.emit('profileConfirmed', { profileId: persisted.profileId, provisional: false });
  }

  resetFirmwareChoice() {
    if (this.active === 'demo') return;
    clearPersistedFirmwareChoice(this._deviceKey);
    this._stopDetectorTimer();
    eventBus.emit('addLog', { message: t('connection.firmwareChoiceReset') });
    if (this.active) {
      this._beginDetection(this.active);
    } else {
      this.setProfile(DEFAULT_DEVICE_ID, { silent: true });
      this._syncPacingFloor();
    }
  }

  // "Check again" on the no-reply banner: the person has just set Settings →
  // USB Port (or Bluetooth) → Ad hoc and should not have to reconnect.
  // Official 2.47+ throws away what arrived while the port was off,
  // so the connect-time '$' and 't' are gone and nothing else
  // would ever ask again.
  //
  // What goes on the wire, and why it is safe:
  //   - Only while the silence ask stands: the detector is a CANDIDATE
  //     official and the last ask was 'silence' (not 'cat'). That is the state
  //     in which the bootstrap already sends '$' and 't' by itself
  //     (unpromptedWriteGapMs, shouldSendLogToggleOnConnect).
  //   - '$' first: it lists the memory again (2.47+ dropped the bootstrap's)
  //     and its dump confirms the official/Monster family (FirmwareDetector's
  //     tryConfirmAuto). After a dump, 't' goes out only when no status frame
  //     follows within SILENCE_CHECK_FRAME_MS: 't' is a toggle, and the log
  //     may already be on.
  //   - '$' that draws nothing proves nothing: the port may still read
  //     nothing (Off), or the radio has no saved slot. Official prints no
  //     line for an empty slot, and a new
  //     or fully flashed radio, the likeliest to have its port Off, has none.
  //     Then 't', and a SECOND 't' only when no status frame came within
  //     SILENCE_CHECK_TOGGLE_MS. So a press that ends without a frame has
  //     sent an even number of 't' and leaves the log as it found it, whatever
  //     the firmware does with input while Off: 2.47+ discards it when the
  //     mode changes; 2.34–2.46 reads nothing while Off
  //     and probably runs it all once Ad hoc is chosen
  //     (a hypothesis about HWCDC buffering), behind the bootstrap's own 't',
  //     which must stay the odd one out. A press that sees a frame stops at
  //     one 't': the log is on.
  //   - That 't' reaches a radio that has not answered as official, which the
  //     bootstrap's nudge does in this same state and a reconnect does again.
  //     On a silent Berndt BLE build, where 't' is a token of unknown effect
  //     (shouldSendLogToggleOnConnect.js), a press that finds nothing sends
  //     two of them where a reconnect sends one.
  //   - Left open: a first frame later than SILENCE_CHECK_TOGGLE_MS after a
  //     't' that switched the log on would meet the second 't', leaving the
  //     radio identified with its log off. The firmware prints that frame on
  //     its next tick, within 500 ms.
  //   - One check at a time; a press while one runs gets the running check's outcome. No write
  //     holds the check for longer than SILENCE_CHECK_WRITE_MS: a port that
  //     reads nothing can stop taking bytes once its buffer is full. A write
  //     still pending stays in the queue, ahead of the ones after it.
  //
  // @returns {Promise<'refused'|'noReply'|'identified'|'answered'|'closed'>}
  //   'identified': the radio answered as official/Monster (the banner goes
  //   away with the 'auto' decision); 'answered': it answered something else
  //   (a new decision replaces the banner); 'noReply': still silent; 'closed':
  //   the connection ended meanwhile. Never rejects.
  // A second call while one runs (the banner remounted mid-check) shares the
  // running check's outcome instead of leaving its caller waiting on nothing.
  checkSilentRadio() {
    if (!this._silenceCheck) {
      this._silenceCheck = this._runSilenceCheck().finally(() => { this._silenceCheck = null; });
    }
    return this._silenceCheck;
  }

  async _runSilenceCheck() {
    const detector = this._detector;
    const standing = detector
      && detector.state.status === DETECTOR_STATUS.CANDIDATE
      && detector.state.profileId === DEVICE_IDS.ATS_MINI_OFFICIAL
      && this._lastAsk?.evidence === 'silence';
    if (!standing) return 'refused';
    let frame = false;
    const onFrame = () => { frame = true; };
    eventBus.on('serialLog', onFrame);
    const gone = () => this._detector !== detector;
    const candidate = () => detector.state.status === DETECTOR_STATUS.CANDIDATE;
    const answer = () => (detector.state.status === DETECTOR_STATUS.CONFIRMED || frame ? 'identified' : 'answered');
    const toggles = Boolean(this._profile.capabilities?.logToggle);
    try {
      await this._checkWrite('showMemorySlots');
      await this._waitUntil(() => gone() || !candidate(), SILENCE_CHECK_REPLY_MS);
      if (gone()) return 'closed';
      if (candidate()) {
        if (!toggles) return 'noReply';
        await this._checkWrite('toggleLog');
        await this._waitUntil(() => gone() || frame || !candidate(), SILENCE_CHECK_TOGGLE_MS);
        if (gone()) return 'closed';
        if (frame || !candidate()) return answer();
        await this._checkWrite('toggleLog');
        return 'noReply';
      }
      if (detector.state.status !== DETECTOR_STATUS.CONFIRMED) return 'answered';
      await this._waitUntil(() => frame || gone(), SILENCE_CHECK_FRAME_MS);
      if (gone()) return 'closed';
      if (!frame && toggles) await this._checkWrite('toggleLog');
      return 'identified';
    } finally {
      eventBus.off('serialLog', onFrame);
    }
  }

  // One write for checkSilentRadio: resolves once it is written, has failed
  // (the waits see a closed link) or has hung for SILENCE_CHECK_WRITE_MS.
  _checkWrite(name) {
    let timer;
    const written = Promise.resolve()
      .then(() => this.sendCommand(name))
      .catch(() => {});
    const timeout = new Promise(resolve => { timer = setTimeout(resolve, SILENCE_CHECK_WRITE_MS); });
    return Promise.race([written, timeout]).finally(() => clearTimeout(timer));
  }

  // Resolves true as soon as `predicate()` holds, false after `ms`.
  async _waitUntil(predicate, ms) {
    const until = Date.now() + ms;
    while (!predicate()) {
      if (Date.now() >= until) return false;
      await new Promise(resolve => setTimeout(resolve, SILENCE_CHECK_POLL_MS));
    }
    return true;
  }

  // Re-open the currently connected USB port at a different baud rate — the
  // mechanism behind confirming a profile whose rate differs from the one in
  // use. BLE has no line rate to switch, so this only ever applies to the
  // active USB transport; calling
  // it while BLE is active (or disconnected) rejects rather than silently
  // doing nothing, so a caller's `.catch()` sees a real reason.
  async reopenAt(baudRate) {
    if (this.active !== 'usb') {
      throw new Error(t('connection.reopenNotSupported'));
    }
    return this.transports.usb.reopenAt(baudRate);
  }

  // Hands the live SerialPort to a caller that needs to drive it directly —
  // the firmware installer (esptool-js), which must reuse the port the user
  // already granted rather than raising a second browser picker for
  // hardware already connected. Unlike reopenAt above, this is a capability
  // query the installer BRANCHES on, not a user action that failed: BLE
  // cannot be flashed at all, and "disconnected" is just as unflashable, so
  // both report null instead of throwing. UsbSerialTransport.releasePort()
  // does the actual port-level teardown (see there for why it shares one
  // path with disconnect()).
  //
  // The port is only HALF of what disconnect() tears down. This method
  // must also clear the SAME service-level state disconnect() clears
  // (active, _asleep, the detector timer, _detector, _deviceKey, the pacing
  // floor); this was once skipped. Left alone, the 1000 ms
  // detector timer (_startDetectorTimer) keeps ticking against a stale
  // _connectedAtMs on a transport with no port: `tick()`'s own
  // `if (!this._detector)` guard can't stop it, because _detector is still
  // set, and an 'unidentified' verdict landing mid-flash would raise the
  // pacing floor and fire `firmwareDetection`, popping FirmwareBanner back
  // on top of the installer after connectionChange(false) already cleared
  // it. Clearing `active` here also means a SECOND call returns null
  // through the cheap guard below rather than a redundant second teardown.
  //
  // The six clears run BEFORE the transport teardown is
  // awaited, mirroring disconnect()'s own order — clear first, await last —
  // not the reverse. EventBus.emit() (see src/class/EventBus.js) has no
  // try/catch around listener invocation, and _teardown() ends with
  // `eventBus.emit('connectionChange', false)`; a listener that throws
  // there rejects the promise this method awaits. Clearing first means that
  // rejection can no longer leave `active` stuck at 'usb' with the detector
  // timer still armed and the port already dead — the exact state this
  // method exists to eliminate, reached through a different door. The
  // transport reference is captured before the clear because
  // `this.transports.usb` doesn't depend on `this.active`, but
  // `this.activeTransport` does and must not be used here after the clear.
  //
  // @returns {Promise<SerialPort|null>} null when USB is not the active
  //   transport (BLE, or nothing connected at all).
  async releasePortForHandoff() {
    if (this.active !== 'usb') return null;
    const transport = this.transports.usb;
    this.active = null;
    this._asleep = false;
    this._stopDetectorTimer();
    this._detector = null;
    this._deviceKey = null;
    this._syncPacingFloor();
    return transport.releasePort();
  }

  // Starts (or restarts) firmware detection for a freshly connected device.
  // Called once per successful connect() — see there.
  _beginDetection(type) {
    this._connectedAtMs = Date.now();
    this._catProbeSent = false;
    this._lastAsk = null;
    const transport = this.transports[type];
    this._deviceKey = typeof transport.getDeviceKey === 'function' ? transport.getDeviceKey() : null;
    const persisted = readPersistedFirmwareChoice(this._deviceKey);
    const recheck = Boolean(persisted) && isRecheckDue(persisted.checkedAt, Date.now());
    const detector = createFirmwareDetector({ persistedProfileId: persisted?.profileId || null, recheck });
    this._detector = detector;

    const getNowMs = () => Date.now() - this._connectedAtMs;
    const onDecision = decision => this._handleDetectorDecision(decision);
    for (const each of Object.values(this.transports)) each.setDetector(detector, { getNowMs, onDecision });

    if (detector.state.status === DETECTOR_STATUS.CONFIRMED) {
      // A returning device we've already asked about — apply its profile
      // immediately and silently; the banner never appears for it again.
      this.setProfile(detector.state.profileId, { silent: true });
      if (detector.recheckPending) this._startDetectorTimer();
    } else {
      // `this._profile` must not be left exactly as a PREVIOUS connection
      // last set it. Failure mode if it were: confirm Berndt on device A,
      // disconnect, connect device B with no persisted choice for it —
      // this service would keep reporting Berndt (wrong command map live
      // on the wire) while useFirmware() (which DOES reset on
      // `connectionChange`) renders official's controls, and the mismatch
      // could only self-correct once a status frame arrived — but the one
      // action that would produce one (a tune/log-toggle) is itself
      // mis-mapped under the stale profile. A fresh, unconfirmed detection
      // always starts from the default, exactly like useFirmware()'s own
      // disconnect reset.
      this.setProfile(DEFAULT_DEVICE_ID, { silent: true });
      this._startDetectorTimer();
    }
    this._syncPacingFloor();
  }

  // Reacts to a decision from EITHER path: WireDecoder's per-line
  // ingestLine/ingestProbeReply (via the onDecision callback above) or this
  // service's own tick timer below. Both funnel through here so 'auto' and
  // 'probe' are handled in exactly one place.
  //
  // An 'auto' decision must not `return` here without emitting anything: it
  // would silently strand a stale 'ask' banner. If an earlier
  // (wrongly-routed) suspicion had shown "Switch to Berndt firmware" and
  // the detector then self-corrected to a genuine official/Monster frame,
  // nothing would tell the UI the suspicion was resolved — the banner
  // would stay up, offering to reopen a perfectly working connection at the
  // wrong baud rate. Every decision reaches `firmwareDetection`, 'auto'
  // included, so the hook driving the banner can clear a stale ask the
  // moment the detector moves on from it.
  _handleDetectorDecision(decision) {
    if (!decision) return;

    // A remembered choice may be stale: only the person can tell (see
    // FirmwareDetector's RECHECK_SILENCE_MS). Nothing is applied, persisted
    // or sent here; the banner asks.
    if (decision.type === 'recheck') {
      this._stopDetectorTimer();
      eventBus.emit('firmwareDetection', decision);
      return;
    }

    // The same re-check, answered by the radio's own Berndt-shaped output:
    // nothing to ask, apply or store (no new check time either: the device
    // key is shared, see confirmProfile). connect() did not report the
    // remembered choice while it was due, so this reports it.
    if (decision.type === 'kept') {
      this._stopDetectorTimer();
      eventBus.emit('profileConfirmed', { profileId: decision.profileId, provisional: false });
      eventBus.emit('firmwareDetection', decision);
      return;
    }

    if (decision.type === 'auto') {
      // Safe, automatic, silent switch between official and Monster — see
      // setProfile's silent option.
      //
      // This must not persist the automatic decision
      // (`writePersistedFirmwareChoice`) the way an explicit user
      // confirmation does. Doing so is how a wrong persisted choice gets
      // made: Web Serial's only device key is vendor+product id (see
      // UsbSerialTransport.getDeviceKey), shared by every board of the same
      // revision — so the FIRST official/Monster device detected on a
      // machine would silently write a choice that a LATER, physically
      // different device (e.g. a real Berndt radio) would then inherit as
      // CONFIRMED, permanently, with no ask at all. An automatic
      // decision costs nothing to re-derive from the next status frame (it
      // takes one frame, ~500 ms), so there is no benefit to persisting it —
      // only this hazard. Persist ONLY a choice a human actually made — see
      // confirmProfile, the sole remaining writer of this storage.
      this.setProfile(decision.profileId, { silent: true });
      this._stopDetectorTimer();
      this._syncPacingFloor();
      eventBus.emit('firmwareDetection', decision);
      return;
    }

    // The radio answered and no registered fingerprint matched. Three things
    // happen and no more: a terminal line, the pacing floor, and the event
    // the banner rides on.
    //
    // Explicitly NOT: `setProfile` (there is no profile to switch to — the
    // whole point is that nobody knows), `writePersistedFirmwareChoice`
    // (confirmProfile stays the sole writer of that storage, and persisting
    // "unidentified" against a vendor+product key shared by every board of
    // this revision would poison the next radio), and no probe re-send (the
    // probe was answered, just not in a language anything here reads).
    //
    // The detector timer keeps running: an option dump or a real status frame
    // arriving later still self-corrects this to a confirmation, and tick
    // returns null while UNIDENTIFIED, so nothing spams.
    if (decision.type === 'unidentified') {
      this._syncPacingFloor();
      eventBus.emit('addLog', {
        message: t('connection.firmwareUnidentified', {
          seconds: Math.round(UNIDENTIFIED_COMMAND_GAP_MS / 1000),
        }),
      });
      eventBus.emit('firmwareDetection', decision);
      return;
    }

    if (decision.type === 'probe') {
      // Fire-and-forget: a write failure here surfaces through the normal
      // device-lost/read-error paths already wired elsewhere, there is
      // nothing additional to do with it at the call site.
      this.writeRaw('?').catch(() => {});
    }

    if (decision.type === 'ask') this._lastAsk = decision;

    // The silence verdict: also ask whether the radio's port is set to CAT
    // TS-2000 (firmware 2.47+), which looks exactly like silence. Once per
    // connection; harmless to an Ad hoc radio — see CAT_PROBE.
    //
    // The verdict goes out BEFORE the probe: the probe's answer is a later
    // decision ('cat') and must reach the app after the one that caused it.
    // A link that answers inside the write (the fake BLE notifies
    // synchronously) otherwise delivered 'cat' first, and the silence ask's
    // grace timer then replaced the CAT banner with "No reply" 1.5 s later.
    if (decision.type === 'ask' && decision.evidence === 'silence' && !this._catProbeSent) {
      this._catProbeSent = true;
      eventBus.emit('firmwareDetection', decision);
      this.writeRaw(CAT_PROBE).catch(() => {});
      return;
    }

    // 'ask' (and 'probe', so the UI can show "checking firmware…" if it
    // wants to) are not wire-decoding or auto-switching concerns — surface
    // them to the app. FirmwareBanner-driving code owns what happens next.
    eventBus.emit('firmwareDetection', decision);
  }

  _startDetectorTimer() {
    this._stopDetectorTimer();
    this._detectorTimerId = setInterval(() => {
      if (!this._detector) {
        this._stopDetectorTimer();
        return;
      }
      const decision = this._detector.tick(Date.now() - this._connectedAtMs);
      this._handleDetectorDecision(decision);
    }, DETECTOR_TICK_INTERVAL_MS);
  }

  _stopDetectorTimer() {
    if (this._detectorTimerId) {
      clearInterval(this._detectorTimerId);
      this._detectorTimerId = null;
    }
  }

  _applyProfile(device) {
    for (const each of Object.values(this.transports)) each.setProfile(device);
  }

  // Derives the write-spacing floor from the detector's own state and pushes
  // it into BOTH transports, mirroring _applyProfile — a floor on only the
  // active one would vanish on a transport switch, and BLE writes are just
  // as capable of overrunning a firmware nobody has identified.
  //
  // Called from every place the answer can change: detection starting, a
  // decision landing, a user confirmation, a choice reset, and disconnect.
  // Never from the transports themselves — the detector state lives here.
  _syncPacingFloor() {
    const next = pacingFloorMs({
      detectorStatus: this._detector ? this._detector.state.status : null,
      unidentifiedGapMs: UNIDENTIFIED_COMMAND_GAP_MS,
    });
    if (next === this._pacingFloorMs) return;
    this._pacingFloorMs = next;
    this.transports.usb.setPacingFloorMs(next);
    this.transports.ble.setPacingFloorMs(next);
    // Without this the floor is real but invisible: a 5 s wait after a click
    // with nothing on screen saying why is indistinguishable from a hang.
    eventBus.emit('commandGapChanged', { commandGapMs: this.commandGapMs });
  }

  // The spacing the next write will actually respect — the active profile's
  // own gap or the floor, whichever is longer. One number for the UI, so it
  // never has to know the floor exists.
  get commandGapMs() {
    return effectiveGapMs({
      profileGapMs: this._profile.commandGapMs,
      floorMs: this._pacingFloorMs,
    });
  }

  get asleep() {
    return this._asleep;
  }

  get transportType() {
    return this.active;
  }

  // The rate the active link is actually open at — null on BLE (no line
  // rate) and while disconnected. Read by useFirmwareDetection to decide
  // whether a confirmed profile needs a reopen at all.
  get baudRate() {
    return this.activeTransport ? this.activeTransport.baudRate : null;
  }

  /** The open port is not a USB device, so probably not the radio (UsbSerialTransport). */
  get portLacksUsbId() {
    return this.activeTransport?.portLacksUsbId === true;
  }

  get connected() {
    return this.activeTransport ? this.activeTransport.connected : false;
  }

  get screenshotMode() {
    return this.activeTransport ? this.activeTransport.screenshotMode : false;
  }

  set screenshotMode(value) {
    if (this.activeTransport) {
      this.activeTransport.screenshotMode = value;
    }
  }

  // Cancels a live screenshot capture — the Cancel control shown during
  // Berndt's slow binary transfer, but harmless to call for a hex capture
  // too. The actual work — flipping `screenshotMode` off AND
  // clearing WireDecoder's own in-flight state together — lives in
  // cancelScreenshotOnTransport (src/services/transports/cancelScreenshot.js),
  // an import-free module reachable from the plain-Node test suite. (This
  // file is reachable from that suite too now — see the relative-import
  // header comment at the top of this file — but cancelScreenshotOnTransport
  // needs no imports at all, which is a simpler bar to clear and the reason
  // it stayed split out rather than moving back in here.) See that module's
  // own comment for why both halves have to happen together. No-op when
  // nothing is connected.
  cancelScreenshot() {
    cancelScreenshotOnTransport(this.activeTransport);
  }

  get writer() {
    return this.activeTransport ? this.activeTransport.writer : null;
  }

  async connect(type = 'usb', opts = {}) {
    if (!this.transports[type]) {
      eventBus.emit('addLog', { message: t('connection.unknownTransportType', { type }) });
      return false;
    }
    if (this.active && this.active !== type) {
      await this.disconnect();
    }
    // Re-connecting the already-active transport would call requestPort()
    // again and orphan the open port with its locks still held. The UI
    // disables Connect while connected, but the service must defend itself.
    if (this.active === type && this.connected) {
      // Say so again: a caller asking to connect over an open port holds a
      // stale "disconnected" view (see useSerial), and this resyncs it.
      eventBus.emit('connectionChange', true);
      return true;
    }
    // connectStart / connectDone: the one pair of events the analytics
    // tracker needs to time an attempt and tell a cancel from a failure.
    eventBus.emit('connectStart', { transport: type });
    forgetRadio();
    const ok = await this.transports[type].connect(opts);
    this.active = ok ? type : null;
    if (ok) {
      this._asleep = false;
      eventBus.off('serialLog', this._onDialFrame);
      eventBus.on('serialLog', this._onDialFrame);
      this._beginDetection(type);
      // `profileId` only when the detector already trusts it (a persisted,
      // confirmed choice); the default profile set in _beginDetection is not.
      // Nor is a remembered choice due for a re-check: the radio may run
      // other firmware now. Its answer comes later — an 'auto' decision,
      // 'kept', or the person's Keep (both emit profileConfirmed).
      const detector = this._detector;
      const trusted = detector?.state.status === DETECTOR_STATUS.CONFIRMED && !detector.recheckPending
        ? detector.state.profileId
        : null;
      eventBus.emit('connectDone', { transport: type, ok: true, deviceKey: this._deviceKey, profileId: trusted });
      // After detection, so a restored profile's own gate is the one named.
      // A 5 s dead UI with no explanation is indistinguishable from a hang.
      if (this._profile.commandGapMs > 0) {
        eventBus.emit('addLog', {
          message: t('connection.pacedDeviceNotice', {
            seconds: Math.round(this._profile.commandGapMs / 1000),
          }),
        });
      }
    } else {
      eventBus.emit('connectDone', { transport: type, ok: false, deviceKey: null });
    }
    return ok;
  }

  // The demo: a simulated radio as a third transport (src/demo). The caller
  // brings the instance, so this file, on every page, never loads it. The
  // firmware is known, not detected: the detector starts confirmed, asks
  // nothing and stores nothing. No connectStart / connectDone either: a demo
  // is not a connection, and the analytics count those.
  async connectDemo(transport) {
    if (this.active) return false;
    forgetRadio();
    this.transports.demo = transport;
    this.active = 'demo';
    this._asleep = false;
    this._deviceKey = null;
    this._detector = createFirmwareDetector({ persistedProfileId: DEVICE_IDS.ATS_MINI_OFFICIAL, recheck: false });
    transport.setDetector(this._detector, {});
    this.setProfile(DEVICE_IDS.ATS_MINI_OFFICIAL, { silent: true });
    transport.setProfile(this._profile);
    this._syncPacingFloor();
    eventBus.off('serialLog', this._onDialFrame);
    eventBus.on('serialLog', this._onDialFrame);
    // Before the connection is announced: whoever hears of it can ask.
    setDemoStatus('active');
    return transport.connect();
  }

  async disconnect() {
    const active = this.activeTransport;
    const demo = this.active === 'demo';
    this.active = null;
    this._asleep = false;
    this._stopDetectorTimer();
    this._detector = null;
    this._deviceKey = null;
    this._dialGuard.forget();
    this._dialRefusalLogged = false;
    eventBus.emit('dialVolume', this._dialGuard.state);
    // No detector, no floor — the next connection's first click must not
    // wait out a pace that belonged to a radio that is no longer there.
    this._syncPacingFloor();
    try {
      if (active) await active.disconnect();
    } finally {
      if (demo) {
        delete this.transports.demo;
        setDemoStatus('idle');
      }
    }
  }

  async sendCommand(name, { volumeKey } = {}) {
    if (isVolumeCommand(name) && this._volumeLock.refuses(volumeKey)) {
      this._refuseVolume(name);
      return false;
    }
    if (isRotateCommand(name)) {
      if (this._dialGuard.refuses()) {
        this._refuseDial(name);
        return false;
      }
      this._dialGuard.noteRotate(name === 'right' ? 1 : -1);
    }
    const transport = this.activeTransport;
    if (!transport) {
      eventBus.emit('addLog', { message: t('connection.cannotSendCommand') });
      return;
    }
    if (name === 'sleepOn') this._asleep = true;
    else if (name === 'sleepOff') this._asleep = false;
    return transport.sendCommand(name);
  }

  // `opts` is forwarded verbatim (minus `volumeKey`) — `{ paced: false }` is
  // the diagnostic opt-out out of a gated firmware's write spacing
  // (ProtocolProbe).
  //
  // A volume press ('V' / 'v') THROWS VolumeLockedError while the volume is
  // locked, unless `opts.volumeKey` is the lock's key; the key never reaches
  // the transport.
  async writeRaw(char, opts) {
    const { volumeKey, ...transportOpts } = opts ?? {};
    if (isVolumeWrite(char, this._profile) && this._volumeLock.refuses(volumeKey)) {
      this._refuseVolume(char === 'V' || char === this._profile.commands?.volumeUp ? 'volumeUp' : 'volumeDown');
      throw new VolumeLockedError(this._volumeLock.state.level);
    }
    // A dial turn THROWS DialVolumeError while the radio's dial controls the
    // volume (official 2.49+, see dialGuard.js): a scan or seek stops there.
    if (isRotateWrite(char, this._profile)) {
      const right = char === this._profile.commands.right;
      if (this._dialGuard.refuses()) {
        this._refuseDial(right ? 'right' : 'left');
        throw new DialVolumeError(t('connection.dialVolumeError'));
      }
      this._dialGuard.noteRotate(right ? 1 : -1);
    }
    const transport = this.activeTransport;
    if (!transport) {
      throw new Error(t('connection.cannotWrite'));
    }
    return transport.writeRaw(char, opts === undefined ? undefined : transportOpts);
  }

  // Optional raw-byte observation point, ahead of WireDecoder (ProtocolProbe,
  // src/components/ProtocolProbe/ProtocolProbe.js). `fn` is called with each
  // chunk exactly as read from the transport — before any line assembly,
  // hex-only filtering, or decoding WireDecoder does — so a diagnostic tool
  // can see bytes the app's own parsing would otherwise drop or merge.
  // `setRawTap(null)` removes it. Wired into both transport instances up
  // front (not just the currently-active one) so the tap survives a
  // transport switch made after it was set. When `fn` is null the read loop
  // does exactly one falsy check per chunk and nothing else — this runs for
  // every user on every byte, tap or no tap.
  setRawTap(fn) {
    for (const each of Object.values(this.transports)) each.setRawTap(fn);
  }
}

const connectionService = new ConnectionService();
export default connectionService;
