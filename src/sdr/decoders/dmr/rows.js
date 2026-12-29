// Clean-room implementation of DMR Tier II/III signalling decoding, written
// from a specification built on ETSI TS 102 361-1/-2/-4
// and textbooks. No GPL/LGPL decoder source was consulted.
// The decoder's rows: list rows { key, atMs, slot, cc, kind,
// group, src, dst, encrypted, direct, durationMs?, text, labels? } and one table row
// per slot with the current or last call. Booleans ride as the valuesKey
// strings 'yes'/'no' so cellText translates them. Talk-group and
// radio IDs appear live only, never in stats(), logs or errors.
export const MAX_ROWS = 200;

const col = (key, kind, extra) => Object.freeze({ key, labelKey: `SdrDecoderDmr.columns.${key}`, kind, ...extra });
/** Table columns: one row per slot with the current or last call. */
export const COLUMNS = Object.freeze([
  col('slot', 'int'),
  col('cc', 'int'),
  col('kind', 'text', { valuesKey: 'SdrDecoderDmr.kinds' }),
  col('src', 'int'),
  col('dst', 'int'),
  col('group', 'text', { valuesKey: 'SdrDecoderDmr.yesNo' }),
  col('encrypted', 'text', { valuesKey: 'SdrDecoderDmr.yesNo' }),
  col('lastAtMs', 'time'),
  col('count', 'int'),
]);

const ANNOUNCE = ['Control channel parameters', 'Call timer', 'Vote now', 'Local time',
  'Mass registration', 'Channel frequency', 'Adjacent site', 'General site parameters'];

const yesNo = v => (v === null || v === undefined ? null : (v ? 'yes' : 'no'));

function callText(call) {
  const parts = [];
  if (call.emergency) parts.push('Emergency');
  if (call.group === true) parts.push(call.dst === null ? 'Group call, IDs not heard yet' : `Group call ${call.dst} from ${call.src}`);
  else if (call.group === false) parts.push(call.dst === null ? 'Call, IDs not heard yet' : `Call to ${call.dst} from ${call.src}`);
  else parts.push('Call, IDs not heard yet');
  if (call.encrypted) parts.push('Private: voice and data are not read');
  if (call.mode === 'tier1') parts.push('Tier I direct mode');
  return parts.join('. ');
}

/**
 * The same texts as translation keys (SdrDecoderDmr.rows.*), read by
 * viewFormat.messageParts; `text` stays the English twin. Only texts with
 * a key get labels; CSBK, data-header and confirmed-data rows have theirs
 * too. IDs go in as strings, never grouped.
 */
const K = 'SdrDecoderDmr.rows.';
const idParam = id => (id === null || id === undefined ? '?' : String(id));
function callLabels(call) {
  const out = [];
  if (call.emergency) out.push([`${K}emergency`]);
  if (call.group === true && call.dst !== null) out.push([`${K}callGroup`, { dst: idParam(call.dst), src: idParam(call.src) }]);
  else if (call.group === false && call.dst !== null) out.push([`${K}callIndividual`, { dst: idParam(call.dst), src: idParam(call.src) }]);
  else out.push([`${K}callUnknown`]);
  if (call.encrypted) out.push([`${K}privateCall`]);
  if (call.mode === 'tier1') out.push([`${K}tier1Mode`]);
  return out;
}

const csbkKey = op => `SdrDecoderDmr.csbk.${op}`;
const CSBK_OPS = new Set(['bsDwnAct', 'uuVReq', 'uuAnsRsp', 'nack', 'preCsbk', 'cAloha', 'cBcast', 'cMove', 'pvGrant', 'tvGrant', 'btvGrant', 'pdGrant', 'tdGrant', 'pvGrantDx', 'pdGrantDx', 'pClear', 'pProtect']);
/** The "{dst} from {src}" tail of csbkText / headerText as a label (none without a destination). */
function tailLabels(dst, src) {
  if (dst === null || dst === undefined) return [];
  if (src === null || src === undefined) return [[`${K}tailDst`, { dst: idParam(dst) }]];
  return [[`${K}tailDstSrc`, { dst: idParam(dst), src: idParam(src) }]];
}
/** csbkText as translation keys; same cases, same order. */
function csbkLabels(c) {
  const dst = c.dst ?? c.msAddress ?? null;
  const tail = tailLabels(dst, c.src);
  const op = [csbkKey(c.op)];
  switch (c.op) {
    case 'bsDwnAct': return [op, ...(c.src !== undefined && c.src !== null ? [[`${K}fromId`, { src: idParam(c.src) }]] : [])];
    case 'uuAnsRsp': return [op, ...(c.answer === 0x20 ? [[`${K}answerProceed`]] : c.answer === 0x21 ? [[`${K}answerRefused`]] : []), ...tail];
    case 'cBcast': return [op, ANNOUNCE[c.announcement] ? [`SdrDecoderDmr.announce.${c.announcement}`] : [`${K}announceOther`, { type: String(c.announcement) }]];
    case 'cMove': return [op, [`${K}channelNo`, { pcn: String(c.pcn) }]];
    case 'nack': case 'cAloha': case 'pProtect': return [op];
    default: return CSBK_OPS.has(c.op) ? [op, ...tail] : [[`${K}controlMessage`]];
  }
}

const HEADER_KEYS = { 0: 'udt', 1: 'response', 2: 'unconfirmed', 3: 'confirmed', 13: 'shortData', 14: 'status' };
function headerLabels(h) {
  if (h.dpf === 15) return [[`${K}header.proprietary`]];
  const name = HEADER_KEYS[h.dpf] ? [`${K}header.${HEADER_KEYS[h.dpf]}`] : [`${K}header.other`, { dpf: String(h.dpf) }];
  return [name, ...tailLabels(h.dst, h.src)];
}

/** A decoded rate-3/4 / rate-1 message or block: metadata only, never content. */
function dataText(d) {
  const coding = d.coding === 'rate1' ? 'Rate-1' : 'Rate-3/4';
  const what = d.confirmed ? `Confirmed ${coding.toLowerCase()} data` : `${coding} data`;
  const blocks = `${d.blocks} ${d.blocks === 1 ? 'block' : 'blocks'}`;
  const octets = `${d.octets} ${d.octets === 1 ? 'octet' : 'octets'}`;
  const serial = d.serial !== null && d.serial !== undefined ? `, serial ${d.serial}` : '';
  return `${what}: ${blocks}, ${octets}${serial}`;
}

function dataLabels(d) {
  const hasSerial = d.serial !== null && d.serial !== undefined;
  if (!d.confirmed) {
    return [[`${K}dataSummary`, { coding: d.coding === 'rate1' ? 'Rate-1' : 'Rate-3/4', blocks: String(d.blocks), octets: String(d.octets) }]];
  }
  return [[hasSerial ? `${K}confirmedDataSerial` : `${K}confirmedData`, {
    coding: d.coding === 'rate1' ? 'Rate-1' : 'Rate-3/4', blocks: d.blocks, octets: d.octets, ...(hasSerial ? { serial: String(d.serial) } : null),
  }]];
}

function csbkText(c) {
  const dst = c.dst ?? c.msAddress ?? null;
  const tail = dst === null || dst === undefined ? '' : (c.src === null || c.src === undefined ? ` ${dst}` : ` ${dst} from ${c.src}`);
  switch (c.op) {
    case 'bsDwnAct': return `Repeater activation${c.src !== undefined && c.src !== null ? ` from ${c.src}` : ''}`;
    case 'uuVReq': return `Call request${tail}`;
    case 'uuAnsRsp': return `Call answer${c.answer === 0x20 ? ': proceed' : c.answer === 0x21 ? ': refused' : ''}${tail}`;
    case 'nack': return 'Call refused';
    case 'preCsbk': return `Preamble${tail}`;
    case 'cAloha': return 'Control channel announcement';
    case 'cBcast': return `System broadcast: ${ANNOUNCE[c.announcement] ?? `type ${c.announcement}`}`;
    case 'cMove': return `Move to channel ${c.pcn}`;
    case 'pvGrant': return `Channel grant: private voice${tail}`;
    case 'tvGrant': return `Channel grant: talkgroup voice${tail}`;
    case 'btvGrant': return `Channel grant: broadcast voice${tail}`;
    case 'pdGrant': return `Channel grant: private data${tail}`;
    case 'tdGrant': return `Channel grant: talkgroup data${tail}`;
    case 'pvGrantDx': return `Channel grant: private voice (duplex)${tail}`;
    case 'pdGrantDx': return `Channel grant: private data (duplex)${tail}`;
    case 'pClear': return `Channel cleared${tail}`;
    case 'pProtect': return 'Channel protected';
    default: return 'Control message';
  }
}

function headerText(h) {
  if (h.dpf === 15) return 'Proprietary data header';
  const names = { 0: 'UDT', 1: 'Response', 2: 'Unconfirmed', 3: 'Confirmed', 13: 'Short data', 14: 'Status' };
  const tail = h.dst === null || h.dst === undefined ? '' : (h.src === null || h.src === undefined ? ` ${h.dst}` : ` ${h.dst} from ${h.src}`);
  return `${names[h.dpf] ?? `DPF ${h.dpf}`} data header${tail}`;
}

/**
 * Consumes createLayer2's events and builds the snapshot: the list rows in
 * arrival order and one table row per slot. No IDs reach stats().
 */
export function createRowStore() {
  const rows = [];
  const table = new Map();
  let serial = 0;
  let dropped = 0;
  const byCall = new Map();

  function push(row) {
    serial++;
    const full = Object.freeze({ key: `d${serial}`, ...row });
    rows.push(full);
    if (rows.length > MAX_ROWS) {
      const gone = rows.shift();
      dropped++;
      for (const [k, v] of byCall) if (v === gone.key) byCall.delete(k);
    }
    return full;
  }

  function touchTable(slot, cells) {
    const prev = table.get(slot);
    const count = (prev?.cells.count ?? 0) + 1;
    table.set(slot, Object.freeze({
      key: `t${slot}`,
      cells: Object.freeze({ ...cells, count }),
    }));
  }

  function onCall(ev) {
    // One open call per slot: the key is the slot and the call's start, so
    // learning the CC or IDs (late entry) updates the row instead of
    // splitting it.
    const key = `${ev.slot}:${Math.round(ev.atMs)}`;
    if (ev.action === 'end') {
      const rowKey = byCall.get(key);
      byCall.delete(key);
      if (rowKey) {
        const i = rows.findIndex(r => r.key === rowKey);
        if (i >= 0) {
          rows[i] = Object.freeze({ ...rows[i], durationMs: Math.max(0, Math.round((ev.endAtMs ?? ev.atMs) - ev.atMs)) });
        }
      }
      return;
    }
    const row = {
      atMs: Math.round(ev.atMs), slot: ev.slot, cc: ev.cc, kind: 'call',
      group: yesNo(ev.group), src: ev.src, dst: ev.dst,
      // The list's MessageList reads `encrypted` as a boolean; the table's
      // cells carry the translated 'yes'/'no' and are built
      // separately in touchTable below.
      encrypted: ev.encrypted === true, direct: ev.direct ? 'yes' : 'no',
      durationMs: Math.max(0, Math.round((ev.endAtMs ?? ev.atMs) - ev.atMs)),
      text: callText(ev), labels: callLabels(ev),
    };
    if (ev.action === 'start' || !byCall.has(key)) {
      const full = push(row);
      byCall.set(key, full.key);
    } else {
      const rowKey = byCall.get(key);
      const i = rows.findIndex(r => r.key === rowKey);
      if (i >= 0) rows[i] = Object.freeze({ ...rows[i], ...row, key: rowKey });
    }
    touchTable(ev.slot, {
      slot: ev.slot, cc: ev.cc, kind: 'call', src: ev.src, dst: ev.dst,
      group: yesNo(ev.group), encrypted: ev.encrypted ? 'yes' : 'no', lastAtMs: Math.round(ev.endAtMs ?? ev.atMs),
      ...(ev.mode === 'tier1' ? { mode: 'tier1' } : null),
    });
  }

  function oneshot(ev, kind, text, extra = {}) {
    push({
      atMs: Math.round(ev.atMs), slot: ev.slot, cc: ev.cc, kind,
      group: yesNo(extra.group ?? null), src: extra.src ?? null, dst: extra.dst ?? null,
      encrypted: extra.encrypted === true,
      direct: ev.direct ? 'yes' : 'no', text,
      ...(extra.labels ? { labels: extra.labels } : null),
    });
    touchTable(ev.slot, {
      slot: ev.slot, cc: ev.cc, kind, src: extra.src ?? null, dst: extra.dst ?? null,
      group: yesNo(extra.group ?? null), encrypted: extra.encrypted ? 'yes' : 'no',
      lastAtMs: Math.round(ev.atMs),
      ...(ev.mode === 'tier1' ? { mode: 'tier1' } : null),
    });
  }

  return {
    onEvent(ev) {
      if (!ev) return;
      if (ev.type === 'call') {
        onCall(ev);
        return;
      }
      if (ev.type === 'csbk') {
        const c = ev.csbk;
        oneshot(ev, 'csbk', csbkText(c), {
          group: c.group ?? (c.gi ?? null), src: c.src ?? null, dst: c.dst ?? c.msAddress ?? null,
          encrypted: c.encrypted ? true : false,
          labels: csbkLabels(c),
        });
        return;
      }
      if (ev.type === 'dataHeader') {
        const h = ev.header;
        oneshot(ev, 'dataHeader', headerText(h), {
          group: h.gi === 1 ? true : h.gi === 0 ? false : null, src: h.src ?? null, dst: h.dst ?? null,
          encrypted: false, labels: headerLabels(h),
        });
        return;
      }
      if (ev.type === 'data') {
        const d = ev.data;
        oneshot(ev, 'data', dataText(d), {
          group: ev.group ?? null, src: ev.src ?? null, dst: ev.dst ?? null,
          encrypted: false,
          labels: dataLabels(d),
        });
        return;
      }
      if (ev.type === 'system') {
        const s = ev.system;
        const model = s.model ? s.model[0].toUpperCase() + s.model.slice(1) : 'Unknown';
        oneshot(ev, 'system', `${model} system, network ${s.net}, site ${s.site}`, {
          group: null, src: null, dst: null, encrypted: false,
          labels: [[`${K}system`, { model, net: String(s.net), site: String(s.site) }]],
        });
      }
    },
    snapshot() {
      return {
        list: { rows: rows.slice(), dropped },
        table: { columns: COLUMNS, rows: [...table.values()].reverse() },
      };
    },
    reset() {
      rows.length = 0;
      table.clear();
      byCall.clear();
      dropped = 0;
    },
  };
}
