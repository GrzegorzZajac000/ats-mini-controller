'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { MAX_BAND_HOPS } from '@/const/bands';
import config from '@/const/config';
import serialService from '@/services/SerialService';

/**
 * Sending radio commands from a control surface:
 *   emit(command)                              one press, instant
 *   emitAndWait(command, count, predicate)     a press cascade, busy until a
 *                                              status frame satisfies predicate;
 *                                              `replan(status)` may give the presses
 *                                              on from where the radio stopped
 *   emitDirectSetAndWait(param, value, pred)   one `=<param>,<value>` write on
 *                                              firmwares that declare directSet
 * `busy` is true while a multi-step change waits for the radio to confirm it.
 * `gate` comes from usePacingGate (a full pacer queue refuses new presses).
 */
export default function useCommandSender({ capabilities, profile, gate, showToast }) {
  const t = useTranslations('ControlButtons');
  const [busy, setBusy] = useState(false);
  const pendingCheck = useRef(null);
  const fallbackTimer = useRef(null);
  const replanRef = useRef(null); // what to press when the radio stops short, see emitAndWait

  // Clear busy as soon as a status frame matches the pending predicate.
  // Subscribing directly to `serialLog` (the source the parent uses too)
  // moves the setState call into an external-subscription callback,
  // which is what react-hooks/set-state-in-effect requires (vs deriving
  // synchronously from a prop inside an effect body).
  useEffect(() => {
    const handler = status => {
      if (pendingCheck.current && pendingCheck.current(status)) {
        clearTimeout(fallbackTimer.current);
        pendingCheck.current = null;
        setBusy(false);
        // One auto-screenshot for the whole multi-step change, taken only
        // after the device confirms the target state. Per-command screenshots
        // are suppressed in emitAndWait — N of them would put the decoder in
        // screenshot mode mid-sequence and swallow the status frames this
        // very predicate waits for.
        eventBus.emit('autoScreenshotRequest');
        return;
      }
      // Not there. Once the presses are out and three frames in a row show the
      // radio on one band, it has stopped: go on from that band.
      const plan = replanRef.current;
      if (!pendingCheck.current || !plan || Date.now() < plan.after) return;
      plan.same = status.bandName === plan.last ? plan.same + 1 : 1;
      plan.last = status.bandName;
      if (plan.same < 3 || plan.hops >= MAX_BAND_HOPS || plan.last === plan.stoppedAt) return;
      const { command, count } = plan.from(status);
      if (count <= 0) return;
      plan.stoppedAt = plan.last;
      plan.hops += 1;
      plan.send(command, count);
    };
    eventBus.on('serialLog', handler);
    return () => {
      eventBus.off('serialLog', handler);
      clearTimeout(fallbackTimer.current);
      pendingCheck.current = null;
    };
  }, []);

  // Single command — no busy, instant
  const emit = command => {
    if (gate.gateFull) {
      showToast(t('paced.queueFull'), 'warning', 5000);
      return;
    }
    eventBus.emit('command', { command });
  };

  // Multi-step select change — busy until device confirms target state
  const emitAndWait = (command, count, predicate, replan = null) => {
    if (count <= 0) return;
    // A firmware that accepts one command per gate window cannot run a
    // cascade: 63 volume presses 5.2 s apart is 5.5 minutes, uncancellable
    // and indistinguishable from a hang. Refused, never slowed.
    if (count > 1 && capabilities.burstCommands === false) {
      showToast(t('paced.burstRefused', { count, seconds: gate.gapSeconds }), 'warning', 6000);
      return;
    }
    clearTimeout(fallbackTimer.current);
    pendingCheck.current = null;

    setBusy(true);
    pendingCheck.current = predicate;
    const plan = replan && { from: replan, hops: 0, last: null, same: 0, stoppedAt: null, after: 0, send: null };
    const send = (name, times) => {
      const sendingMs = times * config.serial.commandDebounceDelay;
      if (plan) Object.assign(plan, { after: Date.now() + sendingMs, last: null, same: 0 });
      for (let i = 0; i < times; i++) eventBus.emit('command', { command: name, screenshot: false });
      clearTimeout(fallbackTimer.current);
      fallbackTimer.current = setTimeout(() => {
        pendingCheck.current = null;
        setBusy(false);
      }, sendingMs + 5000);
    };
    if (plan) plan.send = send;
    replanRef.current = plan;
    send(command, count);
  };

  // Direct-set — one wire write instead of a press cascade, for firmwares
  // that declare `capabilities.directSet` (e.g. Monster's `=<param>,<value>`,
  // via profile.buildDirectSet). Shares emitAndWait's busy/pendingCheck/
  // fallbackTimer machinery so the confirmed-state auto-screenshot still
  // fires, but writes the wire payload directly — a raw multi-character
  // string is not a named command in any profile's command map, so this
  // cannot go through the emit()/EventBus 'command' path emitAndWait uses.
  const emitDirectSetAndWait = (param, value, predicate) => {
    clearTimeout(fallbackTimer.current);
    pendingCheck.current = null;

    setBusy(true);
    replanRef.current = null;
    serialService.writeRaw(profile.buildDirectSet(param, value)).catch(() => {
      // A write failure here (e.g. a disconnect mid-flight) already surfaces
      // through the transport's own connection-lost handling; the fallback
      // timer below still clears `busy` so the UI doesn't stay stuck.
    });

    pendingCheck.current = predicate;
    fallbackTimer.current = setTimeout(() => {
      pendingCheck.current = null;
      setBusy(false);
    }, config.serial.commandDebounceDelay + 5000);
  };

  return { busy, emit, emitAndWait, emitDirectSetAndWait };
}
