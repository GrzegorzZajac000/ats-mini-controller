// Clean-room implementation of D-STAR signalling decoding, written
// from a specification built on JARL D-STAR System
// and textbooks. No GPL/LGPL decoder source was consulted.
// The layer-2 engine turns the live header, slow-data and
// end bursts the PHY leaves unblanked into calls and control rows. List
// rows { key, atMs, kind, from, to, via, direct, slowFrames, slowLast,
// ended, durationMs, text, labels } with kind under SdrDecoderDstar.kinds (labels:
// [key, params] pairs under SdrDecoderDstar.rows, text the English twin) and the
// table view counting one row per (kind, from, to). Callsigns ride live
// rows only, never stats(), logs or errors. Voice bits never reach this
// layer (they are blanked in the PHY); slow-data bytes are
// reported but never interpreted.

export const MAX_ROWS = 200;

const col = (key, kind, extra) => Object.freeze({ key, labelKey: `SdrDecoderDstar.columns.${key}`, kind, ...extra });
/** Table columns: one row per (kind, from, to), DMR-shaped (the list + table views read { key, labelKey, kind } columns). */
export const TABLE_COLUMNS = Object.freeze([
  col('kind', 'text', { valuesKey: 'SdrDecoderDstar.kinds' }),
  col('from', 'text'),
  col('to', 'text'),
  col('lastAtMs', 'time'),
  col('count', 'int'),
]);

const hex = bytes => bytes.map(b => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');

const viaOf = ({ dstRpt, depRpt, direct }) => (direct ? 'direct' : `${dstRpt || '?'} / ${depRpt || '?'}`);

function callText(h) {
  return `Call ${h.own1 || '?'} → ${h.companion || '?'} via ${viaOf(h)}`;
}

/**
 * The row's text as translation keys (SdrDecoderDstar.rows.*),
 * read by viewFormat.messageParts; `text` stays the English fallback.
 * Callsigns and bytes go in as strings.
 */
const K = 'SdrDecoderDstar.rows.';
const callLabel = h => [`${K}call`, { from: h.own1 || '?', to: h.companion || '?', via: viaOf(h) }];

/**
 * Consumes the PHY's bursts and emits row events. Slow-data bytes update
 * the open call row: they are carried, never interpreted.
 */
export function createDstarLayer2({ emit = null } = {}) {
  const layerStats = { calls: 0, dataHeaders: 0, slowData: 0, ends: 0, timeouts: 0, replaced: 0 };
  let open = null; // { from, to, atMs }

  const send = ev => emit?.(ev);

  return {
    onBurst(burst) {
      if (burst.frame === 'header') {
        const h = burst.header;
        layerStats.calls++;
        open = { from: h.own1, to: h.companion, atMs: burst.atMs };
        send({
          action: 'call', atMs: burst.atMs, header: h,
          slowFrames: 0, slowLast: null, ended: false, durationMs: null,
          text: callText(h), labels: [callLabel(h)], errors: burst.errors,
        });
      } else if (burst.frame === 'dataHeader') {
        // A DD data-packet header: counted as far as the spec goes.
        layerStats.dataHeaders++;
        send({ action: 'data', atMs: burst.atMs, header: burst.header, text: 'Data packet header (not parsed)', labels: [[`${K}dataHeader`]], errors: burst.errors });
      } else if (burst.frame === 'voice') {
        layerStats.slowData++;
        if (open !== null) {
          send({
            action: 'slowdata', atMs: burst.atMs, slowFrame: burst.slowFrame,
            slowLast: hex(burst.data), text: null,
          });
        }
      } else if (burst.frame === 'end') {
        layerStats.ends++;
        if (open !== null) {
          send({ action: 'end', atMs: burst.atMs, durationMs: Math.max(0, Math.round(burst.atMs - open.atMs)), text: 'End of transmission', label: [`${K}ended`] });
          open = null;
        }
      } else if (burst.frame === 'timeout') {
        layerStats.timeouts++;
        if (open !== null) {
          send({ action: 'end', atMs: burst.atMs, durationMs: null, text: 'Call timed out (no frames for 1 s)', label: [`${K}timedOut`] });
          open = null;
        }
      } else if (burst.frame === 'replaced') {
        layerStats.replaced++;
        if (open !== null) {
          send({ action: 'end', atMs: burst.atMs, durationMs: null, text: 'Replaced by a new call (no end frame)', label: [`${K}replaced`] });
          open = null;
        }
      }
      // Sync frames carry no user bytes: counted in the PHY, no row event.
    },
    stats() {
      return { ...layerStats };
    },
    reset() {
      for (const k of Object.keys(layerStats)) layerStats[k] = 0;
      open = null;
    },
  };
}

/**
 * Consumes the layer-2 engine's events and builds the list rows in arrival
 * order. No callsigns reach stats(): stats live on the engine, not here.
 */
export function createRowStore() {
  const rows = [];
  let serial = 0;
  let dropped = 0;
  let openKey = null;
  // The open call's own text and label: slow-data replaces its tail
  // instead of growing the row (the text grew for every frame).
  let openBase = null;

  function push(row) {
    serial++;
    const full = Object.freeze({ key: `p${serial}`, ...row });
    rows.push(full);
    if (rows.length > MAX_ROWS) {
      const gone = rows.shift();
      dropped++;
      if (gone.key === openKey) {
        openKey = null;
        openBase = null;
      }
    }
    return full;
  }

  function onEvent(ev) {
    if (ev.action === 'call') {
      const h = ev.header;
      const row = push({
        atMs: ev.atMs, kind: 'call', from: h.own1, to: h.companion,
        via: h.direct ? 'direct' : `${h.dstRpt}/${h.depRpt}`,
        direct: h.direct, slowFrames: 0, slowLast: null,
        ended: false, durationMs: null, text: ev.text, labels: ev.labels,
      });
      openKey = row.key;
      openBase = { text: ev.text, labels: ev.labels };
    } else if (ev.action === 'data') {
      push({
        atMs: ev.atMs, kind: 'data', from: ev.header.own1, to: ev.header.companion,
        via: `${ev.header.dstRpt}/${ev.header.depRpt}`,
        direct: ev.header.direct, slowFrames: null, slowLast: null,
        ended: true, durationMs: null, text: ev.text, labels: ev.labels,
      });
    } else if (ev.action === 'slowdata') {
      if (openKey === null) return;
      const i = rows.findIndex(r => r.key === openKey);
      if (i < 0) {
        openKey = null;
        return;
      }
      const prev = rows[i];
      rows[i] = Object.freeze({
        ...prev, slowFrames: prev.slowFrames + 1, slowLast: ev.slowLast,
        text: `${openBase.text} · slow-data #${ev.slowFrame}: ${ev.slowLast}`,
        labels: [...openBase.labels, [`${K}slowData`, { frame: String(ev.slowFrame), bytes: ev.slowLast }]],
      });
    } else if (ev.action === 'end') {
      if (openKey === null) return;
      const i = rows.findIndex(r => r.key === openKey);
      openKey = null;
      openBase = null;
      if (i < 0) return;
      const prev = rows[i];
      rows[i] = Object.freeze({
        ...prev, ended: true, durationMs: ev.durationMs, text: `${prev.text} · ${ev.text}`,
        labels: [...prev.labels, ev.label],
      });
    }
  }

  function snapshot() {
    return Object.freeze({ rows: Object.freeze([...rows]), dropped });
  }

  function reset() {
    rows.length = 0;
    serial = 0;
    dropped = 0;
    openKey = null;
    openBase = null;
  }

  return { onEvent, snapshot, reset };
}

/** Table cells for one grouped row, DMR-shaped (list + table). */
export function tableCells(row) {
  return Object.freeze({
    kind: row.kind, from: row.from, to: row.to, lastAtMs: row.atMs, count: 1,
  });
}
