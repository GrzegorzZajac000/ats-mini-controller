// Relative imports with an explicit `.js` extension throughout: this module
// is reachable from a plain-Node test script (scripts/test-devices.mjs),
// which has no resolver for the `@/` alias. See src/devices/registry.js
// for the established pattern.
import eventBus from '../../class/EventBus.js';
import { getFirmwareType, formatFirmwareVersion } from '../../const/firmware.js';
import { noteRadio } from '../../const/radioTraits.js';
import { t } from '../../i18n/t.js';
import { getDevice, DEFAULT_DEVICE_ID } from '../../devices/registry.js';
import { DETECTOR_STATUS, isBerndtFingerprint, CAT_ERROR_REPLY_RE } from '../FirmwareDetector.js';
import { readBmpFileSize } from '../../functions/bytesToBmpDataUrl.js';

/**
 * Stateful wire-level decoder shared by every transport.
 *
 * Transports decode bytes → text and call `ingest(text, screenshotMode)`
 * for a HEX screenshot (Monster, official before 2.41) or ordinary line
 * traffic — OR call `ingestBytes(uint8array)` directly, bypassing text
 * decoding entirely, for a BINARY screenshot (Berndt, official 2.41+,
 * `screenshotMode === 'binary'`; see UsbSerialTransport/BleTransport,
 * which choose the path).
 * - In hex screenshot mode this accumulates hex text and emits
 *   `screenshotEnd` (a string) after `screenshotTimeoutMs` of inactivity —
 *   there is no declared length, so inactivity IS the end-of-transfer
 *   signal.
 * - In binary screenshot mode (`ingestBytes`) this accumulates raw bytes
 *   and emits `screenshotEnd` (a Uint8Array) the moment the byte count
 *   DECLARED IN THE BMP HEADER (bytes 2-5, little-endian — see
 *   src/functions/bytesToBmpDataUrl.js's readBmpFileSize) has been
 *   received. A long, profile-supplied inactivity timeout
 *   (capabilities.screenshotBinaryTimeoutMs) stays only as a safety net for
 *   a transfer that genuinely stalls — the short hex `screenshotTimeoutMs`
 *   (200/500 ms) would truncate a live 9600-baud transfer at its first gap.
 * - Otherwise it line-buffers across reads and delegates each reassembled
 *   line to the active firmware profile's `classifyLine`, emitting
 *   `memorySlot`, `serialLog`, and `addLog` events 1:1 with the legacy
 *   SerialService. Line reassembly, the raw-line terminal mirror, and the
 *   hex/theme suppression heuristics below are transport concerns and stay
 *   firmware-agnostic — only the classify → parse → emit step is delegated.
 *
 * Carrying this in one place keeps the divergence between USB and BLE
 * transports at the wire layer; the rest of the app stays unchanged.
 */
// Emit a progress event roughly every PROGRESS_EMIT_HEX_INTERVAL hex
// characters received (≈ half that many binary bytes). The interval is a
// compromise: fine enough that the UI ticks visibly during a slow BLE
// transfer, coarse enough that we do not spam React with renders.
const PROGRESS_EMIT_HEX_INTERVAL = 4096;

// Same reasoning as PROGRESS_EMIT_HEX_INTERVAL, sized in bytes directly
// since a binary transfer (Berndt) has no hex text to count — roughly one
// tick every 2 s at 9600 baud, comfortably inside the 6 s stuck-capture
// watchdog (config.screenshot.watchdogMs) that progress events re-arm.
const PROGRESS_EMIT_BINARY_BYTE_INTERVAL = 2048;

// Fallback safety-net duration for a binary screenshot transfer, used only
// if the active profile does not declare its own
// capabilities.screenshotBinaryTimeoutMs. Every profile that actually sets
// capabilities.screenshot = 'binary-bmp' is expected to declare a real
// value (see berndt.js) — this constant only guards against ever leaving a
// binary capture with no timeout at all.
const DEFAULT_BINARY_SAFETY_TIMEOUT_MS = 15000;

// Hard cap on the partial-line buffer. With a mismatched baud rate the input
// is binary garbage with no newlines, so the buffer would otherwise grow
// without bound. 64 kB is far beyond any legitimate device line.
const MAX_LINE_BUFFER_CHARS = 64 * 1024;

// Rate limit for raw `Received:` terminal entries — garbage input that does
// contain newlines would otherwise flood the log.
const RECEIVED_LOG_WINDOW_MS = 1000;
const RECEIVED_LOG_MAX_PER_WINDOW = 20;

// Hex/whitespace character classifier, hot-path inline for screenshot mode.
const isHexChar = code =>
  (code >= 48 && code <= 57) ||  // 0-9
  (code >= 65 && code <= 70) ||  // A-F
  (code >= 97 && code <= 102);   // a-f

// Bytes needed to recognise the start of a BMP: the 'BM' magic and the
// 4-byte little-endian file size.
const BMP_SYNC_BYTES = 6;

// Decodes the text that precedes a binary screenshot. Official firmware
// prints a status frame in the same loop pass that reads `c`
// (the status tick runs before the command), so that
// line can arrive after the transport already switched to binary mode.
const preambleDecoder = new TextDecoder();

/**
 * Where a BMP starts in `bytes`. A start is 'BM' followed by a file size
 * whose top byte is zero: a screen capture is far below 16 MiB, and text
 * never carries a zero byte, so a status line that happens to contain "BM"
 * cannot pass for one. Only the size field is trusted, the same field that
 * ends the capture (readBmpFileSize).
 * @param {Uint8Array} bytes
 * @returns {{index: number, complete: boolean}} `index` -1 means no start
 *   is possible; `complete` false means the candidate at `index` needs more
 *   bytes before it can be checked.
 */
function findBmpStart(bytes) {
  for (let i = 0; i < bytes.length - 1; i++) {
    if (bytes[i] !== 0x42 || bytes[i + 1] !== 0x4d) continue;
    if (bytes.length - i < BMP_SYNC_BYTES) return { index: i, complete: false };
    if (bytes[i + 5] === 0) return { index: i, complete: true };
  }
  if (bytes.length > 0 && bytes[bytes.length - 1] === 0x42) return { index: bytes.length - 1, complete: false };
  return { index: -1, complete: false };
}

// Joins accumulated binary chunks into one Uint8Array, up to `len` bytes.
// A chunk may run past `len` (the final one can carry both the last pixel
// bytes AND whatever the device sends right after) — anything beyond `len`
// is left out of the image, which holds exactly the BMP's declared size
// (ingestBytes hands that excess to the line path).
function concatUint8Arrays(chunks, len) {
  const out = new Uint8Array(len);
  let offset = 0;
  for (const chunk of chunks) {
    if (offset >= len) break;
    const take = Math.min(chunk.length, len - offset);
    out.set(chunk.subarray(0, take), offset);
    offset += take;
  }
  return out;
}

class WireDecoder {
  constructor(screenshotTimeoutMs) {
    this.screenshotTimeoutMs = screenshotTimeoutMs;
    // Defaults to the official profile so an unconfigured decoder (every
    // decoder before ConnectionService gained profile support) behaves
    // exactly as it did when this file hard-coded the official wire format.
    this._profile = getDevice(DEFAULT_DEVICE_ID);
    this._lineBuffer = '';
    this._firmwareLogged = false;
    this._overflowWarned = false;
    this._receivedWindowStart = 0;
    this._receivedCount = 0;
    this._receivedSuppressed = 0;
    this._screenshotChunks = [];
    this._screenshotCleanLen = 0;
    this._screenshotProgressLastEmit = 0;
    this._screenshotTimeout = null;
    // Binary (BMP) screenshot accumulator — Berndt. Separate from
    // the hex fields above: the two screenshot modes never run at once (one
    // profile's capabilities.screenshot is either 'hex' or 'binary-bmp',
    // never both), but keeping them apart means cancelScreenshot()/reset()
    // can clear either shape without guessing which one was active.
    this._binaryChunks = [];
    this._binaryReceivedLen = 0;
    this._binaryExpectedSize = null; // from the BMP header, once known
    this._binaryProgressLastEmit = 0;
    this._binaryTimeout = null;
    // Until the BMP start is found (see findBmpStart), incoming bytes are
    // preamble text; `_binaryPending` holds a possible start that has not
    // fully arrived yet.
    this._binarySynced = false;
    this._binaryPending = null;
    // Optional firmware-detection state machine (src/services/FirmwareDetector.js)
    // — see setDetector's own doc comment. null until ConnectionService wires
    // one in (e.g. a bare WireDecoder built directly, as this file's own
    // test suite does, behaves exactly as before: no cross-profile
    // switching of any kind).
    this._detector = null;
    this._getNowMs = () => 0;
    this._onDecision = null;
    // Sparse-status aggregator (Berndt) — see
    // _resetAggregator()'s own comment for why this exists and when it is
    // (re)created.
    this._aggregator = null;
    this._lastAggregatorSnapshotJson = null;
    this._resetAggregator();
  }

  setScreenshotTimeoutMs(ms) {
    this.screenshotTimeoutMs = ms;
  }

  // Which firmware profile decides what a reassembled line means. Does not
  // touch buffering/suppression state — those are transport concerns and
  // survive a profile switch untouched. DOES reset the sparse-status
  // aggregator (see _resetAggregator) — a profile ACTIVATION is exactly
  // the boundary a stale aggregator reading must never cross. This is
  // called only when the profile actually changes (or is pushed for the
  // first time) — see ConnectionService.setProfile's own no-op guard — so
  // recreating the aggregator unconditionally here is cheap and correct,
  // never a per-line cost.
  setProfile(profile) {
    this._profile = profile;
    this._resetAggregator();
  }

  // (Re)creates the sparse-status aggregator for whichever profile is
  // CURRENTLY active (`this._profile` — not an argument, so this can also
  // be called from reset() without knowing the profile ahead of time).
  // `null` for a profile with no `createStatusAggregator` (official,
  // Monster — they have a real frame instead). A stale aggregator
  // surviving a profile re-activation or a fresh connection would show a
  // PREVIOUS session's RSSI/SNR/RadioText as if it were the current one —
  // never zero, but also never allowed to be stale. Called from both
  // setProfile() (profile changed) and reset()
  // (called by both transports on connect() AND disconnect() — see
  // UsbSerialTransport/BleTransport), which is what "reset it when the
  // profile changes or the connection drops" means in practice.
  _resetAggregator() {
    this._aggregator = typeof this._profile.createStatusAggregator === 'function'
      ? this._profile.createStatusAggregator()
      : null;
    this._lastAggregatorSnapshotJson = null;
  }

  // Wires in the FirmwareDetector state machine that replaced this file's
  // old `_detectProfileFor` shortcut (any registered profile's
  // parseStatusLine could silently take over). That shortcut could never be
  // extended to Berndt (a command-vocabulary COLLISION, not a superset),
  // which is the whole reason the detector exists — see FirmwareDetector.js's
  // own header comment.
  //
  // `getNowMs()` returns milliseconds elapsed since the connection started
  // (the detector's own clock convention — see that file). `onDecision(decision)`
  // is called for every non-null decision the detector returns from a line;
  // this file does not act on 'ask'/'probe' itself (banner rendering and
  // sending the probe character are not wire-decoding concerns) — it only
  // applies 'auto' to `this._profile` so the SAME line can be re-classified
  // immediately, without waiting for the caller's callback to loop back
  // in a way this synchronous per-line loop can't observe. The caller is
  // still told about every decision (including 'auto') so it can, e.g.,
  // update the outgoing command map on the transport and persist the
  // choice — see ConnectionService.
  setDetector(detector, { getNowMs, onDecision } = {}) {
    this._detector = detector || null;
    this._getNowMs = typeof getNowMs === 'function' ? getNowMs : () => 0;
    this._onDecision = typeof onDecision === 'function' ? onDecision : null;
  }

  // Text/hex path — see this class's own doc comment for how this differs
  // from ingestBytes() below. `screenshotMode` is truthy for ANY screenshot
  // (today only ever `'hex'` reaches this method; `'binary'` bypasses it
  // entirely at the transport, since binary bytes must never pass through a
  // text decoder — see UsbSerialTransport/BleTransport).
  ingest(text, screenshotMode) {
    if (!text) return;
    if (screenshotMode) {
      this._ingestScreenshot(text);
    } else {
      this._ingestText(text);
    }
  }

  // Binary (BMP) screenshot path — Berndt, official 2.41+. Called directly
  // by a transport instead of ingest() whenever `screenshotMode === 'binary'`,
  // with the raw bytes exactly as read (already copied by the caller — BYOB
  // reclaims its buffer on the next read, so this method retains `bytes`
  // across calls and must never be handed a view that gets mutated out from
  // under it).
  //
  // Completion is driven by the byte count DECLARED IN THE BMP HEADER
  // (bytes 2-5, little-endian — readBmpFileSize), not by inactivity: at
  // 9600 baud a single capture takes ~170 s, and the short hex
  // screenshotTimeoutMs (200/500 ms) would truncate it at the very first
  // gap between reads. The profile-supplied `screenshotBinaryTimeoutMs`
  // stays only as a long safety net for a transfer that genuinely stalls.
  ingestBytes(bytes) {
    if (!bytes || bytes.length === 0) return;
    if (this._binaryTimeout) {
      clearTimeout(this._binaryTimeout);
      this._binaryTimeout = null;
    }

    // Everything before the BMP start is text the radio sent before the
    // image (a status frame, on official 2.41+): it goes down the line path
    // instead of into the image, where it would shift the header off byte
    // 0 and leave the declared size unreadable. Preamble bytes are not
    // progress — useScreenshot's watchdog still sees "no image yet".
    if (!this._binarySynced) {
      const pending = this._binaryPending
        ? concatUint8Arrays([this._binaryPending, bytes], this._binaryPending.length + bytes.length)
        : bytes;
      const { index, complete } = findBmpStart(pending);
      const textEnd = index === -1 ? pending.length : index;
      if (textEnd > 0) this._ingestText(preambleDecoder.decode(pending.subarray(0, textEnd)));
      if (!complete) {
        this._binaryPending = index === -1 ? null : pending.subarray(index);
        return;
      }
      this._binaryPending = null;
      this._binarySynced = true;
      bytes = pending.subarray(index);
    }

    const wasEmpty = this._binaryChunks.length === 0;
    this._binaryChunks.push(bytes);
    this._binaryReceivedLen += bytes.length;

    // The header (and therefore the declared total) is only known once at
    // least 6 bytes have arrived — see readBmpFileSize. Checked once per
    // call until resolved. A non-BMP stream (wrong baud rate, garbage) never
    // gets here at all: it never syncs above, so the capture ends through
    // useScreenshot's watchdog, exactly like a hex capture that never
    // starts.
    if (this._binaryExpectedSize == null && this._binaryReceivedLen >= 6) {
      this._binaryExpectedSize = readBmpFileSize(concatUint8Arrays(this._binaryChunks, 6));
    }

    if (
      wasEmpty ||
      this._binaryReceivedLen - this._binaryProgressLastEmit >= PROGRESS_EMIT_BINARY_BYTE_INTERVAL
    ) {
      this._binaryProgressLastEmit = this._binaryReceivedLen;
      // Same event, same `bytesReceived` field, the hex path already emits
      // — the 6 s stuck-capture watchdog (useScreenshot.js) re-arms off
      // that field alone and must keep doing so unmodified. `totalBytes` is
      // an ADDITION, not a shape change: null until the header resolves,
      // then the BMP's declared size for the rest of this capture.
      eventBus.emit('screenshotProgress', {
        bytesReceived: this._binaryReceivedLen,
        totalBytes: this._binaryExpectedSize,
      });
    }

    if (this._binaryExpectedSize != null && this._binaryReceivedLen >= this._binaryExpectedSize) {
      // Whatever came after the image in this same read is text the radio
      // sent next (a status frame, the `$` dump asked for during the
      // capture): it goes down the line path after the image is emitted,
      // instead of being cut off with the image's excess. Earlier reads
      // were all short of the declared size, so the excess is all in this one.
      const excess = this._binaryReceivedLen - this._binaryExpectedSize;
      const tail = excess > 0 ? bytes.subarray(bytes.length - excess) : null;
      this._flushBinary();
      if (tail) this._ingestText(preambleDecoder.decode(tail));
      return;
    }

    const timeoutMs = this._profile.capabilities?.screenshotBinaryTimeoutMs || DEFAULT_BINARY_SAFETY_TIMEOUT_MS;
    this._binaryTimeout = setTimeout(() => this._flushBinary(), timeoutMs);
  }

  // Emits the accumulated binary capture (truncated to the declared BMP
  // size, if known — see concatUint8Arrays) and clears the accumulator.
  // Called either because the declared size was reached (ingestBytes above)
  // or because the safety-net timeout fired on a stalled transfer. A no-op
  // if nothing was ever received (e.g. cancelScreenshot() already cleared
  // the state before this timer got a chance to fire).
  _flushBinary() {
    if (this._binaryTimeout) clearTimeout(this._binaryTimeout);
    this._binaryTimeout = null;
    const chunks = this._binaryChunks;
    const receivedLen = this._binaryReceivedLen;
    const expectedSize = this._binaryExpectedSize;
    this._binaryChunks = [];
    this._binaryReceivedLen = 0;
    this._binaryExpectedSize = null;
    this._binaryProgressLastEmit = 0;
    this._binarySynced = false;
    this._binaryPending = null;
    if (receivedLen === 0) return;
    const finalLen = expectedSize != null ? Math.min(receivedLen, expectedSize) : receivedLen;
    eventBus.emit('screenshotEnd', concatUint8Arrays(chunks, finalLen));
  }

  // Discards whichever screenshot accumulator (hex or binary) is currently
  // in flight, silently — no `screenshotEnd`/`screenshotProgress` event.
  // Called by ConnectionService.cancelScreenshot() when the user cancels a
  // live capture (the Cancel control, shown for Berndt's binary
  // transfer). This is NOT the same as flipping a transport's
  // `screenshotMode` flag off on its own: that alone stops FUTURE bytes
  // from being fed to ingestBytes(), but leaves any already-armed
  // `_binaryTimeout` pending — it would otherwise fire minutes later (its
  // whole purpose is to be long) and emit a stale, partial `screenshotEnd`
  // for a capture the user already dismissed. Safe to call even when
  // nothing is in flight (both accumulators are simply already empty).
  cancelScreenshot() {
    if (this._screenshotTimeout) clearTimeout(this._screenshotTimeout);
    this._screenshotTimeout = null;
    this._screenshotChunks = [];
    this._screenshotCleanLen = 0;
    this._screenshotProgressLastEmit = 0;

    if (this._binaryTimeout) clearTimeout(this._binaryTimeout);
    this._binaryTimeout = null;
    this._binaryChunks = [];
    this._binaryReceivedLen = 0;
    this._binaryExpectedSize = null;
    this._binaryProgressLastEmit = 0;
    this._binarySynced = false;
    this._binaryPending = null;
  }

  reset() {
    // Shares its clearing logic with cancelScreenshot() (both accumulators,
    // both timers) — reset() additionally clears line-buffer/logging state
    // cancelScreenshot() must leave alone (a mid-connection cancel is not a
    // reconnect).
    this.cancelScreenshot();
    this._lineBuffer = '';
    this._firmwareLogged = false;
    this._overflowWarned = false;
    this._receivedWindowStart = 0;
    this._receivedCount = 0;
    this._receivedSuppressed = 0;
    // Called by both transports on connect() AND disconnect() — a fresh
    // aggregator here is what stops a previous session's Berndt readings
    // from surviving into a new connection (see _resetAggregator's comment).
    this._resetAggregator();
  }

  _ingestScreenshot(text) {
    // Push raw chunks and defer the join/strip work until flush. The
    // firmware emits only ASCII hex chars and whitespace during a
    // screenshot, so running a regex on each ~40-byte notify is wasted
    // work — handleScreenshotData strips whitespace in one pass at the
    // end. We do scan char codes here to drive a progress event, which
    // costs an order of magnitude less than `.match(...)`.
    // First chunk of this screenshot? Emit progress immediately so the
    // useScreenshot watchdog learns data has started without waiting a full
    // PROGRESS_EMIT_HEX_INTERVAL (which on a slow link could exceed it).
    const wasEmpty = this._screenshotChunks.length === 0;
    this._screenshotChunks.push(text);

    let cleanInChunk = 0;
    for (let i = 0; i < text.length; i++) {
      if (isHexChar(text.charCodeAt(i))) cleanInChunk++;
    }
    this._screenshotCleanLen += cleanInChunk;

    if (
      wasEmpty ||
      this._screenshotCleanLen - this._screenshotProgressLastEmit >=
        PROGRESS_EMIT_HEX_INTERVAL
    ) {
      this._screenshotProgressLastEmit = this._screenshotCleanLen;
      eventBus.emit('screenshotProgress', {
        bytesReceived: Math.floor(this._screenshotCleanLen / 2),
      });
    }

    if (this._screenshotTimeout) clearTimeout(this._screenshotTimeout);
    this._screenshotTimeout = setTimeout(() => {
      const chunks = this._screenshotChunks;
      this._screenshotChunks = [];
      this._screenshotCleanLen = 0;
      this._screenshotProgressLastEmit = 0;
      this._screenshotTimeout = null;
      if (chunks.length > 0) {
        eventBus.emit('screenshotEnd', chunks.join(''));
      }
    }, this.screenshotTimeoutMs);
  }

  // Rate-limited raw-line mirror to the terminal; suppressed lines are
  // summarized once per window so the user knows data kept flowing.
  _logReceived(line) {
    const now = Date.now();
    if (now - this._receivedWindowStart >= RECEIVED_LOG_WINDOW_MS) {
      if (this._receivedSuppressed > 0) {
        eventBus.emit('addLog', {
          message: t('connection.receivedLineSuppressed', { count: this._receivedSuppressed }),
        });
      }
      this._receivedWindowStart = now;
      this._receivedCount = 0;
      this._receivedSuppressed = 0;
    }
    if (this._receivedCount < RECEIVED_LOG_MAX_PER_WINDOW) {
      this._receivedCount++;
      eventBus.emit('addLog', { message: t('connection.received', { line }) });
    } else {
      this._receivedSuppressed++;
    }
  }

  _ingestText(text) {
    this._lineBuffer += text;
    const segments = this._lineBuffer.split(/\r?\n/);
    this._lineBuffer = segments.pop() || '';

    // A Kenwood CAT reply carries no line ending, so the CAT probe's answer
    // (`?;`, see FirmwareDetector's CAT_PROBE) would wait here for a newline
    // that never comes. A partial line made of nothing but such replies is
    // taken whole; the detector ignores it unless it follows the silence
    // verdict. Ad hoc output never ends a chunk on `?;`.
    if (CAT_ERROR_REPLY_RE.test(this._lineBuffer)) {
      const reply = this._lineBuffer;
      this._lineBuffer = '';
      this._logReceived(reply);
      const decision = this._detector ? this._detector.ingestCatReply() : null;
      if (decision && this._onDecision) this._onDecision(decision);
    }

    // Mismatched baud rate produces binary garbage with no newlines — the
    // leftover would grow forever. Drop it and warn once per connection.
    if (this._lineBuffer.length > MAX_LINE_BUFFER_CHARS) {
      this._lineBuffer = '';
      if (!this._overflowWarned) {
        this._overflowWarned = true;
        eventBus.emit('addLog', {
          message: t('connection.noLineBreaksWarning'),
        });
      }
    }

    for (const segment of segments) {
      const line = segment.trim();
      if (!line) continue;

      // Heuristic: lines made purely of hex chars are screenshot remnants and
      // stay out of the terminal. A genuine device message that happens to be
      // all-hex (e.g. "DEAD BEEF") would be hidden too — acceptable trade-off.
      //
      // This heuristic must NOT apply to a sparse-status profile (Berndt).
      // Its AM fragment `RSSI\tSNR` (e.g. "28\t12") is nothing but hex
      // digits and a tab — pure whitespace+hex by the same regex — so a
      // Berndt user watching the terminal would see almost nothing. Berndt
      // has no text-mode screenshot leftovers to guard against here in the
      // first place: its screenshot is raw binary, handled by a wholly
      // separate `ingestBytes()`-shaped path, never `_ingestText`'s
      // hex-line suppression.
      //
      // The check above only fires once the profile is ALREADY confirmed
      // sparse — but the very fingerprint that's SUPPOSED to trigger that
      // confirmation (the FirmwareDetector 'ask' decision below) arrives
      // while the active profile is still the pre-confirmation default
      // (official, never sparse), so it would be hidden from the terminal
      // exactly when the user needs to see it: the banner asks "is this a
      // Berndt radio?" with the evidence invisible until after they answer.
      // `isBerndtFingerprint` is the SAME shape FirmwareDetector.js itself
      // uses to raise that ask (a tab-separated RSSI/SNR pair, or a
      // `slot,freq,band,mode,bfo` memory dump) — letting it through here
      // regardless of which profile is currently active does not weaken
      // genuine hex-screenshot suppression: neither shape can be produced
      // by a real hex remnant (no tab, no comma-separated layout), the same
      // claim FirmwareDetector.js's own header comment already relies on.
      const isHexData = (this._profile.capabilities?.statusStream !== 'sparse')
        && !isBerndtFingerprint(line)
        && /^[0-9a-fA-F\s]+$/.test(line);
      // Theme dumps (`Color theme <name>: x0001x0002…`) MUST NOT be emitted
      // per raw chunk: over BLE each ~40-byte notify carries only a slice of
      // the 44-colour string, so the theme editor would only ever see the
      // last fragment (G8PTN #7 — "only the first 7 colours of the last row").
      // They are handled below from the reassembled line instead. Logging
      // works on reassembled lines too, so a BLE status frame shows as one
      // terminal entry instead of several fragments.
      const isThemeData = line.includes('Color theme') || /x[0-9a-fA-F]{4}/.test(line);
      if (!isHexData && !isThemeData) {
        this._logReceived(line);
      }

      // Feed every reassembled line to the firmware detector, regardless of
      // whether the active profile already classifies it — this is what
      // lets the detector notice "official is confirmed" even though
      // official is also this decoder's unconfirmed DEFAULT profile (i.e.
      // classifyLine would already succeed below without the detector's
      // help), and it's what starts the ambiguity clock ticking down for
      // real. While AMBIGUOUS (a probe was just sent — see
      // ConnectionService), the next line is the probe's reply, not
      // ordinary traffic, so it goes to ingestProbeReply instead of
      // ingestLine (see FirmwareDetector.js's rule 6).
      if (this._detector) {
        const now = this._getNowMs();
        const decision = this._detector.state.status === DETECTOR_STATUS.AMBIGUOUS
          ? this._detector.ingestProbeReply(line, now)
          : this._detector.ingestLine(line, now);
        if (decision) {
          // Bypasses setProfile()/_resetAggregator() deliberately: 'auto'
          // can only ever name AUTO_SAFE_PROFILE_IDS (official/Monster —
          // see FirmwareDetector.js), neither of which has an aggregator,
          // so there is nothing stale to reset here. Berndt is never
          // reached through this path; only ConnectionService.confirmProfile
          // (an explicit user action, always through the real setProfile())
          // can activate it.
          if (decision.type === 'auto') this._profile = getDevice(decision.profileId);
          if (this._onDecision) this._onDecision(decision);
        }
      }

      // Firmware-specific meaning of this line is delegated to the active
      // profile — classifyLine's own doc comment (see
      // src/devices/atsMini/AtsMiniDevice.js) preserves the same
      // memory → status → theme precedence this used to check inline.
      // `line` is already trimmed above; classifyLine/parseMemoryLine do
      // not trim their input themselves. `this._profile` may have just
      // changed one line up (an 'auto' decision from the detector), which
      // is exactly why this read happens after, not before, that block.
      const classification = this._profile.classifyLine(line);
      if (!classification) {
        // A sparse-status profile (Berndt) has no memory/status/theme line
        // for classifyLine to recognise — its status arrives only as
        // fragments a stateFUL aggregator has to merge. Route anything
        // classifyLine didn't already claim to that profile's own
        // aggregator, so the "does the app know Berndt is active" question
        // stops depending entirely on a frame that will never exist. See
        // _ingestSparseFragment for the emit-on-change and
        // profile-id-carrying behaviour this needs.
        this._ingestSparseFragment(line);
        continue;
      }

      switch (classification.kind) {
        case 'memory': {
          const slot = this._profile.parseMemoryLine(classification.payload);
          if (slot) {
            noteRadio(slot);
            eventBus.emit('memorySlot', slot);
          }
          break;
        }
        case 'status': {
          const serialLogData = this._profile.parseStatusLine(classification.payload);
          if (serialLogData) {
            noteRadio({ mode: serialLogData.mode, band: serialLogData.bandName });
            const firmwareType = getFirmwareType(serialLogData.version);
            const enriched = { ...serialLogData, firmwareType, profileId: this._profile.id };
            if (!this._firmwareLogged && firmwareType) {
              this._firmwareLogged = true;
              eventBus.emit('addLog', {
                message: t('connection.firmwareDetected', {
                  version: formatFirmwareVersion(serialLogData.version),
                  firmwareType,
                }),
              });
            }
            eventBus.emit('serialLog', enriched);
          }
          break;
        }
        case 'theme': {
          // Complete, reassembled theme line — emit once with the full
          // colour string so the editor receives all colours regardless of
          // transport fragmentation. Mirror it to the terminal as a single
          // clean line.
          eventBus.emit('addLog', { message: classification.payload });
          eventBus.emit('themeData', classification.payload);
          break;
        }
        default:
          break;
      }
    }
  }

  // Merges one line into the active profile's sparse-status aggregator
  // (Berndt today; `null` for any profile without one — see
  // _resetAggregator) and emits `serialLog` from its snapshot, carrying
  // `profileId` exactly as the frame path above does — that field is the
  // ENTIRE mechanism useFirmware() uses to learn which profile is active,
  // so a sparse profile that never reaches this event stays invisible to
  // the whole app.
  //
  // Emits only when the snapshot actually CHANGED (compared by value, via
  // a cheap JSON.stringify over a small flat object of primitives — no
  // functions/undefined in this shape, so it round-trips exactly). Chosen
  // over emitting on every ingested fragment because Berndt's AM stream
  // can repeat the same RSSI/SNR pair many times a second; re-emitting an
  // identical status on every one of those would burst-render the status
  // panel for no observable change. `firmwareType` is derived the same way
  // the frame path derives it (getFirmwareType on whatever `version` the
  // snapshot carries) rather than hardcoded null — Berndt's `version` stays
  // null forever today (no capture has ever reported one), so this
  // evaluates to null in practice, but a future fragment format that DOES
  // carry a version would not need this method touched again.
  _ingestSparseFragment(line) {
    if (!this._aggregator || this._profile.capabilities?.statusStream !== 'sparse') return;

    this._aggregator.ingest(line);
    const snapshot = this._aggregator.snapshot();
    const snapshotJson = JSON.stringify(snapshot);
    if (snapshotJson === this._lastAggregatorSnapshotJson) return;
    this._lastAggregatorSnapshotJson = snapshotJson;

    const firmwareType = getFirmwareType(snapshot.version);
    eventBus.emit('serialLog', { ...snapshot, firmwareType, profileId: this._profile.id });
  }
}

export default WireDecoder;
