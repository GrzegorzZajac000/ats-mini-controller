'use client';
import { useEffect, useRef } from 'react';
import serialService from '@/services/SerialService';
import eventBus from '@/class/EventBus';
import { t } from '@/i18n/t';
import useDemo from '@/demo/useDemo';
import { formatFrequencyForMode } from '@/const/bands';
import { formatFirmwareVersion } from '@/const/firmware';
import isOnAirNow, { utcMinuteOfDay, utcWeekday } from '@/functions/isOnAirNow';

// WebMCP (Web Model Context API) progressive enhancement: in supporting
// browsers the app registers in-page tools that AI agents can call. The spec
// entry point is still moving — the June 2026 draft uses document.modelContext
// with AbortSignal unregistration, while Chrome's 146–149 origin trial ships
// navigator.modelContext with unregisterTool() — so all API knowledge stays in
// this one file. Absence of the API (Safari/Firefox/older Chrome) is the
// common case and must be a silent no-op.
const getModelContext = () => {
  if (typeof document === 'undefined') return null;
  return document.modelContext ?? navigator.modelContext ?? null;
};

const text = t => ({ content: [{ type: 'text', text: t }] });

const NOT_CONNECTED_MSG =
  'Radio not connected. Ask the user to click Connect in the app — browsers ' +
  'require a human gesture to open the serial/Bluetooth port, an agent cannot ' +
  'do it. Once connected, tools work without further gestures.';

// Reversible, receiver-safe named commands only: no theme/memory writes (the
// device EEPROM is not an agent's to wear out), no calibration, no toggleLog
// (would silence the status stream the tools themselves rely on), and no
// encoder click ('ok'/'encoderShortPress') — a click opens the on-device menu,
// from which rotation could reach memory-erase/calibration/settings, defeating
// this allowlist. Rotation alone ('left'/'right') only tunes.
//
// This list is the CEILING, not the offer: it is filtered through the active
// profile's own command map at registration (see the effect below), because a
// name the firmware has no character for would reach the transport as
// `undefined` and be encoded as the literal string.
const SAFE_COMMANDS = [
  'left', 'right',
  'volumeUp', 'volumeDown',
  'nextBand', 'previousBand',
  'nextMode', 'previousMode',
  'nextStep', 'previousStep',
  'nextBandwidth', 'previousBandwidth',
  'agcUp', 'agcDown',
  'backlightUp', 'backlightDown',
  'sleepOn', 'sleepOff',
];

const MODES = ['FM', 'AM', 'LSB', 'USB'];

const describeStatus = status => ({
  frequency: formatFrequencyForMode(status.frequencyHz, status.mode),
  frequencyHz: status.frequencyHz,
  mode: status.mode,
  band: status.bandName,
  rssi: status.rssi,
  snr: status.snr,
  volume: status.volume,
  batteryVoltage: status.voltage,
  firmwareVersion: formatFirmwareVersion(status.version),
});

// Turn a tuneToFreqHz outcome into honest agent feedback — toasts are
// invisible to an agent, so this return text is its only result channel.
const describeTuneResult = result => {
  if (result?.ok) {
    return (
      `Tuned to ${formatFrequencyForMode(result.finalFreqHz, result.tunedMode)} in ${result.tunedMode}.` +
      (result.snapped ? ' The frequency was snapped to the tuning grid.' : '')
    );
  }
  switch (result?.reason) {
    case 'busy':
      return 'Tune rejected: another tuning operation is already in progress. Wait for it to finish and retry.';
    case 'not-ready':
      return 'Tune rejected: the connection is still settling. Retry in a moment.';
    case 'no-status':
      return 'Tune rejected: no device status frames are arriving. The radio may be asleep or remote logging may be off (the user can toggle it with the T key).';
    case 'out-of-range':
      return `Tune rejected: ${result.message}`;
    case 'unverifiable':
      return 'The tune command was sent, but the radio sent no status frames to confirm where it landed. Check the display before relying on it.';
    case 'partial':
      if (result.stopReason === 'band') return `Tuning stopped: the radio is on a different band than the target needs (it stopped at ${formatFrequencyForMode(result.finalFreqHz, result.tunedMode)}). Change band, then tune again.`;
      if (result.stopReason === 'mode') return `Tuning stopped: the radio is in a different mode than the target needs (it stopped at ${formatFrequencyForMode(result.finalFreqHz, result.tunedMode)}). Change mode, then tune again.`;
      if (result.stopReason === 'capped') return `Tuning stopped: the dial presses were not getting closer to the target (it stopped at ${formatFrequencyForMode(result.finalFreqHz, result.tunedMode)}).`;
      return `Tuning stopped at ${formatFrequencyForMode(result.finalFreqHz, result.tunedMode)} — the exact target may not be reachable with the current step size.`;
    default:
      return `Tune failed: ${result?.error || 'unknown error'}.`;
  }
};

const formatUtcWindow = record => {
  if (record.startMin === -1 && record.endMin === -1) return '24h';
  const hhmm = min => `${String(Math.floor(min / 60)).padStart(2, '0')}${String(min % 60).padStart(2, '0')}`;
  return `${hhmm(record.startMin)}-${hhmm(record.endMin)} UTC`;
};

/**
 * Registers the app's agent tools with the browser's model context, when one
 * exists. `deps` carries live app capabilities (tuning callback, memory slots,
 * EiBi stations, the active firmware profile and its resolved
 * `capabilities`); each tool handler reads it through a ref at execute time,
 * so a handler's OWN behaviour never needs the registration effect itself to
 * re-run.
 *
 * `deps.profile` decides WHICH named commands `radio_command` offers (its own
 * map, via supportsCommand) and whether that tool is registered at all — an
 * agent is never shown a command the connected firmware has no character for.
 *
 * Which tools get REGISTERED depends on `deps.capabilities` itself, not
 * `[]`: deciding it once at first mount — always BEFORE any connection
 * exists, so always the official baseline — would make every capability
 * gate below inert. On Berndt that would mean an agent is still offered
 * `take_screenshot` (whose hardcoded 35 s timeout always reports failure
 * against a much slower binary transfer) and the memory tools, for a firmware
 * whose `capabilities.memory` is off. Depending on `deps.capabilities` is
 * safe because `useFirmware()` memoizes that object
 * (`useMemo(..., [profile, version])`) and `getDevice()` returns the SAME
 * frozen object for a given id, so this effect re-runs only when the
 * resolved capabilities ACTUALLY change (profile confirmed/switched, or
 * version learned) — never on the ~2 Hz status-frame renders that change
 * `deps.tuneToFreqHz`'s closure or `deps.memorySlots`' array identity
 * without touching capabilities at all.
 */
export default function useWebMcp(deps) {
  const demo = useDemo();
  const depsRef = useRef(deps);
  useEffect(() => {
    depsRef.current = deps;
  });

  // Latest device status frame, tracked independently of React state so tool
  // handlers read it at call time (same pattern as useTuning's statusRef).
  const statusRef = useRef(null);
  useEffect(() => {
    const onSerialLog = data => { statusRef.current = data; };
    const onConnectionChange = connected => {
      if (!connected) statusRef.current = null;
    };
    eventBus.on('serialLog', onSerialLog);
    eventBus.on('connectionChange', onConnectionChange);
    return () => {
      eventBus.off('serialLog', onSerialLog);
      eventBus.off('connectionChange', onConnectionChange);
    };
  }, []);

  useEffect(() => {
    const mc = getModelContext();
    if (!mc || typeof mc.registerTool !== 'function') return undefined;
    // A device with a dashboard of its own (the RTL-SDR stick) gets none of
    // these: they drive the ATS port, never open in that mode, and would tell
    // an agent to ask for a radio connection the page does not offer.
    if (depsRef.current.profile?.dashboardComponent) return undefined;
    // Nor does the demo: an agent would take its invented radio for a real one.
    if (demo) return undefined;

    const requireConnection = () => (serialService.connected ? null : text(NOT_CONNECTED_MSG));

    // Active firmware profile's resolved capabilities, as of the render that
    // triggered this run (see the doc comment above — this effect now
    // re-runs whenever `deps.capabilities` changes identity). Read via
    // depsRef (already populated by the effect above, which runs first on
    // every render) rather than the `deps` closure directly, purely for
    // consistency with every other read in this effect. Each of the four
    // gated tools below is unregistered entirely (not just made to fail
    // politely) when
    // the firmware can't serve it, so an agent is never offered a tool it
    // would only get an error back from.
    const capabilities = depsRef.current.capabilities || {};
    const profile = depsRef.current.profile || null;

    // Named commands the ACTIVE firmware actually has a character for. An
    // absent name is how a device disables a control (see
    // Device.supportsCommand) — offering it here would let an agent put
    // 'undefined' on the wire. With nothing left, the tool below is not
    // registered at all rather than registered and always failing.
    const safeCommands = profile
      ? SAFE_COMMANDS.filter(name => profile.supportsCommand(name))
      : SAFE_COMMANDS;

    // Minimum spacing this firmware's transport must leave between writes.
    // Above a second, "sent" is no longer an honest answer: the write is
    // queued behind the gate, and the pacer — not this tool — decides
    // whether it is queued or refused outright.
    const commandGapMs = profile?.commandGapMs || 0;
    const gapSeconds = Math.round(commandGapMs / 1000);

    // Emit the command, then report whatever the transport's own pacer says
    // about it. Never claims the radio acted: on a gated firmware nothing
    // in the app can observe that.
    const sendPacedCommand = command => new Promise(resolve => {
      let timer = null;
      let settled = false;
      const finish = message => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        eventBus.off('commandPacing', onPacing);
        resolve(message);
      };
      const onPacing = (info = {}) => {
        if (info.refused) {
          finish(
            `Command "${command}" refused: this firmware accepts about one command every ` +
            `${gapSeconds} s and commands are already waiting. Retry once the queue drains.`
          );
          return;
        }
        const waitMs = info.waitMs ?? info.wait ?? info.delayMs ?? 0;
        finish(
          `Command "${command}" queued. This firmware accepts about one command every ` +
          `${gapSeconds} s, so it reaches the radio in roughly ${Math.ceil(waitMs / 1000)} s. ` +
          'Whether the radio acted on it cannot be observed — read the status or ask the user.'
        );
      };
      timer = setTimeout(() => finish(
        `Command "${command}" queued. This firmware accepts about one command every ` +
        `${gapSeconds} s, so it may take several seconds to reach the radio, and whether ` +
        'it acted on it cannot be observed.'
      ), 2000);
      eventBus.on('commandPacing', onPacing);
      eventBus.emit('command', { command, screenshot: false });
    });

    const tools = [
      {
        name: 'get_radio_status',
        description:
          'Read the current status of the connected ATS Mini radio: frequency, ' +
          'mode, band, signal strength (RSSI/SNR), volume, battery voltage and ' +
          'firmware version.',
        inputSchema: { type: 'object', properties: {} },
        // untrustedContentHint: the band name is echoed verbatim from the
        // device's wire protocol (free text from the app's perspective).
        annotations: { readOnlyHint: true, untrustedContentHint: true },
        async execute() {
          const blocked = requireConnection();
          if (blocked) return blocked;
          const status = statusRef.current;
          if (!status) {
            return text(
              'Connected, but no status frames received yet. The radio may be ' +
              'asleep or remote logging may be off (the user can toggle it with the T key).'
            );
          }
          return text(JSON.stringify(describeStatus(status)));
        },
      },
      // Two gates, both necessary. runTune (behind tuneToFreqHz) needs a
      // current status frame to compute a route from, so a firmware that
      // reports no status at all cannot serve this tool. It also needs a
      // way to GET there: either an absolute-frequency command
      // (`fastTune`) or permission to send the encoder cascade
      // (`burstCommands`). A gated firmware has neither — tuneToFrequency
      // refuses the cascade before any write and buildTune returns null —
      // so every call would come back refused. `statusStream` alone is not
      // that second gate: Berndt's value is the truthy string 'sparse'.
      capabilities.statusStream
        && (capabilities.fastTune || capabilities.burstCommands !== false) && {
        name: 'tune_to_frequency',
        description:
          'Tune the ATS Mini radio to a frequency, switching band/mode/step ' +
          'automatically. Frequency is in kHz (e.g. 7200 for 7.2 MHz shortwave, ' +
          '101300 for 101.3 MHz FM). Optionally force a mode.',
        inputSchema: {
          type: 'object',
          properties: {
            frequency_khz: {
              type: 'number',
              description: 'Target frequency in kilohertz',
            },
            mode: {
              type: 'string',
              enum: MODES,
              description: 'Optional receive mode; defaults to a mode valid for the target band',
            },
          },
          required: ['frequency_khz'],
        },
        async execute({ frequency_khz: frequencyKHz, mode } = {}) {
          const blocked = requireConnection();
          if (blocked) return blocked;
          if (!Number.isFinite(frequencyKHz) || frequencyKHz <= 0) {
            return text('Invalid frequency_khz: expected a positive number of kilohertz.');
          }
          const { tuneToFreqHz } = depsRef.current;
          const result = await tuneToFreqHz(Math.round(frequencyKHz * 1000), mode || null);
          return text(describeTuneResult(result));
        },
      },
      safeCommands.length > 0 && {
        name: 'radio_command',
        description:
          'Send a single named remote-control command to the ATS Mini radio ' +
          '(volume, band, mode, step, bandwidth, AGC, backlight, sleep, or ' +
          'encoder rotation). Commands are relative steps, e.g. volumeUp ' +
          'raises volume by one. Encoder clicks and on-device menu navigation ' +
          'are intentionally not exposed. Only the commands the connected ' +
          'firmware actually accepts are listed.' +
          (commandGapMs > 1000
            ? ` This firmware accepts about one command every ${gapSeconds} s; ` +
              'sending faster than that gets refused, not buffered.'
            : ''),
        inputSchema: {
          type: 'object',
          properties: {
            command: { type: 'string', enum: safeCommands },
          },
          required: ['command'],
        },
        async execute({ command } = {}) {
          const blocked = requireConnection();
          if (blocked) return blocked;
          if (!safeCommands.includes(command)) {
            return text(`Unknown command, or one the connected firmware does not accept. Allowed: ${safeCommands.join(', ')}.`);
          }
          // The radio is being shared: ConnectionService refuses volume presses,
          // so say so instead of reporting a send that never happened.
          if ((command === 'volumeUp' || command === 'volumeDown') && serialService.volumeLock?.locked) {
            return text(`Not sent: the volume is locked at ${serialService.volumeLock.level} of 63 while the radio is shared with other listeners.`);
          }
          // Same path as UI buttons (CommandQueue spacing, firmware gating),
          // but with auto-screenshot suppressed: an agent burst of commands
          // would otherwise queue one screenshot per command — pathological
          // over BLE, where each transfer takes ~30 s.
          if (commandGapMs > 1000) return text(await sendPacedCommand(command));
          eventBus.emit('command', { command, screenshot: false });
          return text(`Command "${command}" sent to the radio.`);
        },
      },
      capabilities.memory && {
        name: 'list_memory_slots',
        description: "List the radio's stored memory slots (slot number, band, frequency, mode, and the slot's name when it has one: firmware 2.42+).",
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
        async execute() {
          const blocked = requireConnection();
          if (blocked) return blocked;
          const slots = (depsRef.current.memorySlots || []).filter(s => s && s.frequency > 0);
          if (!slots.length) return text('No memory slots loaded. The radio may still be sending them, or all slots are empty.');
          return text(JSON.stringify(slots.map(s => ({
            slotNumber: s.slotNumber,
            band: s.band,
            frequency: formatFrequencyForMode(s.frequency, s.mode),
            frequencyHz: s.frequency,
            mode: s.mode,
            ...(s.name ? { name: s.name } : {}),
          }))));
        },
      },
      capabilities.memory && {
        name: 'tune_to_memory_slot',
        description: 'Recall a memory slot by its slot number and tune the radio to it.',
        inputSchema: {
          type: 'object',
          properties: {
            slot_number: { type: 'number', description: 'Slot number as shown by list_memory_slots' },
          },
          required: ['slot_number'],
        },
        async execute({ slot_number: slotNumber } = {}) {
          const blocked = requireConnection();
          if (blocked) return blocked;
          // Slots are matched by slotNumber, never by array index — the list
          // is not positional (EiBi saves append out of order).
          const slot = (depsRef.current.memorySlots || []).find(s => s && s.slotNumber === slotNumber);
          if (!slot || !slot.frequency) {
            return text(`Memory slot ${slotNumber} not found or empty. Use list_memory_slots first.`);
          }
          const result = await depsRef.current.tuneToFreqHz(slot.frequency, slot.mode);
          if (!result?.ok) return text(`Recall of slot ${slot.slotNumber} failed. ${describeTuneResult(result)}`);
          return text(`Recalled slot ${slot.slotNumber}. ${describeTuneResult(result)}`);
        },
      },
      {
        name: 'search_eibi_stations',
        description:
          'Search the cached EiBi shortwave broadcast schedule by station name ' +
          'and/or frequency (kHz), optionally only stations on air right now. ' +
          'Works without the radio connected.',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Case-insensitive station name fragment' },
            frequency_khz: { type: 'number', description: 'Match stations within ±5 kHz of this frequency' },
            on_air_only: { type: 'boolean', description: 'Only stations broadcasting at the current UTC time' },
          },
        },
        annotations: {
          readOnlyHint: true,
          // Schedule rows are third-party content echoed back to the agent.
          untrustedContentHint: true,
        },
        async execute({ query, frequency_khz: frequencyKHz, on_air_only: onAirOnly } = {}) {
          const stations = depsRef.current.eibiStations || [];
          if (!stations.length) {
            return text('EiBi schedule not loaded yet — it downloads on first use of the EiBi tab and is then cached offline.');
          }
          const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
          const utcMin = utcMinuteOfDay();
          const utcDay = utcWeekday();
          const matches = [];
          for (const r of stations) {
            if (q && !(r.station || '').toLowerCase().includes(q)) continue;
            if (Number.isFinite(frequencyKHz) && Math.abs(r.freqKHz - frequencyKHz) > 5) continue;
            if (onAirOnly && !isOnAirNow(r, utcMin, utcDay)) continue;
            matches.push({
              station: r.station,
              freqKHz: r.freqKHz,
              mode: r.mode,
              schedule: formatUtcWindow(r),
              days: r.days || 'daily',
              country: r.itu,
              language: r.language,
              target: r.target,
            });
            if (matches.length >= 25) break;
          }
          if (!matches.length) return text('No EiBi stations matched.');
          const note = matches.length >= 25 ? ' (showing first 25 matches — narrow the search for more relevant results)' : '';
          return text(`${JSON.stringify(matches)}${note}`);
        },
      },
      // Gated OFF for a slow-capture firmware (Berndt), not just off/on with
      // every other firmware. This tool's own timeout
      // below is hardcoded to 35 s — right for the hex path (fast over USB,
      // ~30 s worst case over BLE) and for official 2.41+'s binary `c`
      // (half the bytes), but well short of a Berndt transfer, so
      // registering this tool for it would always report the capture as
      // failed even when it completes perfectly, inviting a pointless retry
      // that burns the whole transfer again. A tool that is absent is
      // honest; one that always lies about failing is not.
      Boolean(capabilities.screenshot) && capabilities.screenshotSlow !== true && {
        name: 'take_screenshot',
        description:
          "Capture the radio's display into the app's screenshot gallery, where the user can see it. " +
          'Fast over USB (~2 s), slow over Bluetooth (~30 s).',
        inputSchema: { type: 'object', properties: {} },
        async execute() {
          const blocked = requireConnection();
          if (blocked) return blocked;
          if (serialService.asleep) {
            // takeScreenshot() refuses while the display is off — fail fast
            // instead of waiting out the transfer timeout below.
            return text('Screenshot rejected: the radio display is asleep. Send the sleepOff command first.');
          }
          eventBus.emit('screenshot');
          const finished = await new Promise(resolve => {
            const done = () => {
              clearTimeout(timer);
              eventBus.off('screenshotEnd', done);
              resolve(true);
            };
            // BLE transfers stay under ~30 s. No screenshotEnd fires for a
            // no-data capture (the app's 6 s watchdog clears it silently),
            // so the timeout is the failure path.
            const timer = setTimeout(() => {
              eventBus.off('screenshotEnd', done);
              resolve(false);
            }, 35_000);
            eventBus.on('screenshotEnd', done);
          });
          return text(finished
            ? 'Screenshot transfer finished. If the data decoded correctly it is now visible to the user in the display panel and gallery.'
            : 'Screenshot did not complete in time. The radio may be asleep or the transfer was interrupted; ask the user to check the device.');
        },
      },
      // Falsy entries above (a capability that's off) drop out here, so a
      // firmware that can't serve a tool never has it registered at all.
    ].filter(Boolean);

    const controller = new AbortController();
    const registered = [];
    let cancelled = false;

    (async () => {
      for (const tool of tools) {
        if (cancelled) return;
        try {
          // Current draft shape: options.signal unregisters on abort. Chrome's
          // origin-trial shape ignores unknown extra arguments, so this call
          // is safe there too (cleanup then relies on unregisterTool below).
          await mc.registerTool(tool, { signal: controller.signal });
          if (cancelled) {
            // Cleanup ran while this call was in flight — its unregister pass
            // has already iterated `registered`, so undo this one here (the
            // AbortSignal covers it only on spec-shaped implementations).
            try { mc.unregisterTool?.(tool.name); } catch { /* already gone */ }
            return;
          }
          registered.push(tool.name);
        } catch {
          // Duplicate name (StrictMode remount race) or rejected schema —
          // non-fatal, the app works identically without the tool.
        }
      }
      if (registered.length) {
        eventBus.emit('addLog', {
          message: t('webMcp.toolsRegistered', { count: registered.length, tools: registered.join(', ') }),
        });
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      if (typeof mc.unregisterTool === 'function') {
        registered.forEach(name => {
          try {
            mc.unregisterTool(name);
          } catch {
            // Already unregistered via the AbortSignal path.
          }
        });
      }
    };
    // Re-runs on a capabilities OR profile change — see this function's doc
    // comment above for why that is safe and precisely scoped. `profile` is
    // the frozen registry singleton, so its identity changes only when the
    // active firmware does.
    // Every OTHER live value tool handlers need is still read through refs,
    // so these are the only dependencies: everything else keeps registration
    // from re-running on ordinary ~2 Hz status renders.
  }, [deps.capabilities, deps.profile, demo]);
}
