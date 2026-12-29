'use client';
import { useState, useEffect, useCallback, useRef } from 'react';
import serialService from '@/services/SerialService';
import eventBus from '@/class/EventBus';
import { isDemo } from '@/demo/demoState';
import shotFacts from '@/functions/shotFacts';
import { track } from '@/analytics/track';
import handleScreenshotData from '@/functions/handleScreenshotData';
import { bytesToBmpDataUrl } from '@/functions/bytesToBmpDataUrl';
import saveScreenshot from '@/functions/saveScreenshot';
import { shouldAutoScreenshot, shouldEnableAutoScreenshotByDefault, hasFastBinaryCapture } from '@/hooks/shouldAutoScreenshot';
import config from '@/const/config';
import { t } from '@/i18n/t';

// `capabilities`: the RESOLVED capabilities object from useFirmware(), not
// the profile's static field — same object page.js already threads into
// every other capability-gated component. Read once per takeScreenshot()
// call (via the dep array below) so a mid-session firmware confirmation
// (official -> Berndt) picks the right transfer mode on the very next
// capture, not just after a remount.
export default function useScreenshot(connected, showToast, capabilities) {
  const [screenshot, setScreenshot] = useState('');
  const [screenshotLoading, setScreenshotLoading] = useState(false);
  // Counts the captures that landed with an image: the display card tells a
  // new capture from an old one by it (screenState.js).
  const [screenshotSeq, setScreenshotSeq] = useState(0);
  const [screenshotGallery, setScreenshotGallery] = useState([]);
  const [autoScreenshot, setAutoScreenshotState] = useState(false);
  // Per-connection start (see the effect below): `applied` once decided for
  // this connection, `active` while the current ON came from the default and
  // the user has not touched the switch since, `captureDue` while the first
  // capture waits for auto-capture to show as on, `captured` once the
  // connection's first capture has been started.
  const autoDefaultRef = useRef({ applied: false, active: false, captureDue: false, captured: false });
  // A capture was requested while another was in flight (see takeScreenshot).
  const recaptureRef = useRef(false);
  // The latest takeScreenshot, for the screenshotEnd listener: listing it as
  // that effect's dependency would re-run the effect's cleanup, which clears
  // the watchdog, every time the capabilities change mid-capture.
  const takeScreenshotRef = useRef(null);
  // The switch's own setter: the user's choice replaces the default.
  const setAutoScreenshot = useCallback(value => {
    autoDefaultRef.current.active = false;
    setAutoScreenshotState(value);
  }, []);
  // Bytes received so far during an in-flight screenshot. Useful as
  // visible feedback on BLE transports, where the full transfer can
  // take 20+ seconds — without this the spinner would look hung.
  const [screenshotProgress, setScreenshotProgress] = useState(0);
  // Declared total for a binary (BMP) transfer, once its header has
  // arrived (Berndt) — null for a hex capture (no declared length)
  // and null for the first few bytes of a binary one, before the header is
  // complete. DisplayPanel uses this to show "X of Y bytes" instead of a
  // bare counter.
  const [screenshotTotalBytes, setScreenshotTotalBytes] = useState(null);
  // The ONLY thing a screen reader is told about a capture: the meaningful
  // state transitions (started / finished / failed to leave), never the byte
  // counter. A polite live region QUEUES rather than replaces, and the
  // progress stream is ~80 events per capture — announcing those keeps a
  // screen reader talking long after the image arrived (SC 4.1.3 is about
  // state changes, not a running total). DisplayPanel renders this string
  // in its live region and the byte counters as plain, non-live text.
  const [screenshotAnnouncement, setScreenshotAnnouncement] = useState('');
  const watchdogRef = useRef(null);
  // Holds the in-flight "restore remote logging" probe ({ timer, probe }).
  const logRestoreRef = useRef(null);
  // Live resolved capabilities for the log-restore timer below, which fires
  // seconds after it was armed — long enough for a firmware confirmation
  // (official -> Berndt) to land in between, and the whole point is that
  // the decision must reflect the profile active when the command goes out.
  const capabilitiesRef = useRef(capabilities);
  useEffect(() => { capabilitiesRef.current = capabilities; }, [capabilities]);

  // Which frequency each image shows, for the picture people share: settled by
  // the first status frame after the capture (see shotFacts.js).
  useEffect(() => {
    if (!connected) return undefined;
    const onFrame = frame => shotFacts.frame(frame);
    const onChange = () => shotFacts.changed();
    eventBus.on('serialLog', onFrame);
    eventBus.on('command', onChange);
    eventBus.on('radio:tuneStarted', onChange);
    return () => {
      eventBus.off('serialLog', onFrame);
      eventBus.off('command', onChange);
      eventBus.off('radio:tuneStarted', onChange);
      shotFacts.reset();
    };
  }, [connected]);

  const clearWatchdog = useCallback(() => {
    if (watchdogRef.current) {
      clearTimeout(watchdogRef.current);
      watchdogRef.current = null;
    }
  }, []);

  const cancelLogRestore = useCallback(() => {
    if (logRestoreRef.current) {
      clearTimeout(logRestoreRef.current.timer);
      eventBus.off('serialLog', logRestoreRef.current.probe);
      logRestoreRef.current = null;
    }
  }, []);

  // The firmware's screenshot command ('C', 'c' on 2.41+) turns remote logging OFF, so
  // the status stream — which the tuner and every status panel depend on — goes
  // silent after a capture (manual or auto). Probe for a status frame; if none
  // arrives within the window, toggle logging back on. Probing (rather than
  // blindly toggling) avoids turning logging OFF in the rare case frames are
  // still flowing.
  //
  // Only for a firmware whose capture actually does that
  // (`capabilities.screenshotDisablesLog`). Elsewhere the absent status
  // stream has some other cause, and the toggle character is that
  // firmware's own — on Berndt it gates the master unsolicited-output flag,
  // so an automatic "restore" would be a blind guess that can silence the
  // radio.
  const restoreRemoteLogging = useCallback(() => {
    cancelLogRestore();
    const state = { sawFrame: false };
    const probe = () => { state.sawFrame = true; };
    eventBus.on('serialLog', probe);
    const timer = setTimeout(() => {
      eventBus.off('serialLog', probe);
      logRestoreRef.current = null;
      // Skip if a new screenshot started meanwhile — toggling then would let
      // status frames arrive mid-capture and be swallowed as hex. The
      // capability is read HERE, not where this callback was created.
      if (
        capabilitiesRef.current?.screenshotDisablesLog
        && !state.sawFrame && serialService.connected && !serialService.screenshotMode
      ) {
        serialService.sendCommand('toggleLog');
        eventBus.emit('addLog', { message: t('screenshot.remoteLoggingRestored') });
      }
    }, config.screenshot.logRestoreProbeMs);
    logRestoreRef.current = { timer, probe };
  }, [cancelLogRestore]);

  // Shared teardown for every path that ends a capture without a clean
  // `screenshotEnd` — the stuck-capture watchdog tripping (message below)
  // and the user explicitly cancelling (cancelScreenshot below). Both must
  // clear WireDecoder's own in-flight state via
  // serialService.cancelScreenshot(), not just this
  // hook's React state — see that method's own doc comment for why: a
  // binary transfer's safety-net timeout is deliberately long, so leaving
  // it armed would fire a stale `screenshotEnd` well after the UI already
  // moved on.
  const abortCapture = useCallback((message, type = 'error') => {
    // A capture that failed or was cancelled does not queue another.
    recaptureRef.current = false;
    serialService.cancelScreenshot();
    setScreenshotLoading(false);
    setScreenshotProgress(0);
    setScreenshotTotalBytes(null);
    // Cleared, not set to `message`: the toast below already announces this
    // outcome, and writing it here too would speak it twice.
    setScreenshotAnnouncement('');
    eventBus.emit('addLog', { message });
    // The terminal log alone isn't announced; surface this as a toast
    // (assertive live region for 'error') so it reaches assistive tech
    // (SC 4.1.3).
    showToast?.(message, type);
    // On a firmware whose capture disables logging, it did so even though
    // the capture never produced a usable image — restoreRemoteLogging
    // gates on that capability itself.
    restoreRemoteLogging();
  }, [restoreRemoteLogging, showToast]);

  // If a screenshot is requested but the device sends nothing (e.g. it is
  // asleep), the decoder never fires `screenshotEnd`, so `screenshotMode`
  // would stay on and swallow every later byte as hex — starving the status
  // stream the tuner depends on. The watchdog force-clears that stuck state.
  // Re-armed on each progress event, so a slow-but-live transfer never trips it
  // (a binary transfer's own progress cadence — see WireDecoder.ingestBytes —
  // stays well inside this window for as long as bytes keep arriving).
  const armWatchdog = useCallback(() => {
    clearWatchdog();
    watchdogRef.current = setTimeout(() => {
      watchdogRef.current = null;
      if (serialService.screenshotMode) {
        abortCapture(t('screenshot.aborted'));
      }
    }, config.screenshot.watchdogMs);
  }, [clearWatchdog, abortCapture]);

  const takeScreenshot = useCallback(async () => {
    if (!connected) return;
    if (serialService.asleep) {
      showToast?.(t('screenshot.deviceAsleep'), 'error');
      return;
    }
    // A capture is still in flight (auto-capture after quick commands, or the
    // first capture of a connection meeting the first action). A second
    // command now would put a second image on the wire right behind the
    // first, and the end of the first switches the transports back to text,
    // so a binary image would arrive as garbage lines. One more capture runs
    // when this one ends instead, so the panel still ends on the latest state.
    if (serialService.screenshotMode) {
      recaptureRef.current = true;
      return;
    }
    // Drop any pending post-screenshot log-restore probe from a prior capture.
    cancelLogRestore();
    // `screenshotMode` is `false | 'hex' | 'binary'` — a raw BMP transfer
    // (Berndt, official 2.41+) needs the transports to skip TextDecoder
    // entirely (see UsbSerialTransport/BleTransport), which is exactly what
    // the 'binary' string value signals.
    serialService.screenshotMode = capabilities?.screenshot === 'binary-bmp' ? 'binary' : 'hex';
    setScreenshotLoading(true);
    setScreenshotProgress(0);
    setScreenshotTotalBytes(null);
    setScreenshotAnnouncement(t('screenshot.captureStarted'));
    shotFacts.start();
    // The command may sit in the transport's pacer for seconds on a gated
    // firmware (Berndt's window is over 5 s, and a queued write multiplies
    // that). The watchdog measures "the device sent nothing back", so it can
    // only start once the command has actually left — armed at request time
    // it would abort a capture whose command is still waiting, raise an error
    // the user did not cause, and clear screenshotMode so the bytes that
    // arrive later go down the text path.
    // Official 2.41+ names `screenshotBinary` (`c`); every other firmware
    // captures with its own `screenshot` command.
    const sent = await serialService.sendCommand(capabilities?.screenshotCommand ?? 'screenshot');
    if (sent !== true) {
      // Refused by the write gate, or no transport/command at all — nothing
      // is coming, so don't leave screenshotMode swallowing status frames.
      abortCapture(t('screenshot.commandNotSent'));
      return;
    }
    // A cancel (or a completed capture) during the wait already cleared the
    // mode; re-arming here would fire against the next capture's state.
    if (serialService.screenshotMode) armWatchdog();
  }, [connected, armWatchdog, abortCapture, cancelLogRestore, showToast, capabilities]);
  useEffect(() => { takeScreenshotRef.current = takeScreenshot; }, [takeScreenshot]);

  // User-triggered cancel — shown only for a slow transfer
  // (RadioDisplayCard gates the button on capabilities.screenshotSlow),
  // but harmless to call for any other capture too. Distinct
  // wording/toast type from the watchdog's "aborted" (a real failure) since
  // this is the user's own deliberate action, not an error.
  const cancelScreenshot = useCallback(() => {
    clearWatchdog();
    abortCapture(t('DisplayPanel.binaryTransfer.cancelled'), 'info');
  }, [clearWatchdog, abortCapture]);

  useEffect(() => {
    const handleProgress = payload => {
      setScreenshotProgress(payload?.bytesReceived || 0);
      if (payload && typeof payload.totalBytes === 'number') {
        setScreenshotTotalBytes(payload.totalBytes);
      }
      armWatchdog();
    };
    const handleEnd = data => {
      clearWatchdog();
      // A binary capture (Berndt, official 2.41+) hands WireDecoder's own
      // concatenated Uint8Array straight to bytesToBmpDataUrl — no hex
      // decoding step exists for it. A hex capture (Monster, official
      // before 2.41) is still the joined-chunks string handleScreenshotData
      // has always taken, unchanged.
      const imgData = typeof data === 'string' ? handleScreenshotData(data) : bytesToBmpDataUrl(data);
      setScreenshot(imgData);
      if (imgData) setScreenshotSeq(n => n + 1);
      serialService.screenshotMode = false;
      setScreenshotLoading(false);
      setScreenshotProgress(0);
      setScreenshotTotalBytes(null);
      setScreenshotAnnouncement(imgData ? t('screenshot.captureComplete') : t('screenshot.captureFailed'));
      // 'C'/'c' turned the device's remote logging off — bring the status stream back.
      restoreRemoteLogging();
      if (imgData) {
        // FIFO cap — with auto-screenshot on, an unbounded gallery of ~200 KB
        // data-URLs can grow to hundreds of MB over a long session.
        const timestamp = Date.now();
        shotFacts.landed(timestamp);
        const demo = isDemo() || undefined;
        setScreenshotGallery(prev =>
          [...prev, { data: imgData, timestamp, demo }].slice(-config.screenshot.galleryMaxItems)
        );
      }
      // Requested while this one was in flight (see takeScreenshot).
      if (recaptureRef.current) {
        recaptureRef.current = false;
        takeScreenshotRef.current?.();
      }
    };
    eventBus.on('screenshotProgress', handleProgress);
    eventBus.on('screenshotEnd', handleEnd);
    return () => {
      eventBus.off('screenshotProgress', handleProgress);
      eventBus.off('screenshotEnd', handleEnd);
      clearWatchdog();
      cancelLogRestore();
    };
  }, [armWatchdog, clearWatchdog, restoreRemoteLogging, cancelLogRestore]);

  // Deferred auto-screenshot request — the one chokepoint every automatic
  // (non-per-command) capture is expected to route through, rather than
  // deciding on its own whether to fire. Two known emitters today: a
  // multi-step sequence (emitAndWait) once the device confirms the target
  // state (one capture per sequence instead of one per command), and the
  // connection bootstrap's on-first-connect effect (see
  // useConnectionBootstrap.js and shouldAutoScreenshot.js's own header for
  // the hazard of a trigger site deciding this for itself instead). Any
  // future caller should emit this event too, not
  // `takeScreenshot()`/`'screenshot'` directly, so it inherits
  // shouldAutoScreenshot's gate for free instead of needing its own copy.
  //
  // `{ initial: true }` marks the connection bootstrap's request: one first
  // capture per connection, whichever comes first, this or the one the
  // first status frame of official 2.41+ starts (the connection effect below).
  useEffect(() => {
    const handler = request => {
      const state = autoDefaultRef.current;
      if (request?.initial && state.captured) return;
      if (shouldAutoScreenshot({ autoScreenshot, connected, capabilities })) {
        if (request?.initial) state.captured = true;
        setTimeout(() => takeScreenshot(), config.screenshot.autoScreenshotDelay);
      }
    };
    eventBus.on('autoScreenshotRequest', handler);
    return () => eventBus.off('autoScreenshotRequest', handler);
  }, [autoScreenshot, connected, takeScreenshot, capabilities]);

  const handleCommandWithAutoScreenshot = useCallback(({ command, screenshot: shouldScreenshot = true }) => {
    if (!connected) {
      eventBus.emit('addLog', { message: t('screenshot.notConnected') });
      return;
    }
    const sent = serialService.sendCommand(command);
    // The default parameter already maps `undefined` to true, so a plain
    // truthiness check suffices here. `connected` is already guaranteed by
    // the early return above; still routed through the same shared
    // predicate as every other trigger site rather than re-deriving it.
    if (shouldAutoScreenshot({ autoScreenshot, connected, capabilities }) && shouldScreenshot) {
      // `false` is a press the radio never got (refused by the remote
      // bridge's volume lock, or by the write gate): nothing changed, and a
      // capture would only pause the status stream (and the bridge's guests).
      Promise.resolve(sent).then(result => {
        if (result === false) return;
        setTimeout(() => takeScreenshot(), config.screenshot.autoScreenshotDelay);
      });
    }
  }, [connected, autoScreenshot, takeScreenshot, capabilities]);

  const saveCurrentScreenshot = useCallback(() => {
    if (screenshot) {
      saveScreenshot(screenshot);
      eventBus.emit('addLog', { message: t('screenshot.saved') });
    }
  }, [screenshot]);

  const clearGallery = useCallback(() => setScreenshotGallery([]), []);
  // One capture, by its timestamp (the redesign's gallery tiles).
  const removeFromGallery = useCallback(
    timestamp => setScreenshotGallery(prev => prev.filter(item => item.timestamp !== timestamp)),
    [],
  );
  const clearScreenshot = useCallback(() => setScreenshot(''), []);

  // Wires the EventBus 'command'/'screenshot' events directly to this
  // hook's own handlers. The hook owns both ends, so an ordinary
  // dependency array is enough — these callbacks only change identity when
  // `autoScreenshot`/`capabilities` actually change, not on every status
  // frame.
  useEffect(() => {
    const handleCommand = data => handleCommandWithAutoScreenshot(data);
    const handleScreenshotEvent = () => { track('feature_use', { feature: 'screenshot' }); takeScreenshot(); };
    eventBus.on('command', handleCommand);
    eventBus.on('screenshot', handleScreenshotEvent);
    return () => {
      eventBus.off('command', handleCommand);
      eventBus.off('screenshot', handleScreenshotEvent);
    };
  }, [handleCommandWithAutoScreenshot, takeScreenshot]);

  // Connection start on official 2.41+ (a fast binary capture), decided once
  // per connection, when the first status frame has resolved the version:
  // - over USB auto-capture starts on (shouldEnableAutoScreenshotByDefault).
  //   An ON the user already chose stays theirs, and from here on the user's
  //   own toggle stands for the rest of the connection;
  // - with auto-capture on, the first capture runs right away, so the panel
  //   shows the screen without waiting for a first action. When the default
  //   is what turns it on, that is the next render, the one showing it on.
  // On disconnect a default the user never touched is undone, so the next
  // radio (Bluetooth, older firmware) does not inherit it.
  useEffect(() => {
    const state = autoDefaultRef.current;
    if (!connected) {
      if (state.active) setAutoScreenshotState(false);
      Object.assign(state, { applied: false, active: false, captureDue: false, captured: false });
      recaptureRef.current = false;
      return;
    }
    if (!state.applied && hasFastBinaryCapture(capabilities)) {
      state.applied = true;
      const byDefault = shouldEnableAutoScreenshotByDefault({ transportType: serialService.transportType, capabilities });
      state.captureDue = byDefault || autoScreenshot;
      if (byDefault && !autoScreenshot) {
        state.active = true;
        // Set in response to an external event (the radio's first status
        // frame over a USB link), same as the clearScreenshot effect below.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setAutoScreenshotState(true);
        eventBus.emit('addLog', { message: t('screenshot.autoEnabledByDefault') });
        return;
      }
    }
    if (!state.captureDue || !shouldAutoScreenshot({ autoScreenshot, connected, capabilities })) return;
    state.captureDue = false;
    if (state.captured) return;
    state.captured = true;
    takeScreenshot();
  }, [connected, capabilities, autoScreenshot, takeScreenshot]);

  // Disconnect cleanup: this hook already takes `connected` as an
  // argument, so it is the natural owner of clearing its own screenshot
  // state when the connection drops, rather than an external effect
  // reaching in to call `clearScreenshot()`.
  // Reset in response to an external event (serial disconnect) — not
  // derived render state, same as Overlays.js's identical suppression for
  // `setShowThemeEditor(false)`.
  useEffect(() => {
    if (!connected) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      clearScreenshot();
    }
  }, [connected, clearScreenshot]);

  return {
    screenshot, screenshotLoading, screenshotProgress, screenshotTotalBytes, screenshotGallery,
    screenshotAnnouncement, screenshotSeq,
    autoScreenshot, setAutoScreenshot,
    takeScreenshot, cancelScreenshot, handleCommandWithAutoScreenshot,
    saveCurrentScreenshot, clearGallery, removeFromGallery, clearScreenshot,
  };
}
