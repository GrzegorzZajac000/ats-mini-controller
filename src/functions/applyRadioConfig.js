import eventBus from '@/class/EventBus';
import serialService from '@/services/SerialService';
import { getStepTable, getBandwidthTable } from '@/const/scanParams';
import { t } from '@/i18n/t';
import { getDevice, DEFAULT_DEVICE_ID } from '@/devices/registry';

// Applies the non-frequency reception knobs from a shared config (bandwidth,
// step, AGC, volume) AFTER the frequency + mode have been tuned. The device
// has no absolute-set command for any of these, so each is reached by emitting
// relative commands and confirming against the status frame — the same
// approach ControlButtons and spectrumScan use. Frequency + mode are handled
// separately by the proven tuneToFrequency engine, so this runs last: a band
// or mode switch resets step/bandwidth on the device, and doing these first
// would be undone.

const CANCELLED = 'Apply cancelled';

// Hard cap on relative steps for a numeric field (AGC / volume). Well above the
// widest real span (volume is 0..63), so a reachable target always lands, but a
// finite backstop against an out-of-range URL value ever storming the hardware.
const MAX_LINEAR_STEPS = 128;

/**
 * Abort-aware wait for the next serialLog frame.
 */
const waitForLog = (abortRef, timeoutMs = 3000) =>
  new Promise((resolve, reject) => {
    let done = false;
    const cleanup = () => {
      done = true;
      clearInterval(poll);
      clearTimeout(timer);
      eventBus.off('serialLog', handler);
    };
    const poll = setInterval(() => {
      if (abortRef?.current && !done) { cleanup(); reject(new Error(CANCELLED)); }
    }, 100);
    const timer = setTimeout(() => {
      if (!done) { cleanup(); reject(new Error(t('shareConfig.timeoutWaitingForData'))); }
    }, timeoutMs);
    const handler = data => { if (!done) { cleanup(); resolve(data); } };
    eventBus.on('serialLog', handler);
  });

const sendAndConfirm = async (char, abortRef) => {
  await serialService.writeRaw(char);
  try {
    return await waitForLog(abortRef, 3000);
  } catch (e) {
    if (e.message === CANCELLED) throw e;
    return null; // no frame (logging off) — keep going, the next step re-reads
  }
};

// Circular shortest-path over a cyclic table (step/bandwidth navigate by W/w,
// S/s which wrap around).
const circularRoute = (length, from, to) => {
  if (from === to || from < 0 || to < 0 || length <= 1) return { dir: 'next', count: 0 };
  const fwd = (to - from + length) % length;
  const bwd = (from - to + length) % length;
  return fwd <= bwd ? { dir: 'next', count: fwd } : { dir: 'prev', count: bwd };
};

// Emit `count` copies of `char`, confirming each and stopping early once the
// predicate holds (guards against overshoot if a frame is missed). Used for the
// step/bandwidth cyclic tables, where `count` is table-bounded.
const cycle = async (char, count, abortRef, predicate) => {
  let last = null;
  for (let i = 0; i < count; i++) {
    if (abortRef?.current) throw new Error(CANCELLED);
    const frame = await sendAndConfirm(char, abortRef);
    if (frame) last = frame;
    if (predicate && last && predicate(last)) break;
  }
  return last;
};

// Step a numeric status field (AGC index, volume) toward `target` with up/down
// commands. Unlike the cyclic tables, these have no absolute range known to the
// app, so nothing is assumed:
//   • Polarity is discovered — if a confirmed frame moves the value AWAY from
//     the target, the direction flips (the firmware's agcUp/agcDown vs the
//     reported agcIdx direction is not documented).
//   • Saturation ends it — if the value stops changing, the device clamped and
//     the target is unreachable, so we stop instead of hammering the limit.
//   • A hard step cap and a silent-device cutoff bound the total commands, so an
//     out-of-range URL value can never turn into a runaway command storm.
const stepNumericField = async ({ upChar, downChar, current, target, readField, abortRef }) => {
  let cur = current;
  let dir = target > cur ? 'up' : 'down';
  let misses = 0;
  for (let i = 0; i < MAX_LINEAR_STEPS && cur !== target; i++) {
    if (abortRef?.current) throw new Error(CANCELLED);
    const frame = await sendAndConfirm(dir === 'up' ? upChar : downChar, abortRef);
    const next = frame ? readField(frame) : null;
    if (!Number.isFinite(next)) {
      if (++misses >= 3) break; // no confirmations — logging off / device silent
      continue;
    }
    misses = 0;
    if (next === cur) break; // device clamped — target is out of range
    if (Math.abs(next - target) > Math.abs(cur - target)) {
      dir = dir === 'up' ? 'down' : 'up'; // moved away — wrong polarity, reverse
    }
    cur = next;
  }
  return cur;
};

/**
 * Apply bandwidth / step / AGC / volume from a shared config.
 * @param {Object} cfg - { bw?, step?, agc?, vol? } (freq/mode already applied).
 * @param {() => (Object|null)} getStatus - Returns the latest device status.
 * @param {{current: boolean}} abortRef - Set .current to abort.
 * @param {(msg: string) => void} [onStatus] - Progress reporter.
 * @param {Object} [profile] - The active firmware profile. Commands are
 *   looked up on it rather than from a static official command map —
 *   correct today only because all three registered profiles happen to
 *   agree on these eight characters. Defaults to official so a caller that
 *   omits it keeps behaving exactly as before.
 * @async
 * @throws {Error} When the active firmware refuses multi-command sequences.
 * @returns {Promise<void>}
 */
export async function applyRadioParams(cfg, getStatus, abortRef, onStatus, profile = getDevice(DEFAULT_DEVICE_ID)) {
  // Refuse before reading status, before any loop, before any wire write.
  // Every knob below is reached by EMITTING RELATIVE COMMANDS — a firmware
  // that accepts one command per gate window turns a single volume target
  // into minutes of uncancellable writes, and the characters themselves
  // come straight off `profile.commands`, which on such a firmware may not
  // carry them at all (`commands.volumeUp` is then `undefined`, and
  // writeRaw would put the literal string 'undefined' on the wire).
  //
  // Thrown, not returned: this function has no failure return shape, and
  // its one caller (useShareConfig) treats a normal return as success and
  // toasts "applied".
  const capabilities = profile.resolveCapabilities?.() || profile.capabilities || {};
  if (capabilities.burstCommands === false) {
    throw new Error(t('tuning.cascadeRefusedGated'));
  }

  let status = getStatus();
  if (!status) return;
  const commands = profile.commands;

  // ── Step ──────────────────────────────────────────────────────────
  if (cfg.step) {
    const table = getStepTable(status.mode);
    const cur = table.findIndex(s => s.label === status.stepIdx);
    const target = table.findIndex(s => s.label === cfg.step);
    if (cur >= 0 && target >= 0 && cur !== target) {
      onStatus?.(t('shareConfig.settingStep', { step: cfg.step }));
      const { dir, count } = circularRoute(table.length, cur, target);
      await cycle(
        dir === 'next' ? commands.nextStep : commands.previousStep,
        count, abortRef, s => s.stepIdx === cfg.step,
      );
      status = getStatus() || status;
    }
  }

  // ── Bandwidth (FM exposes only Auto — nothing to navigate) ─────────
  if (cfg.bw && status.mode !== 'FM') {
    const table = getBandwidthTable(status.mode);
    const cur = table.findIndex(bw => bw.desc === status.bandwidthIdx);
    const target = table.findIndex(bw => bw.desc === cfg.bw);
    if (cur >= 0 && target >= 0 && cur !== target) {
      onStatus?.(t('shareConfig.settingBandwidth', { bw: cfg.bw }));
      const { dir, count } = circularRoute(table.length, cur, target);
      await cycle(
        dir === 'next' ? commands.nextBandwidth : commands.previousBandwidth,
        count, abortRef, s => s.bandwidthIdx === cfg.bw,
      );
      status = getStatus() || status;
    }
  }

  // ── AGC / Att (bare index, no table — adaptive numeric stepping) ───
  if (Number.isFinite(cfg.agc) && Number.isFinite(status.agcIdx) && cfg.agc !== status.agcIdx) {
    onStatus?.(t('shareConfig.settingAgc', { agc: cfg.agc }));
    await stepNumericField({
      upChar: commands.agcUp, downChar: commands.agcDown,
      current: status.agcIdx, target: cfg.agc,
      readField: s => s.agcIdx, abortRef,
    });
    status = getStatus() || status;
  }

  // ── Volume (no absolute set — adaptive ramp with V/v) ──────────────
  // Skipped while the radio is shared: the volume is locked at the shared
  // level (ConnectionService would refuse every press anyway).
  if (Number.isFinite(cfg.vol) && Number.isFinite(status.volume) && cfg.vol !== status.volume && !serialService.volumeLock?.locked) {
    onStatus?.(t('shareConfig.settingVolume', { vol: cfg.vol }));
    await stepNumericField({
      upChar: commands.volumeUp, downChar: commands.volumeDown,
      current: status.volume, target: cfg.vol,
      readField: s => s.volume, abortRef,
    });
  }
}
