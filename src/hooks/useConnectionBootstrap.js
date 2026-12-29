'use client';
import { useRef, useEffect } from 'react';
import serialService from '@/services/SerialService';
import eventBus from '@/class/EventBus';
import { DEVICE_IDS } from '@/devices/registry';
import { shouldSendLogToggleOnConnect, nextNudgeDeadline } from '@/hooks/shouldSendLogToggleOnConnect';
import { allowsUnpromptedWrite } from '@/services/transports/writePacer';
// Both of these used to live in this file, which put them out of reach of
// the plain-Node suite (a `'use client'` hook full of `@/` aliases) and out
// of reach of ConnectionService, which needs the same floor for the
// transports and cannot import a React hook. Re-exported here so every
// existing importer is untouched.
//
// UNIDENTIFIED needs no rule of its own in unpromptedWriteGapMs: it is not
// CONFIRMED and names no profile, so it falls through to the restrictive
// branch. Safe by construction, not by a new refusal.
import {
  UNIDENTIFIED_COMMAND_GAP_MS,
  unpromptedWriteGapMs,
} from '@/services/firmwareIdentityPacing';

export { UNIDENTIFIED_COMMAND_GAP_MS, unpromptedWriteGapMs };

// See the on-first-connect effect below. The detector itself typically
// settles within ~5 s
// (AMBIGUITY_TIMEOUT_MS plus one more tick — see FirmwareDetector.js); this
// cap only bounds how long the boot effect waits before giving up on the
// automatic toggleLog nudge for THIS connection, not the detector's own
// logic.
const DETECTOR_SETTLE_TIMEOUT_MS = 8000;
const DETECTOR_SETTLE_POLL_MS = 200;
// While a firmware-confirmation banner is up the window is kept open — the
// answer is a human's and takes as long as it takes — but never past this
// hard cap, and always with a full DETECTOR_SETTLE_TIMEOUT_MS left AFTER
// the banner clears, so answering the question does not cost the nudge the
// ad hoc-off case needs.
const DETECTOR_SETTLE_MAX_MS = 45000;

/**
 * On first connect: request memory slots, ensure serial log is on, and
 * request an auto-screenshot. This is bootstrap behaviour tied to the
 * connection lifecycle, not any single dashboard section's own concern, so
 * it gets its own hook rather than living in whichever component happens to
 * render first.
 *
 * `toggleLog` ('t') is a TOGGLE, so it is only sent while the device isn't
 * broadcasting status frames — a blind toggle into a running stream would
 * silence it. The stream is OFF after every boot of the official firmware
 * (never persisted; Ad hoc alone does
 * not start it), so on a stock radio this nudge is what starts it, about
 * 5 s in, once the detector has named official on the silence. The
 * frame check runs for as long as the nudge is pending, not once: the
 * stream can start mid-wait — a screenshot re-enable, the user pressing T,
 * or enabling Ad hoc on the radio while the banner was asking.
 *
 * On a firmware that declares a command gap, nothing here writes at all —
 * and nothing writes before the detector has said which firmware that is.
 * @param {boolean} connected
 * @param {Readonly<Object>} capabilities
 * @param {boolean} askPending - whether a firmware-confirmation banner is
 *   currently on screen. A primitive, mirrored into a ref and deliberately
 *   kept OUT of the effect's dependency array: every banner appearance
 *   would otherwise restart the whole bootstrap sequence.
 */
export default function useConnectionBootstrap(connected, capabilities, askPending) {
  const wasConnectedRef = useRef(false);

  // The toggleLog send below reads the LIVE resolved capabilities at send
  // time, not whatever they were when this effect last ran — the whole
  // point is that identity may still be settling several seconds after
  // connect.
  const capabilitiesRef = useRef(capabilities);
  useEffect(() => { capabilitiesRef.current = capabilities; }, [capabilities]);

  // Same reason, same pattern: the banner can go up and come down entirely
  // inside one settle loop.
  const askPendingRef = useRef(askPending);
  useEffect(() => { askPendingRef.current = askPending; }, [askPending]);

  useEffect(() => {
    if (!wasConnectedRef.current && connected) {
      let sawStatusFrame = false;
      let cancelled = false;
      const statusProbe = () => { sawStatusFrame = true; };
      eventBus.on('serialLog', statusProbe);

      const timer = setTimeout(async () => {
        // Nothing at all goes out automatically on a paced firmware. Its
        // first window belongs to the user's first click: an unprompted
        // dump both consumes that window and stamps the pacer's schedule,
        // so the click behind it waits out a full gap for output the app
        // cannot decode (Berndt ships no memory decoder at all).
        //
        // This waits for the detector instead of writing here on the 500 ms
        // timer, because at 500 ms there is usually no answer yet and the
        // gate needs one — see unpromptedWriteGapMs above for why reading
        // the ACTIVE profile's gap at this moment protected nothing. A radio
        // whose identity never settles simply never gets this dump; that is
        // the intended outcome, not a missed case.
        //
        // Fire-and-forget, so the toggleLog wait and the auto-screenshot
        // below keep the timing they had.
        (async () => {
          const deadline = Date.now() + DETECTOR_SETTLE_TIMEOUT_MS;
          for (;;) {
            if (cancelled) return;
            const identity = serialService.detectorState;
            const gapMs = unpromptedWriteGapMs({
              detectorStatus: identity?.status,
              detectorProfileId: identity?.profileId,
              officialProfileId: DEVICE_IDS.ATS_MINI_OFFICIAL,
              activeGapMs: serialService.profile?.commandGapMs,
              unidentifiedGapMs: UNIDENTIFIED_COMMAND_GAP_MS,
            });
            if (allowsUnpromptedWrite(gapMs)) {
              // The wait is seconds now, not a fixed 500 ms, so a
              // disconnect can land between the poll and the write. The
              // transport already logs that; this only keeps it from
              // becoming an unhandled rejection.
              try {
                await serialService.sendCommand('showMemorySlots');
              } catch {
                // Link went away mid-wait.
              }
              return;
            }
            if (Date.now() >= deadline) return;
            await new Promise(resolve => setTimeout(resolve, DETECTOR_SETTLE_POLL_MS));
          }
        })();
        await new Promise(resolve => setTimeout(resolve, 1500));
        if (cancelled) return;
        if (!sawStatusFrame) {
          // Sending toggleLog unconditionally at this point (~2 s after
          // connect) is unsafe: 't' toggles the status log on
          // official/Monster, while on Berndt it is a dispatch token whose
          // effect is unknown (BLE build) or absent (SSTV build), and the
          // firmware detector's own ambiguity window is 4 s, settling
          // closer to 5 s — see shouldSendLogToggleOnConnect.js's own
          // header for the measured race and why `sawStatusFrame` is always
          // false for a live Berndt radio. shouldSendLogToggleOnConnect()
          // below is the gate that must decide this, not a blind send — it
          // also refuses for as long as a confirmation banner is up, so the
          // character never goes out ahead of the answer to the question the
          // app just asked.
          //
          // Fire-and-forget, deliberately NOT awaited: it must not delay
          // `autoScreenshotRequest` below, which stays on its original
          // timing for every case where a frame already arrived (unchanged
          // official-firmware behaviour). Bounded so a detector that never
          // settles (an unanswered "is this Berndt?" banner) cannot wedge
          // this forever — it just means no automatic nudge for THIS
          // connection; the user can still toggle logging manually (T key).
          (async () => {
            let deadline = Date.now() + DETECTOR_SETTLE_TIMEOUT_MS;
            const hardDeadline = Date.now() + DETECTOR_SETTLE_MAX_MS;
            let wasAsking = false;
            while (!cancelled && Date.now() < deadline) {
              // `sawStatusFrame` is re-checked on every poll, not just once
              // before the loop: the stream can start at any point in here
              // — the user flips Ad hoc on at the radio, or presses T — and
              // toggling then would switch the frames the app just got
              // straight back off. That check is also what now stands the
              // nudge down after a manual toggle: the banner no longer
              // sends anything, so the `logToggleSent` event it used to
              // emit had no emitter left and was removed with it.
              if (sawStatusFrame) return;
              // A banner on screen holds the window open (bounded); the
              // moment it clears, a full window starts — see
              // nextNudgeDeadline for why the second rule is not clipped.
              const asking = askPendingRef.current;
              deadline = nextNudgeDeadline({
                nowMs: Date.now(),
                deadline,
                hardDeadline,
                windowMs: DETECTOR_SETTLE_TIMEOUT_MS,
                asking,
                wasAsking,
              });
              wasAsking = asking;
              const state = serialService.detectorState;
              if (shouldSendLogToggleOnConnect({
                detectorStatus: state?.status,
                detectorProfileId: state?.profileId,
                officialProfileId: DEVICE_IDS.ATS_MINI_OFFICIAL,
                logToggleSupported: capabilitiesRef.current?.logToggle,
                askPending: askPendingRef.current,
              })) {
                serialService.sendCommand('toggleLog');
                return;
              }
              await new Promise(resolve => setTimeout(resolve, DETECTOR_SETTLE_POLL_MS));
            }
          })();
        }

        // This used to read its OWN `autoScreenshot` ref and emit the raw
        // 'screenshot' event directly — a THIRD, independently-gated
        // auto-capture trigger that never consulted the screenshot
        // capability, alongside the two in useScreenshot.js (the
        // `autoScreenshotRequest` listener and
        // `handleCommandWithAutoScreenshot`). That gap meant: turn
        // auto-screenshot on while connected to a hex-capable firmware (or
        // even disconnected), then connect a Berndt device — half a second
        // later an unwarned binary capture started on its own, bypassing
        // both of the other gates. That capture is 163254 bytes of raw BMP:
        // about 6 s at 115200 (measured on hardware), and ~170 s only at
        // 9600, a rate this firmware turned out never to use. The ban does
        // not rest on the duration either way — see shouldAutoScreenshot.js,
        // which owns the reasoning. Routing through the SAME
        // `autoScreenshotRequest` event those other paths use means the one
        // gate that matters (autoScreenshot && connected && the firmware
        // isn't a binary-capture one) lives in exactly one place
        // (useScreenshot.js) — a future fourth caller that also just emits
        // this event inherits it for free instead of needing its own copy.
        // `initial` marks it as the connection's first capture: on official
        // 2.41+ useScreenshot may already have taken that one on the first
        // status frame, and then skips this request.
        eventBus.emit('autoScreenshotRequest', { initial: true });
      }, 500);

      wasConnectedRef.current = connected;
      // Without this cleanup a quick connect→disconnect→connect overlaps two
      // probes (the timeout and the serialLog listener outlive the effect).
      return () => {
        cancelled = true;
        clearTimeout(timer);
        eventBus.off('serialLog', statusProbe);
      };
    }
    wasConnectedRef.current = connected;
  }, [connected]);
}
