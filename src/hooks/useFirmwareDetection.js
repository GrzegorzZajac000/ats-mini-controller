'use client';
import { useState, useEffect, useCallback, useRef, useSyncExternalStore } from 'react';
import eventBus from '@/class/EventBus';
import serialService from '@/services/SerialService';
import config from '@/const/config';
import { DEVICE_IDS, getDevice } from '@/devices/registry';
import { resolveBaudRate } from '@/services/transports/UsbSerialTransport';
import { decisionKey, DETECTOR_STATUS } from '@/services/FirmwareDetector';
import { askBannerDelayMs } from '@/hooks/askBannerGrace';

// The detector's own status, read straight off the service rather than
// mirrored into React state: a copy can be stale at exactly the moment it
// matters, and the snapshot is a plain string so re-renders stay cheap.
// Subscribed to all three events that can move it — a decision, a profile
// switch (confirming or resetting one), and connect/disconnect.
function subscribeDetectorStatus(onChange) {
  eventBus.on('firmwareDetection', onChange);
  eventBus.on('profileChanged', onChange);
  eventBus.on('connectionChange', onChange);
  return () => {
    eventBus.off('firmwareDetection', onChange);
    eventBus.off('profileChanged', onChange);
    eventBus.off('connectionChange', onChange);
  };
}
function getDetectorStatusSnapshot() {
  return serialService.detectorState?.status ?? null;
}
function getDetectorStatusServerSnapshot() {
  return null;
}

// Reads the real device's own defaultBaudRate/label/docsUrl from the
// registry — see src/devices/registry.js and AtsMiniBerndt.js. Derived, not
// restated, so a correction to the device module follows through here: the
// firmware talks native USB CDC and has no baud setting at all, so this is
// the app default, and the earlier 9600 was wrong.
export const BERNDT_BAUD_RATE = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).defaultBaudRate;

/**
 * "Check again" on the no-reply banner: ConnectionService.checkSilentRadio,
 * which decides whether anything may go on the wire and what (see there).
 * A module-level function, not a hook member, so FirmwareBanner can take it
 * as its default action without every host passing a new prop.
 * @returns {Promise<string>} the check's outcome; never rejects
 */
export function checkSilentRadio() {
  return serialService.checkSilentRadio();
}

/** Whether the open port is not a USB device, so probably not the radio. Sends nothing. */
export const openPortLacksUsbId = () => serialService.portLacksUsbId === true;

/**
 * Drives the FirmwareBanner: listens for the detector's 'ask' and
 * 'unidentified' decisions (ConnectionService → eventBus
 * 'firmwareDetection'), and owns the two user actions the banner can
 * trigger — dismissing a suggestion, and confirming Berndt (which includes
 * the baud-rate reopen and its fallback).
 *
 * 'unidentified' names no firmware, so there is nothing here to apply for
 * it — the only action it offers is the same Berndt escape hatch, for a
 * user who recognises the output the banner is showing them.
 *
 * The silence ask is held back for a grace period before it renders (see
 * askBannerGrace.js): on a healthy official radio the 't' nudge that
 * verdict permits draws the first status frame within a few hundred
 * milliseconds and the 'auto' confirmation withdraws the ask, so showing
 * it at once meant a banner that flashed — and was announced, being a
 * role="status" region — on every ordinary connection. Whatever supersedes
 * a pending ask (a confirmation, a newer decision, a disconnect) cancels
 * it; only an ask still standing when the grace runs out is shown.
 *
 * Deliberately NOT part of FirmwareDetector.js itself: the detector is a
 * pure state machine with no EventBus/DOM/timers of its own (see that
 * file). This hook is the "impure" glue — the one place in the app that
 * reacts to a decision by touching React state, the wire (reopenAt), and
 * localStorage (via ConnectionService.confirmProfile).
 */
export default function useFirmwareDetection() {
  const [decision, setDecision] = useState(null);
  const [reconnectNeeded, setReconnectNeeded] = useState(false);
  // What the user already dismissed this connection — an identical repeat
  // decision (the detector has no built-in de-dup; see its own comment on
  // CANDIDATE/tick) should not pop the banner back up immediately.
  //
  // Keyed by decisionKey(), not by profileId: an 'unidentified' decision
  // carries profileId null, and this ref starts at null, so a profileId
  // comparison would silently swallow the very first one.
  const dismissedKeyRef = useRef(null);
  // A silence ask waiting out its grace period (askBannerGrace.js): the
  // timer id, or null. A ref, not state — nothing renders while it is
  // pending, which is the whole point of the wait.
  const pendingAskRef = useRef(null);
  // The decision on screen, for confirmBerndt: which question the person is
  // answering decides how firmly the answer is stored.
  const decisionRef = useRef(null);
  useEffect(() => { decisionRef.current = decision; }, [decision]);
  const cancelPendingAsk = useCallback(() => {
    if (pendingAskRef.current === null) return;
    clearTimeout(pendingAskRef.current);
    pendingAskRef.current = null;
  }, []);

  useEffect(() => {
    const handleDecision = incoming => {
      if (!incoming) return;
      if (incoming.type === 'auto') {
        cancelPendingAsk();
        // The detector self-corrected — e.g. an earlier misrouted line
        // suggested Berndt, and a genuine official/Monster status frame
        // then confirmed the real profile. Whatever ask was showing is now
        // stale information; clear it immediately rather than leaving the
        // user free to act on a suggestion the detector itself has already
        // withdrawn. A silence ask still waiting to show is withdrawn the
        // same way — that is the ordinary case on a stock radio.
        setDecision(null);
        dismissedKeyRef.current = null;
        return;
      }
      // 'unidentified' is rendered by the same banner and answered by the
      // same escape hatch, so it takes the same path as an 'ask'. It differs
      // only in what it claims: nothing.
      if (incoming.type !== 'ask' && incoming.type !== 'unidentified' && incoming.type !== 'recheck') return;
      if (dismissedKeyRef.current === decisionKey(incoming)) return;
      // A newer decision supersedes whatever was still waiting to show.
      cancelPendingAsk();
      const delayMs = askBannerDelayMs(incoming);
      if (!delayMs) {
        setDecision(incoming);
        return;
      }
      pendingAskRef.current = setTimeout(() => {
        pendingAskRef.current = null;
        setDecision(incoming);
      }, delayMs);
    };
    const handleConnectionChange = connected => {
      if (!connected) {
        cancelPendingAsk();
        setDecision(null);
        setReconnectNeeded(false);
        dismissedKeyRef.current = null;
      }
    };

    eventBus.on('firmwareDetection', handleDecision);
    eventBus.on('connectionChange', handleConnectionChange);
    return () => {
      cancelPendingAsk();
      eventBus.off('firmwareDetection', handleDecision);
      eventBus.off('connectionChange', handleConnectionChange);
    };
  }, [cancelPendingAsk]);

  const dismiss = useCallback(() => {
    setDecision(current => {
      if (current) dismissedKeyRef.current = decisionKey(current);
      return null;
    });
  }, []);

  const dismissReconnect = useCallback(() => setReconnectNeeded(false), []);

  // The one dangerous switch this whole feature exists to gate.
  //
  // `confirmProfile` is checked FIRST, before anything physical happens.
  // If Berndt had no registered device module, `confirmProfile` would
  // REFUSE unconditionally (see ConnectionService.setProfile /
  // resolveDeviceForSwitch) — applying getDevice()'s fallback (official)
  // while claiming Berndt was confirmed would silently keep official's
  // command map active on real Berndt hardware. This check is what makes a
  // genuinely bogus id still refuse instead of ever reopening the port at
  // the wrong baud rate for a profile that was never actually applied.
  //
  // Once confirmProfile succeeds: nothing physical happens at all when the
  // port is already open at the rate resolveBaudRate names — which is now
  // every case, since Berndt declares the app default. A close/open cycle is
  // the one moment RTS/DTR move, and that resets an ESP32-S3, so confirming
  // must not spend one to arrive where it already is.
  //
  // When the rates DO differ: tries the intended mechanism (reopen the SAME
  // port) first; if the browser rejects that (e.g. it turns out to demand a
  // fresh user gesture after all — see the report's HARDWARE CHECKLIST), the
  // choice stays persisted (confirmProfile already wrote it) and the
  // connection is torn down cleanly so the user's next Connect click (a real
  // gesture) opens at the right rate from the first byte, instead of leaving
  // a half-open, wrong-baud-rate port behind.
  //
  // Only an answer to a Berndt FINGERPRINT ask (the radio's own output looked
  // like Berndt) is stored with a check time. "Actually, this is Berndt
  // firmware" on the silence or unidentified banner rests on nothing the
  // radio sent, so it is stored provisionally: the next silent connection
  // asks again (ConnectionService.confirmProfile).
  const confirmBerndt = useCallback(async () => {
    const provisional = decisionRef.current?.evidence !== 'fingerprint';
    const applied = serialService.confirmProfile(DEVICE_IDS.ATS_MINI_BERNDT, { provisional });
    if (!applied) {
      // Refused by the registry — ConnectionService already logged a
      // distinct "recognised but not yet supported" message. Nothing was
      // reopened, persisted, or confirmed; just clear the stale ask rather
      // than leave a button up that does nothing when pressed again.
      setDecision(null);
      return;
    }
    // BLE's GATT link has no line rate at all — ConnectionService.reopenAt
    // REFUSES unconditionally for any transport but USB (see its own
    // comment), so calling it here for a Bluetooth connection would hit
    // that refusal on every single Berndt confirmation, which the catch
    // below would then treat as a REAL failure: force-disconnecting a
    // perfectly good BLE connection and telling the user to reconnect for a
    // baud rate that transport doesn't have. The profile is already
    // confirmed and persisted above by this point — for BLE there is
    // nothing further to do.
    if (serialService.transportType !== 'usb') {
      setDecision(null);
      return;
    }
    // WHICH rate a reopen would even target is resolveBaudRate's decision,
    // not this hook's — the same function UsbSerialTransport.connect() uses,
    // called here rather than re-derived, so the two cannot disagree.
    //
    // They did: comparing the live rate against BERNDT_BAUD_RATE directly
    // reopened at the profile rate whenever the two differed, which is
    // precisely the case resolveBaudRate refuses. Berndt declares the app
    // default (it talks native USB CDC and has no baud setting at all), so a
    // user who deliberately picked 9600 in the selector — the option that
    // exists for a UART-bridge board — had that pick thrown away by the act
    // of confirming the firmware. resolveBaudRate returns the requested rate
    // whenever the profile's equals the app default, so nothing physical
    // happens here now; a genuinely non-default profile rate still reopens.
    const targetBaudRate = resolveBaudRate({
      profileRate: BERNDT_BAUD_RATE,
      requestedRate: serialService.baudRate,
      appDefault: config.serial.defaultBaudRate,
    });
    // Already where a reopen would take it — no reopen, and so no
    // reconnect-prompt fallback either.
    if (targetBaudRate === serialService.baudRate) {
      setDecision(null);
      return;
    }
    try {
      await serialService.reopenAt(targetBaudRate);
      setDecision(null);
    } catch {
      try {
        await serialService.disconnect();
      } catch {
        // Already gone — nothing further to clean up.
      }
      setDecision(null);
      setReconnectNeeded(true);
    }
  }, []);

  // The "not this firmware?" escape hatch — see
  // ConnectionService.resetFirmwareChoice's own comment for what it does.
  // Clears any local "already asked and dismissed" memory too, so a fresh
  // ask arriving right after a reset is never mistaken for a repeat of one
  // the user already dismissed this connection.
  // The two answers to a 'recheck' decision. "Detect again" disconnects as
  // well: detection restarted on a live port would never send the official
  // firmware its 't' (only a fresh connection does), so a reflashed radio
  // would stay silent and read as "remote control switched off".
  const keepFirmwareChoice = useCallback(() => {
    serialService.keepFirmwareChoice();
    setDecision(null);
  }, []);

  const redetectFirmware = useCallback(async () => {
    serialService.resetFirmwareChoice();
    cancelPendingAsk();
    setDecision(null);
    dismissedKeyRef.current = null;
    try {
      await serialService.disconnect();
    } catch {
      // The disconnect path reports its own failures in the terminal.
    }
  }, [cancelPendingAsk]);

  const resetFirmwareChoice = useCallback(() => {
    serialService.resetFirmwareChoice();
    cancelPendingAsk();
    setDecision(null);
    dismissedKeyRef.current = null;
  }, [cancelPendingAsk]);

  const status = useSyncExternalStore(
    subscribeDetectorStatus, getDetectorStatusSnapshot, getDetectorStatusServerSnapshot);

  return {
    decision,
    reconnectNeeded,
    // Whether the firmware on the other end has actually been ESTABLISHED,
    // as opposed to the app merely having a profile active. Consumers that
    // name a firmware to the user must gate on this: before it is true the
    // active profile is a default, not a finding.
    status,
    identityConfirmed: status === DETECTOR_STATUS.CONFIRMED,
    dismiss,
    dismissReconnect,
    confirmBerndt,
    resetFirmwareChoice,
    keepFirmwareChoice,
    redetectFirmware,
    // The real registered profile now — see the header comment above. Same
    // shape ({ label, docsUrl, ... }) the fallback used to provide, so
    // FirmwareBanner.js needs no change.
    berndtInfo: getDevice(DEVICE_IDS.ATS_MINI_BERNDT),
  };
}
