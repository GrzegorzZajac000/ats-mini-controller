// Clean-room implementation of dPMR signalling decoding, written
// from a specification built on ETSI TS 102 658 V2.6.1
// and textbooks. No GPL/LGPL decoder source was consulted.
// The layer-2 engine turns the live headers, CCH slow-data framing
// and end frames the PHY leaves unblanked into calls and control rows.
// List rows { key, atMs, kind, src, dst, group, text, labels? }
// with kind under SdrDecoderDpmr.kinds (labels: [key, params] pairs under
// SdrDecoderDpmr.rows where a translation exists, text the English twin);
// the table view counts one row per (kind, src, dst). IDs ride live rows
// only, never stats(), logs or errors. A manufacturer stop (V = 3) and
// every UDT/appended-data content octet stop the parser:
// flagged, never read past. Appended-data content is blanked whole,
// so its C bit (the only encryption indicator) is never read and no row
// is marked encrypted (a deviation from the specification).
import { COMM_FORMATS, COMM_MODES, MESSAGE_TYPES } from './codes.js';
import { parseMiDetail } from './headers.js';

export const MAX_ROWS = 200;

const STOPPED_TEXT = 'Manufacturer content: not read past the header';
/** A call with no frames for this long ends (the DMR rule). */
export const CALL_SILENCE_MS = 1000;

const idText = id => (id === null || id === undefined ? 'unknown ID' : String(id));

function callStartText({ called, calling, group }) {
  if (group) return `Group call ${idText(called)} from ${idText(calling)}`;
  return `Call to ${idText(called)} from ${idText(calling)}`;
}

const K = 'SdrDecoderDpmr.rows.';
/** IDs go in as strings: never grouped like a count. */
const idParam = id => (id === null || id === undefined ? '?' : String(id));
const fromTo = (src, dst) => [`${K}fromTo`, { src: idParam(src), dst: idParam(dst) }];
const mtLabel = mt => (MESSAGE_TYPES[mt] ? [`${K}mt.${mt}`] : [`${K}mtUnknown`, { mt: String(mt) }]);
const modeLabel = mode => (COMM_MODES[mode] ? [`${K}mode.${mode}`] : [`${K}modeUnknown`, { mode: String(mode) }]);
const callLabel = ({ called, calling, group }) => [`${K}${group ? 'callGroup' : 'callIndividual'}`, { dst: idParam(called), src: idParam(calling) }];

/**
 * Consumes the layer-2 engine's events and builds the list rows in arrival
 * order. No IDs reach stats(): stats live on the engine, not here.
 */
export function createRowStore() {
  const rows = [];
  let serial = 0;
  let dropped = 0;
  const byCall = new Map();

  function push(row) {
    serial++;
    const full = Object.freeze({ key: `p${serial}`, ...row });
    rows.push(full);
    if (rows.length > MAX_ROWS) {
      const gone = rows.shift();
      dropped++;
      for (const [k, v] of byCall) if (v === gone.key) byCall.delete(k);
    }
    return full;
  }

  function onCall(ev) {
    const id = `${ev.called}:${ev.calling}:${Math.round(ev.atMs)}`;
    if (ev.action === 'end') {
      // The END carries no IDs: the layer names the most
      // recent open call, so match its row by the ID prefix, not the time.
      const prefix = `${ev.called}:${ev.calling}:`;
      const hit = [...byCall.keys()].find(k => k.startsWith(prefix));
      const rowKey = hit === undefined ? undefined : byCall.get(hit);
      if (hit !== undefined) byCall.delete(hit);
      if (rowKey) {
        const i = rows.findIndex(r => r.key === rowKey);
        if (i >= 0) {
          const prev = rows[i];
          if (ev.timedOut) {
            rows[i] = Object.freeze({
              ...prev, text: `${prev.text} — timed out (no frames for 1 s)`, labels: [...prev.labels, [`${K}timedOut`]],
            });
          } else {
            const ms = ev.atMs - prev.atMs;
            rows[i] = Object.freeze({
              ...prev, text: `${prev.text} — ended (${(ms / 1000).toFixed(1)} s)`,
              // A number: the message formats it in the page's locale.
              labels: [...prev.labels, [`${K}ended`, { seconds: Math.round(ms / 100) / 10 }]],
            });
          }
        }
      }
      return;
    }
    const row = {
      atMs: Math.round(ev.atMs), kind: 'call', src: ev.calling, dst: ev.called,
      group: ev.group, text: callStartText(ev), labels: [callLabel(ev)],
    };
    if (!byCall.has(id)) {
      const full = push(row);
      byCall.set(id, full.key);
    } else {
      const rowKey = byCall.get(id);
      const i = rows.findIndex(r => r.key === rowKey);
      if (i >= 0) rows[i] = Object.freeze({ ...rows[i], ...row, key: rowKey });
    }
  }

  return {
    onEvent(ev) {
      if (!ev) return;
      if (ev.type === 'call') {
        onCall(ev);
        return;
      }
      if (ev.type === 'control' || ev.type === 'status' || ev.type === 'data' || ev.type === 'end' || ev.type === 'beacon') {
        push({
          atMs: Math.round(ev.atMs), kind: ev.type,
          src: ev.src ?? null, dst: ev.dst ?? null, group: ev.group ?? null,
          text: ev.text,
          ...(ev.labels ? { labels: ev.labels } : null),
        });
        return;
      }
      if (ev.type === 'stopped') {
        push({
          atMs: Math.round(ev.atMs), kind: 'control',
          src: ev.src ?? null, dst: ev.dst ?? null, group: null,
          text: STOPPED_TEXT, labels: [[`${K}stoppedContent`]],
        });
      }
    },
    snapshot() {
      return { rows: Object.freeze([...rows]), dropped };
    },
    reset() {
      rows.length = 0;
      serial = 0;
      dropped = 0;
      byCall.clear();
    },
  };
}

/** Mode 1 all-call / Mode 2-3 broadcast formats read as group calls (F field). */
export function isGroupFormat(format) {
  return format === 0;
}

/**
 * The layer-2 engine: headers become call/control/status/data rows, END
 * frames close calls, CCH slow-data framing is counted by kind, and every
 * stop point is flagged, never read past.
 * @param {{ emit?: (ev: object) => void, armAppended?: (count: number) => void }} [options]
 */
export function createDpmrLayer2({ emit = null, armAppended = null } = {}) {
  const open = new Map(); // `${called}:${calling}` → { atMs, lastMs }
  const stats = {
    calls: 0, controls: 0, statuses: 0, dataHeaders: 0, ends: 0,
    slowVoice: 0, slowData: 0, powersave: 0, ackOk: 0, nack: 0,
    appended: 0, stopped: 0, timeouts: 0,
  };
  /** The most recent open call heard a frame at `atMs`. */
  const heard = atMs => {
    const keys = [...open.keys()];
    if (keys.length > 0) open.get(keys[keys.length - 1]).lastMs = atMs;
  };
  const say = ev => emit?.(ev);

  function onMessage(b) {
    if (b.stopped) {
      stats.stopped++;
      say({ type: 'stopped', atMs: b.atMs, src: b.calling, dst: b.called });
      return;
    }
    const group = isGroupFormat(b.format);
    switch (b.mt) {
      case 0: { // Communications_Start
        stats.calls++;
        open.set(`${b.called}:${b.calling}`, { atMs: b.atMs, lastMs: b.atMs });
        say({ type: 'call', action: 'start', atMs: b.atMs, called: b.called, calling: b.calling, group });
        break;
      }
      case 1: // Connection_Request (variants in MI; counted, procedure out of scope)
      case 2: // Disconnect_Request
      case 4: // Maintenance / System_Request
      case 5: // ACK to System_Request
      case 6: // System Delivery
      case 9: // BS_Command
      case 10: // BS_Access
      case 11: // Broadcast
      case 12: { // Random access
        stats.controls++;
        say({
          type: 'control', atMs: b.atMs, src: b.calling, dst: b.called, group,
          text: `${MESSAGE_TYPES[b.mt] ?? `MT_${b.mt}`} ${idText(b.calling)} → ${idText(b.called)} (${COMM_MODES[b.mode] ?? `M_${b.mode}`})`,
          labels: [mtLabel(b.mt), fromTo(b.calling, b.called), modeLabel(b.mode)],
        });
        break;
      }
      case 3: { // ACK / NACK with MI_TYPE + reason
        const { type, det } = parseMiDetail(b.miDetail);
        if (type === 1) stats.ackOk++;
        else if (type === 2 || type === 3) stats.nack++;
        if (type === 7) stats.powersave++;
        stats.controls++;
        say({
          type: 'control', atMs: b.atMs, src: b.calling, dst: b.called, group,
          text: `ACK/NACK type ${type}, reason ${det} (${MESSAGE_TYPES[3]})`,
          labels: [[`${K}ackNack`, { type: String(type), reason: String(det) }]],
        });
        break;
      }
      case 7: // Status-Polling Response (END pair carries the code)
      case 8: { // Status-Polling Request
        stats.statuses++;
        say({
          type: 'status', atMs: b.atMs, src: b.calling, dst: b.called, group,
          text: `${MESSAGE_TYPES[b.mt]} ${idText(b.calling)} → ${idText(b.called)}`,
          labels: [mtLabel(b.mt), fromTo(b.calling, b.called)],
        });
        break;
      }
      case 14: { // UDT Header (+ 1–4 appended-data frames)
        stats.dataHeaders++;
        armAppended?.(4);
        say({
          type: 'data', atMs: b.atMs, src: b.calling, dst: b.called, group,
          text: `Data header ${idText(b.calling)} → ${idText(b.called)} (appended data follows)`,
          labels: [[`${K}dataHeader`], fromTo(b.calling, b.called)],
        });
        break;
      }
      case 15: { // UDT Appended_Data marker: content blanked
        stats.appended++;
        say({
          type: 'data', atMs: b.atMs, src: b.calling, dst: b.called, group,
          text: 'Appended data (content not read)',
          labels: [[`${K}appendedData`]],
        });
        break;
      }
      default: {
        stats.controls++;
        say({
          type: 'control', atMs: b.atMs, src: b.calling, dst: b.called, group,
          text: `MT_${b.mt} ${idText(b.calling)} → ${idText(b.called)}`,
          labels: [mtLabel(b.mt), fromTo(b.calling, b.called)],
        });
      }
    }
  }

  return {
    onBurst(b) {
      if (!b) return;
      if (b.frame === 'message' || b.frame === 'beacon') {
        if (b.frame === 'beacon') {
          stats.controls++;
          say({ type: 'beacon', atMs: b.atMs, src: b.calling, dst: b.called, group: isGroupFormat(b.format), text: `Beacon ${MESSAGE_TYPES[b.mt] ?? `MT_${b.mt}`}`, labels: [[`${K}beacon`], mtLabel(b.mt)] });
          return;
        }
        onMessage(b);
        return;
      }
      if (b.frame === 'packetHeader') {
        if (b.stopped) {
          stats.stopped++;
          say({ type: 'stopped', atMs: b.atMs, src: b.own, dst: b.called });
          return;
        }
        stats.dataHeaders++;
        say({
          type: 'data', atMs: b.atMs, src: b.own, dst: b.called, group: null,
          text: `Packet-data header ${idText(b.own)} → ${idText(b.called)} (Type 3 reassembly listed)`,
          labels: [[`${K}packetHeader`], fromTo(b.own, b.called)],
        });
        return;
      }
      if (b.frame === 'payload') {
        heard(b.atMs);
        if (b.sld?.kind === 'data') stats.slowData++;
        else stats.slowVoice++;
        return;
      }
      if (b.frame === 'end') {
        stats.ends++;
        // Close every open call: the END carries no IDs, so the most
        // recent open call ends (one call per frequency, Modes 1–2).
        const keys = [...open.keys()];
        if (keys.length > 0) {
          const last = keys[keys.length - 1];
          open.delete(last);
          const [called, calling] = last.split(':').map(Number);
          say({ type: 'call', action: 'end', atMs: b.atMs, called, calling, group: false });
        }
        say({
          type: 'end', atMs: b.atMs, src: null, dst: null, group: null,
          text: b.et === 1 ? `End (status ${b.stat})` : 'End of transmission',
          labels: [b.et === 1 ? [`${K}endStatus`, { status: String(b.stat) }] : [`${K}endPlain`]],
        });
        return;
      }
      if (b.frame === 'appended') {
        stats.appended++;
        return;
      }
      // syscast: counted by the PHY, no row.
    },
    /** Ends calls silent for CALL_SILENCE_MS (they stayed open for good). */
    tick(nowMs) {
      if (!Number.isFinite(nowMs)) return;
      for (const [key, c] of open) {
        if (nowMs - c.lastMs < CALL_SILENCE_MS) continue;
        open.delete(key);
        stats.timeouts++;
        const [called, calling] = key.split(':').map(Number);
        say({ type: 'call', action: 'end', timedOut: true, atMs: c.lastMs, called, calling, group: false });
      }
    },
    stats() {
      return { ...stats };
    },
    reset() {
      open.clear();
      for (const k of Object.keys(stats)) stats[k] = 0;
    },
  };
}

const col = (key, kind, extra) => Object.freeze({ key, labelKey: `SdrDecoderDpmr.columns.${key}`, kind, ...extra });
/**
 * Table columns: one row per (kind, src, dst). Booleans
 * ride as the valuesKey strings 'yes'/'no' so cellText translates them
 * (same rule as the DMR table).
 */
export const TABLE_COLUMNS = Object.freeze([
  col('kind', 'text', { valuesKey: 'SdrDecoderDpmr.kinds' }),
  col('src', 'int'),
  col('dst', 'int'),
  col('group', 'text', { valuesKey: 'SdrDecoderDpmr.yesNo' }),
  col('lastAtMs', 'time'),
  col('count', 'int'),
]);

const yesNo = v => (v === null || v === undefined ? null : (v ? 'yes' : 'no'));

/** A list row's table cells. */
export function tableCells(row) {
  return Object.freeze({
    kind: row.kind,
    src: row.src,
    dst: row.dst,
    group: yesNo(row.group),
    lastAtMs: row.atMs,
    count: 1,
  });
}
