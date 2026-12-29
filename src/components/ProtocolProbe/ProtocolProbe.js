'use client';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import serialService from '@/services/SerialService';
import { BERNDT_FORBIDDEN_TOKENS } from '@/devices/atsMini/berndtBuild';
import { isPacedRefusal } from '@/services/transports/writePacer';
import S from './ProtocolProbe.module.scss';

// Fixed single-shot probe commands. Sent verbatim via writeRaw with no
// appended terminator: adding one (e.g. '\r') would be exactly the kind of
// guessed protocol detail this tool exists to avoid discovering by capture
// instead. What terminator (if any) alternative firmware expects is itself
// one of the unknowns this probe records.
const PROBE_COMMANDS = ['?', '4', 'user', 'log', 'ram', '5'];

// Tokens a firmware must never receive from this panel — the ones whose
// known semantics are destructive (erase, rename, delete) or whose
// argument form is unknown. Matched by prefix as well as equality: on a
// line-oriented console `erase` and `erase 3` reach the same handler.
//
// Kept here, keyed by profile id, rather than on the Device: nothing else
// in the app needs the list, and a device that grows its own
// `forbiddenTokens` field wins over this map without touching it.
const FORBIDDEN_TOKENS_BY_PROFILE = Object.freeze({
  berndt: BERNDT_FORBIDDEN_TOKENS,
});

function forbiddenTokensFor(profile) {
  if (!profile) return [];
  return profile.forbiddenTokens || FORBIDDEN_TOKENS_BY_PROFILE[profile.id] || [];
}

// Whether the active firmware's console reads a whole LINE before it
// dispatches, which is the only kind that can receive a multi-character
// payload at all.
//
// On a single-character dispatcher — the official firmware, and Monster —
// 'user' is not one unknown word: it is four commands. Against
// src/const/commands.js that is 'u' (unmapped), 's' previousStep, 'e' the
// encoder click (which opens the on-device menu) and 'r' left rotation. So
// the probe panel would silently retune and re-configure the radio most
// users are running, while looking like it asked one question.
//
// `terminator` is the existing structural statement of the difference and
// the reason it is read here rather than a new flag: Berndt declares '\n'
// because its console does readStringUntil('\n') and never dispatches a
// bare character; official and Monster declare '' because the bare
// character IS the whole command.
//
// An absent/unknown profile counts as a character dispatcher. That is
// berndtBuild.js's inverse rule applied here: unknown is the ordinary
// case, so it must be treated as the dangerous one.
//
// This gate REFUSES a payload; it never appends a terminator to make one
// deliverable. Appending is still forbidden (see PROBE_COMMANDS above) —
// what framing a firmware expects is one of the unknowns this panel
// captures, not one it may assume.
function isLineOrientedConsole(profile) {
  return Boolean(profile && profile.terminator);
}

// A payload only a line-oriented console may receive.
function isMultiChar(payload) {
  return typeof payload === 'string' && payload.length > 1;
}

function findForbiddenToken(payload, tokens) {
  return tokens.find(token => payload === token || payload.startsWith(token)) || null;
}

// Delay-measurement sweep: starts at 1000 ms, halves each
// step, stops once the next value would drop under 30 ms. Computed from the
// fixed start rather than iteratively halved-and-rounded, so the sequence is
// deterministic: 1000, 500, 250, 125, 63, 31.
const DELAY_SWEEP_START_MS = 1000;
const DELAY_SWEEP_FLOOR_MS = 30;
function buildDelaySweep() {
  const steps = [];
  for (let divisor = 1; DELAY_SWEEP_START_MS / divisor >= DELAY_SWEEP_FLOOR_MS; divisor *= 2) {
    steps.push(Math.round(DELAY_SWEEP_START_MS / divisor));
  }
  return steps;
}
const DELAY_SWEEP_STEPS_MS = buildDelaySweep();

// The byte the delay sweep bursts, up to 100 times per gap step. Named so
// the forbidden-token check below can test it once, before the sweep
// starts, rather than per iteration.
//
// It must be a byte that cannot MOVE a radio, on any firmware, at any
// build — a burst is the one place a wrong guess is multiplied by a
// hundred. This used to be 'R', which on the Berndt BLE build writes
// straight into the volatile encoder-step counter: a hundred raw rotary
// steps, silently walking the radio off frequency.
//
// '?' is NOT unmapped everywhere. The note that stood here called it
// unmapped on both Berndt builds, and that was false. What is
// actually known:
//   - targetSSTVa: absent from the token set, and this firmware has no
//     default branch, so it emits zero bytes and does nothing.
//   - targetBLEtest: PRESENT. It prints the status/telemetry line beginning
//     '400,' — a line only that build prints, which is one
//     of the three things that identified the bench radio as the other
//     build.
//   - Monster answers with its options list; the official firmware ignores
//     it (its handler's default branch returns without acting).
// So the burst is up to 100 STATUS-LINE REQUESTS, not 100 encoder steps.
// Every one of those dispatches is a read: it prints, or it does nothing.
// None of them writes a setting, a store or a tuning variable on any build
// analysed so far, which is what the payload has to satisfy — being
// unmapped was never the requirement, only a stronger claim that happened
// to be untrue. What it does cost is reply bytes and, on a gated firmware,
// gate windows; measuring that gate is the point of the sweep.
//
// It is also what the before/after readings send, so the burst and the
// readings exercise the same dispatch. Any replacement belongs in
// BERNDT_FORBIDDEN_TOKENS' company: check berndtBuild.js first, then
// the test in scripts/test-devices.mjs that refuses a forbidden sweep
// payload.
const SWEEP_PAYLOAD = '?';

// Readback capture window for the `?` before/after readings: UI capture-
// window choices, not protocol facts — how long this panel waits for tapped
// bytes to stop arriving before treating a reply as complete, and a hard cap
// so firmware that never replies (official firmware ignores `?` outright)
// can't hang the sweep. The reply's own shape/terminator is not assumed
// anywhere here; it is captured byte-for-byte.
const READBACK_QUIET_MS = 300;
const READBACK_MAX_WAIT_MS = 3000;
// Pause after the last byte of a gap's burst, before asking for the "after"
// reading — lets whatever the burst triggered settle before the readback.
const SETTLE_BEFORE_READBACK_MS = 250;

// Cap on retained raw-capture rows, mirroring Terminal's maxLogEntries so a
// long-running probe session cannot grow the DOM/memory without bound.
const MAX_CAPTURE_ROWS = 500;
const BYTES_PER_ROW = 16;

let nextRowId = 0;
let nextDecodedId = 0;
const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

// Shared byte -> {hex, ascii} formatting for one row's worth of bytes (<=
// BYTES_PER_ROW), used by both the persistent raw-view table and the sweep's
// ephemeral before/after/in-between dumps.
function formatByteRow(bytes) {
  const hex = Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join(' ');
  const ascii = Array.from(bytes)
    .map(b => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.'))
    .join('');
  return { hex, ascii };
}

// Renders a byte chunk as offset+hex+ASCII row OBJECTS for the persistent,
// keyed raw-view table. `offsetStart` is the running byte offset into the
// whole capture session, not just this chunk. Operates directly on the bytes
// tapped ahead of WireDecoder — no text decoding, no re-encoding, no attempt
// to re-split by line.
function toHexDumpRows(offsetStart, bytes) {
  const rows = [];
  for (let i = 0; i < bytes.length; i += BYTES_PER_ROW) {
    const { hex, ascii } = formatByteRow(bytes.subarray(i, i + BYTES_PER_ROW));
    rows.push({ id: nextRowId++, offset: offsetStart + i, hex, ascii });
  }
  return rows;
}

// Renders a byte chunk as one multi-line hexdump-style STRING (for the
// sweep's ephemeral before/after/in-between readings — a plain string for a
// <pre>, not a keyed list, so no row ids are needed).
function formatHexDump(bytes) {
  if (!bytes || bytes.length === 0) return '';
  const lines = [];
  for (let i = 0; i < bytes.length; i += BYTES_PER_ROW) {
    const { hex, ascii } = formatByteRow(bytes.subarray(i, i + BYTES_PER_ROW));
    lines.push(`${i.toString(16).padStart(8, '0')}  ${hex.padEnd(BYTES_PER_ROW * 3 - 1, ' ')}  ${ascii}`);
  }
  return lines.join('\n');
}

// Compact single-line hex (no offsets/ASCII) for the exportable session-line
// summary of a sweep row — the full multi-line dumps are exported separately,
// one row per formatHexDump line, via pushSessionLine('raw', ...).
function bytesToCompactHex(bytes) {
  if (!bytes || bytes.length === 0) return '';
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

function concatBytes(chunks) {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function ProtocolProbePanel() {
  const t = useTranslations('ProtocolProbe');
  const [connected, setConnected] = useState(false);
  // Primary raw view: hex-dump rows built directly from tapped bytes.
  const [rows, setRows] = useState([]);
  // Secondary mirror of what WireDecoder's `addLog` surfaces — kept only for
  // side-by-side comparison against the primary view above; see the effect
  // below for why it is not the source of truth.
  const [decodedLines, setDecodedLines] = useState([]);
  const [captureCount, setCaptureCount] = useState(0);
  const [sending, setSending] = useState(false);
  const [lastAction, setLastAction] = useState(null);
  const [sweepRunning, setSweepRunning] = useState(false);
  const [sweepResults, setSweepResults] = useState([]);
  const [sweepStatus, setSweepStatus] = useState('');
  // Small default: each gap step pays for two `?` readback round-trips (up
  // to READBACK_MAX_WAIT_MS each) on top of N sends spaced gapMs apart, so a
  // smaller default keeps a first run of the full sweep from taking minutes.
  const [repeatsPerGap, setRepeatsPerGap] = useState('5');
  // Probe writes go through the transport's pacer like every other write, so
  // a gated firmware (Berndt: about one command per 5 s window) does not
  // silently swallow them. The opt-out exists because the gate itself is one
  // of the things this panel measures — it is deliberate, checked off by
  // hand, and warned about in the copy beside it.
  const [ignoreGate, setIgnoreGate] = useState(false);
  // Which firmware's forbidden-token list applies right now. Re-read on
  // profile changes rather than captured once: the detector can switch the
  // active profile mid-session.
  const [forbiddenTokens, setForbiddenTokens] = useState(() => forbiddenTokensFor(serialService.profile));
  // Whether the active firmware's console is line-oriented, i.e. whether a
  // multi-character payload may be sent to it at all. Refreshed by the same
  // two events as forbiddenTokens, for the same reason.
  const [lineOriented, setLineOriented] = useState(() => isLineOrientedConsole(serialService.profile));

  const offsetRef = useRef(0);
  // Full session transcript for export — every tapped raw row, every
  // decoded-mirror line, every tx command, error and sweep summary, in
  // order. Kept in a ref (not state) because export is pull-based and does
  // not need a render on every append.
  const sessionLinesRef = useRef([]);
  const abortSweepRef = useRef(false);
  // The connection facade's setRawTap() accepts exactly one function (see
  // ConnectionService.setRawTap) — it is not a pub/sub event. This Set is
  // this component's own internal fan-out over that single slot: the main
  // raw-view listener below is added for the panel's whole mounted
  // lifetime, and sendAndCapture / the sweep's "bytes in between" collector
  // add/remove themselves only for the span of one capture.
  const rawTapListenersRef = useRef(new Set());

  useEffect(() => {
    // No initial sync read of serialService.connected: a page load always
    // starts disconnected (Web Serial requires a fresh user gesture to
    // reconnect — see CockpitMode.js for the same reasoning), so the
    // `useState(false)` initial value above is already correct and this
    // effect only needs to subscribe to future changes.
    const applyProfile = () => {
      setForbiddenTokens(forbiddenTokensFor(serialService.profile));
      setLineOriented(isLineOrientedConsole(serialService.profile));
    };
    const handleConnectionChange = isConnected => {
      setConnected(isConnected);
      applyProfile();
    };
    const handleProfileChange = () => applyProfile();
    eventBus.on('connectionChange', handleConnectionChange);
    eventBus.on('profileChanged', handleProfileChange);
    return () => {
      eventBus.off('connectionChange', handleConnectionChange);
      eventBus.off('profileChanged', handleProfileChange);
    };
  }, []);

  const pushSessionLine = useCallback((direction, text) => {
    sessionLinesRef.current.push({ ts: new Date().toISOString(), direction, text });
    setCaptureCount(sessionLinesRef.current.length);
  }, []);

  // Installs the one raw tap this component ever registers with the
  // connection facade, for its whole mounted lifetime, and clears it on
  // unmount. This sits ahead of WireDecoder (see ConnectionService.setRawTap
  // / UsbSerialTransport / BleTransport), so nothing reaching the listeners
  // below has gone through the app's own line assembly, hex-only filtering,
  // or decoding.
  //
  // Reading `addLog` instead of this raw tap would reopen three distinct
  // failures: a purely hex-shaped reply is silently and permanently dropped
  // by WireDecoder's `isHexData` heuristic; an unterminated reply stays
  // invisible until some later, unrelated newline flushes it merged with
  // whatever followed; and even an ordinary line arrives prefixed with
  // "Received: ", not verbatim.
  useEffect(() => {
    const listeners = rawTapListenersRef.current;
    serialService.setRawTap(bytes => {
      listeners.forEach(fn => fn(bytes));
    });
    return () => serialService.setRawTap(null);
  }, []);

  // Primary raw view: every tapped chunk becomes hex-dump rows straight from
  // its own bytes — no text decoding, no re-encoding, no line splitting, and
  // no dependency on whatever WireDecoder does or does not surface.
  useEffect(() => {
    const handleRawChunk = bytes => {
      if (!bytes || bytes.length === 0) return;
      const newRows = toHexDumpRows(offsetRef.current, bytes);
      offsetRef.current += bytes.length;
      newRows.forEach(row => {
        pushSessionLine(
          'raw',
          `${row.offset.toString(16).padStart(8, '0')}  ${row.hex.padEnd(BYTES_PER_ROW * 3 - 1, ' ')}  ${row.ascii}`
        );
      });
      setRows(prev => {
        const updated = [...prev, ...newRows];
        return updated.length > MAX_CAPTURE_ROWS ? updated.slice(-MAX_CAPTURE_ROWS) : updated;
      });
    };
    const listeners = rawTapListenersRef.current;
    listeners.add(handleRawChunk);
    return () => listeners.delete(handleRawChunk);
  }, [pushSessionLine]);

  // Secondary, clearly-labelled mirror of what WireDecoder's `addLog` events
  // surface — useful for direct comparison against the raw view above (e.g.
  // to see exactly what WireDecoder dropped or reshaped), never as this
  // panel's own record of truth.
  useEffect(() => {
    const handleDecodedLog = ({ message }) => {
      if (typeof message !== 'string' || message.length === 0) return;
      pushSessionLine('decoded', message);
      setDecodedLines(prev => {
        const updated = [...prev, { id: nextDecodedId++, message }];
        return updated.length > MAX_CAPTURE_ROWS ? updated.slice(-MAX_CAPTURE_ROWS) : updated;
      });
    };
    eventBus.on('addLog', handleDecodedLog);
    return () => eventBus.off('addLog', handleDecodedLog);
  }, [pushSessionLine]);

  // The single choke point every probe write goes through. Three rules live
  // here so no call path can miss them: a forbidden token never reaches the
  // wire, a multi-character payload only ever reaches a line-oriented
  // console, and the write is paced by the transport unless the gate opt-out
  // below is explicitly checked. The payload itself is still sent verbatim,
  // with no terminator appended (see PROBE_COMMANDS' comment).
  const sendRaw = useCallback(async payload => {
    const blocked = findForbiddenToken(payload, forbiddenTokens);
    if (blocked !== null) {
      throw new Error(t('forbidden.refused', { command: payload, token: blocked }));
    }
    // Checked after the forbidden list so a payload that is both names the
    // destructive reason, which is the more specific one.
    if (isMultiChar(payload) && !lineOriented) {
      throw new Error(t('charDispatch.refused', { command: payload }));
    }
    // The 'tx' line is written AFTER the write resolves, never before it. A
    // paced write can be refused outright by the transport (it throws), and
    // a transcript that records the attempt as a send is exactly the kind of
    // wrong protocol conclusion this panel exists to prevent. It also puts
    // the timestamp at the moment the byte left, not at the moment it was
    // requested — up to a full gate window earlier.
    await serialService.writeRaw(payload, { paced: !ignoreGate });
    pushSessionLine('tx', payload);
  }, [pushSessionLine, forbiddenTokens, lineOriented, ignoreGate, t]);

  // Sends `command` and collects every tapped byte chunk that arrives until
  // either READBACK_QUIET_MS pass with no new activity or READBACK_MAX_WAIT_MS
  // is reached, then resolves with the concatenated raw bytes. Reads from the
  // same pre-decoder tap as the main raw view (via rawTapListenersRef), not
  // `addLog` — the `?` reply's shape is exactly one of the unknowns section
  // 1a of the capture note exists to pin down, so capturing it through the
  // same lossy path this whole fix exists to route around would defeat the
  // point. Nothing here parses, trims, or otherwise interprets the reply.
  // Subscribes before sending so a very fast reply can't be missed.
  const sendAndCapture = useCallback((command, {
    quietMs = READBACK_QUIET_MS,
    maxWaitMs = READBACK_MAX_WAIT_MS,
  } = {}) => new Promise(resolve => {
    const chunks = [];
    let settleTimer = null;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      rawTapListenersRef.current.delete(handleChunk);
      clearTimeout(settleTimer);
      clearTimeout(maxTimer);
      resolve(concatBytes(chunks));
    };
    const handleChunk = bytes => {
      chunks.push(bytes);
      clearTimeout(settleTimer);
      settleTimer = setTimeout(finish, quietMs);
    };
    rawTapListenersRef.current.add(handleChunk);
    const maxTimer = setTimeout(finish, maxWaitMs);
    sendRaw(command).catch(err => {
      if (textEncoder) chunks.push(textEncoder.encode(`[writeRaw(${command}) failed: ${err.message}]`));
    });
  }), [sendRaw]);

  const busy = sending || sweepRunning;

  const handleSendProbe = useCallback(async command => {
    if (busy || !connected) return;
    const blocked = findForbiddenToken(command, forbiddenTokens);
    if (blocked !== null) {
      const reason = t('forbidden.refused', { command, token: blocked });
      pushSessionLine('refused', reason);
      setLastAction({ command, ok: false, error: reason });
      return;
    }
    // Mirrors sendRaw's own rule so the transcript records the refusal with
    // the same wording the button's disabled state already explains. sendRaw
    // still enforces it — this is the readable path, not the guard.
    if (isMultiChar(command) && !lineOriented) {
      const reason = t('charDispatch.refused', { command });
      pushSessionLine('refused', reason);
      setLastAction({ command, ok: false, error: reason });
      return;
    }
    setSending(true);
    setLastAction(null);
    try {
      await sendRaw(command);
      setLastAction({ command, ok: true });
    } catch (err) {
      pushSessionLine('error', `writeRaw(${command}) failed: ${err.message}`);
      setLastAction({ command, ok: false, error: err.message });
    } finally {
      setSending(false);
    }
  }, [busy, connected, sendRaw, pushSessionLine, forbiddenTokens, lineOriented, t]);

  // Burst-and-readback delay measurement. For each gap G:
  //   1. send `?` and capture the reply byte-for-byte (the "before" reading).
  //   2. send SWEEP_PAYLOAD ('?', see its own comment) N times, G ms apart,
//      tapping every byte that arrives.
  //   3. wait a short settle period, then send `?` again and capture that
  //      reply byte-for-byte (the "after" reading).
  //   4. log G, N/sent, both readings, every raw byte seen in between, and a
  //      secondary addLog-based line count.
  // Nothing here parses either reading or computes a pass/fail verdict — the
  // `?` reply's shape is exactly one of the unknowns this panel exists to
  // discover, so a parser written now would be a guess. The human reads the
  // rows. "Raw lines observed" stays as a secondary, addLog-based signal,
  // useful only on firmware that streams status on its own; the "bytes in
  // between" column is the primary, tap-based record.
  const runDelaySweep = useCallback(async () => {
    if (busy || !connected) return;
    const blocked = findForbiddenToken(SWEEP_PAYLOAD, forbiddenTokens);
    if (blocked !== null) {
      const reason = t('forbidden.refused', { command: SWEEP_PAYLOAD, token: blocked });
      pushSessionLine('refused', reason);
      setSweepStatus(reason);
      return;
    }
    const n = Math.max(1, Math.min(100, parseInt(repeatsPerGap, 10) || 1));
    setSweepRunning(true);
    setSweepResults([]);
    abortSweepRef.current = false;

    for (const gapMs of DELAY_SWEEP_STEPS_MS) {
      if (abortSweepRef.current) break;
      setSweepStatus(t('sweep.statusRunning', { gapMs }));

      const beforeReading = await sendAndCapture('?');
      if (abortSweepRef.current) break;

      let rawLinesObserved = 0;
      const betweenChunks = [];
      const handleAnyLog = () => { rawLinesObserved++; };
      const handleBetweenChunk = bytes => { betweenChunks.push(bytes); };
      eventBus.on('addLog', handleAnyLog);
      rawTapListenersRef.current.add(handleBetweenChunk);

      let sentCount = 0;
      let refusedCount = 0;
      for (let i = 0; i < n; i++) {
        if (abortSweepRef.current) break;
        try {
          await sendRaw(SWEEP_PAYLOAD);
          sentCount++;
        } catch (err) {
          // A gate refusal is DATA on a paced firmware, not a malfunction:
          // the transport declined this write because writes are already
          // waiting. It is counted separately and the sweep continues —
          // counting it as sent would overstate the burst by exactly the
          // number the row is supposed to measure. Any other failure still
          // stops the sweep.
          if (isPacedRefusal(err)) {
            refusedCount++;
            pushSessionLine('refused', `sweep write refused by the gate at gap=${gapMs}ms: ${err.message}`);
            await new Promise(resolve => setTimeout(resolve, gapMs));
            continue;
          }
          pushSessionLine('error', `sweep writeRaw failed at gap=${gapMs}ms: ${err.message}`);
          abortSweepRef.current = true;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, gapMs));
      }

      // A mid-burst Stop still gets a settle + readback + logged row: partial,
      // honestly labelled data beats silently discarding what was captured.
      const wasAborted = abortSweepRef.current;

      await new Promise(resolve => setTimeout(resolve, SETTLE_BEFORE_READBACK_MS));
      eventBus.off('addLog', handleAnyLog);
      rawTapListenersRef.current.delete(handleBetweenChunk);

      const afterReading = await sendAndCapture('?');
      const bytesInBetween = concatBytes(betweenChunks);

      // `sent` is how many writes actually went out, not the requested `n` —
      // neither a Stop mid-burst nor a write the gate refused may be
      // reported as bytes that reached the radio.
      const result = {
        gapMs, n, sent: sentCount, refused: refusedCount, aborted: wasAborted,
        beforeReading, afterReading, bytesInBetween, rawLinesObserved,
      };
      pushSessionLine(
        'sweep',
        `gap=${gapMs}ms requestedN=${n} sent=${sentCount} refusedByGate=${refusedCount}` +
          `${wasAborted ? ' (aborted)' : ''} ` +
          `beforeHex=${bytesToCompactHex(beforeReading)} betweenHex=${bytesToCompactHex(bytesInBetween)} ` +
          `afterHex=${bytesToCompactHex(afterReading)} rawLinesObserved(addLog,secondary)=${rawLinesObserved}`
      );
      setSweepResults(prev => [...prev, result]);
    }

    setSweepStatus(t('sweep.statusDone'));
    setSweepRunning(false);
  }, [busy, connected, repeatsPerGap, sendRaw, sendAndCapture, pushSessionLine, forbiddenTokens, t]);

  const stopSweep = useCallback(() => {
    abortSweepRef.current = true;
  }, []);

  const handleExport = useCallback(() => {
    const lines = sessionLinesRef.current.map(
      l => `[${l.ts}] ${l.direction.toUpperCase()}: ${l.text}`
    );
    if (lines.length === 0) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const blob = new Blob([lines.join('\n')], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ats-mini-probe-capture-${stamp}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  }, []);

  const sendDisabled = !connected || busy;
  // The payloads this firmware's console cannot receive, named in full so a
  // greyed-out button reads as a stated rule rather than as a broken panel.
  const charDispatchBlocked = lineOriented ? [] : PROBE_COMMANDS.filter(isMultiChar);

  return (
    <section className={S.panel} aria-labelledby="protocol-probe-heading">
      <h3 id="protocol-probe-heading">{t('heading')}</h3>
      <p className={S.intro}>{t('intro')}</p>
      {!connected && <p className={S.hint}>{t('connectHint')}</p>}

      <div className={S.group}>
        <h4 id="protocol-probe-commands-heading">{t('commands.heading')}</h4>
        <p className={S.description}>{t('commands.description')}</p>
        <div className={S.buttonRow} role="group" aria-labelledby="protocol-probe-commands-heading">
          {PROBE_COMMANDS.map(command => {
            const charBlocked = charDispatchBlocked.includes(command);
            return (
              <button
                key={command}
                type="button"
                onClick={() => handleSendProbe(command)}
                disabled={sendDisabled || charBlocked}
                aria-describedby={charBlocked ? 'protocol-probe-char-dispatch' : undefined}
              >
                {t('commands.sendLabel', { command })}
              </button>
            );
          })}
        </div>
        {/* Why those buttons are dead, stated on the page and not only in
            a tooltip: a disabled button is not focusable, so a describedby
            alone would never be announced. */}
        {charDispatchBlocked.length > 0 && (
          <p className={S.warning} id="protocol-probe-char-dispatch">
            {t('charDispatch.note', { commands: charDispatchBlocked.join('  ') })}
          </p>
        )}
        {/* Named in full, so a refusal later reads as a rule the panel
            already stated rather than as a malfunction. */}
        {forbiddenTokens.length > 0 && (
          <p className={S.warning}>
            {t('forbidden.note', { tokens: forbiddenTokens.join('  ') })}
          </p>
        )}
        <label className={S.gateOptOut}>
          <input
            type="checkbox"
            checked={ignoreGate}
            onChange={e => setIgnoreGate(e.target.checked)}
            disabled={busy}
          />
          {t('pacing.optOutLabel')}
        </label>
        <p className={ignoreGate ? S.warning : S.description}>
          {ignoreGate ? t('pacing.optOutWarning') : t('pacing.pacedNote')}
        </p>
        <p className={S.status} role="status" aria-live="polite">
          {lastAction &&
            (lastAction.ok
              ? t('commands.lastSentOk', { command: lastAction.command })
              : t('commands.lastSentError', { command: lastAction.command, error: lastAction.error }))}
        </p>
      </div>

      <div className={S.group}>
        <h4 id="protocol-probe-sweep-heading">{t('sweep.heading')}</h4>
        <p className={S.description}>{t('sweep.description')}</p>
        <div className={S.sweepControls}>
          <label className={S.field} htmlFor="protocol-probe-repeats">
            {t('sweep.repeatsLabel')}
            <input
              id="protocol-probe-repeats"
              type="number"
              min={1}
              max={100}
              value={repeatsPerGap}
              onChange={e => setRepeatsPerGap(e.target.value)}
              disabled={busy}
            />
          </label>
          <div className={S.buttonRow}>
            <button type="button" onClick={runDelaySweep} disabled={sendDisabled}>
              {t('sweep.start')}
            </button>
            <button type="button" onClick={stopSweep} disabled={!sweepRunning}>
              {t('sweep.stop')}
            </button>
          </div>
        </div>
        <p className={S.status} role="status" aria-live="polite">{sweepStatus}</p>

        {sweepResults.length > 0 && (
          <div className={S.sweepResults}>
            {sweepResults.map((r, idx) => (
              <details
                key={r.gapMs}
                className={S.sweepResult}
                open={idx === sweepResults.length - 1}
              >
                <summary>
                  {r.aborted
                    ? t('sweep.resultSummaryAborted', {
                        gapMs: r.gapMs,
                        n: r.n,
                        sent: r.sent,
                        rawLinesObserved: r.rawLinesObserved,
                      })
                    : t('sweep.resultSummary', {
                        gapMs: r.gapMs,
                        n: r.n,
                        sent: r.sent,
                        rawLinesObserved: r.rawLinesObserved,
                      })}
                </summary>
                {/* Stated in the row itself, not only in the export: a
                    refused write reaching the radio is the conclusion a
                    reader would otherwise draw from `n`. */}
                {r.refused > 0 && (
                  <p className={S.warning}>{t('sweep.gateRefused', { refused: r.refused })}</p>
                )}
                <dl className={S.sweepDetail}>
                  <dt>{t('sweep.beforeReading')}</dt>
                  <dd className={S.mono}>
                    <pre>{formatHexDump(r.beforeReading) || t('sweep.noReply')}</pre>
                  </dd>
                  <dt>{t('sweep.bytesInBetween')}</dt>
                  <dd className={S.mono}>
                    <pre>{formatHexDump(r.bytesInBetween) || t('sweep.noneObserved')}</pre>
                  </dd>
                  <dt>{t('sweep.afterReading')}</dt>
                  <dd className={S.mono}>
                    <pre>{formatHexDump(r.afterReading) || t('sweep.noReply')}</pre>
                  </dd>
                </dl>
              </details>
            ))}
          </div>
        )}
      </div>

      <div className={S.group}>
        <h4 id="protocol-probe-raw-heading">{t('rawView.heading')}</h4>
        <p className={S.description}>{t('rawView.description')}</p>
        <div className={S.tableScroll} role="log" aria-labelledby="protocol-probe-raw-heading">
          {rows.length === 0 ? (
            <p className={S.description}>{t('rawView.empty')}</p>
          ) : (
            <table>
              <caption className={S.srOnly}>{t('rawView.heading')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('rawView.offsetColumn')}</th>
                  <th scope="col">{t('rawView.hexColumn')}</th>
                  <th scope="col">{t('rawView.asciiColumn')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(row => (
                  <tr key={row.id}>
                    <td className={S.mono}>{row.offset.toString(16).padStart(8, '0')}</td>
                    <td className={S.mono}>{row.hex}</td>
                    <td className={S.mono}>{row.ascii}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <details className={S.secondaryDetails}>
          <summary>{t('rawView.decoderViewHeading')}</summary>
          <p className={S.description}>{t('rawView.decoderViewDescription')}</p>
          <div className={S.tableScroll} role="log" aria-label={t('rawView.decoderViewHeading')}>
            {decodedLines.length === 0 ? (
              <p className={S.description}>{t('rawView.decoderViewEmpty')}</p>
            ) : (
              <ul className={S.decodedList}>
                {decodedLines.map(d => (
                  <li key={d.id} className={S.mono}>{d.message}</li>
                ))}
              </ul>
            )}
          </div>
        </details>
      </div>

      <div className={S.buttonRow}>
        <button type="button" onClick={handleExport} disabled={captureCount === 0}>
          {t('export')}
        </button>
      </div>
    </section>
  );
}

// Gates the whole panel on `?probe=1`. useSearchParams() must be wrapped in
// a Suspense boundary or Next.js de-opts the entire route to fully dynamic
// rendering at build time; keeping that boundary local to this component
// (rather than in page.js, or on useSearchParams in the page component
// itself) is deliberate — src/hooks/useShareConfig.js reads its own query
// params from window.location.search specifically to avoid forcing that
// collapse on the home page. Isolating the boundary here means only this
// leaf is dynamic; the rest of the prerendered shell is unaffected.
function ProtocolProbeGate() {
  const searchParams = useSearchParams();
  if (searchParams.get('probe') !== '1') return null;
  return <ProtocolProbePanel />;
}

export default function ProtocolProbe() {
  return (
    <Suspense fallback={null}>
      <ProtocolProbeGate />
    </Suspense>
  );
}
