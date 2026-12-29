// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// One table row per (MCC, MNC, LA, carrier): the SYNC
// names the network (MCC/MNC) and the scrambling colour, the SYSINFO the
// location area, the carrier elements and encClass. No identity beyond the
// cell's own broadcast is stored; SSIs never land here.
import { carrierHz } from './sysinfo.js';

export const MAX_ROWS = 32;

/** Row key: its four elements. */
export function cellKey({ mcc, mnc, la, carrier }) {
  return `${mcc}/${mnc}/${la}/${carrier.main}.${carrier.band}.${carrier.offset}.${carrier.duplex}.${carrier.reverse}`;
}

export function createCellStore() {
  const rows = new Map();
  let dropped = 0;
  function onCell({ mcc, mnc, la, carrier, encClass }, atMs) {
    const key = cellKey({ mcc, mnc, la, carrier });
    const prev = rows.get(key);
    if (prev) {
      prev.lastAtMs = atMs;
      prev.count++;
      if (encClass !== 'unknown') prev.encClass = encClass;
      return prev;
    }
    const hz = carrierHz(carrier);
    const row = {
      key,
      atMs,
      mcc,
      mnc,
      la,
      carrier: { ...carrier },
      downlinkHz: hz?.downlinkHz ?? null,
      uplinkHz: hz?.uplinkHz ?? null,
      encClass,
      lastAtMs: atMs,
      count: 1,
    };
    rows.set(key, row);
    if (rows.size > MAX_ROWS) {
      // The least recently heard cell goes, not the
      // first seen: a cell heard all along stays.
      const oldest = [...rows.values()].reduce((a, b) => (a.lastAtMs <= b.lastAtMs ? a : b));
      rows.delete(oldest.key);
      dropped++;
    }
    return row;
  }
  function reset() {
    rows.clear();
    dropped = 0;
  }
  function snapshot() {
    // Newest last by when each cell was last heard.
    const list = [...rows.values()]
      .sort((a, b) => a.lastAtMs - b.lastAtMs)
      .map(r => Object.freeze({
        key: r.key,
        atMs: r.atMs,
        kind: 'sysinfo',
        // The list's frequency column (MessageList reads freqHz): the
        // cell's downlink main carrier from TS 100 392-15.
        freqHz: r.downlinkHz,
        // The localised text rides `labels`; `text` is
        // the English twin. Numbers go in as strings (never grouped).
        text: `Network ${r.mcc} ${r.mnc}, area ${r.la}, carrier ${r.carrier.main}`,
        labels: Object.freeze([Object.freeze(['SdrDecoderTetra.rows.cell', Object.freeze({
          mcc: String(r.mcc), mnc: String(r.mnc), la: String(r.la), carrier: String(r.carrier.main),
        })])]),
        mcc: r.mcc,
        mnc: r.mnc,
        la: r.la,
        carrier: Object.freeze({ ...r.carrier }),
        downlinkHz: r.downlinkHz,
        uplinkHz: r.uplinkHz,
        encClass: r.encClass,
        // Cell rows carry no call or subscriber identity (rows.js adds
        // neighbour/call shapes; the E1 stop points stay flagged).
        encrypted: false,
      }));
    return {
      list: Object.freeze({ rows: list, dropped }),
      table: Object.freeze({
        columns: Object.freeze(['mcc', 'mnc', 'la', 'downlink', 'uplink', 'encClass', 'lastAtMs', 'count']),
        rows: Object.freeze(list.map(r => Object.freeze({
          key: r.key,
          mcc: r.mcc,
          mnc: r.mnc,
          la: r.la,
          // Hz from the carrier elements (TS 100 392-15 tables 1–2); null
          // when the band is reserved, uplink also when the duplex value is.
          downlink: r.downlinkHz,
          uplink: r.uplinkHz,
          encClass: r.encClass,
          lastAtMs: rows.get(r.key).lastAtMs,
          count: rows.get(r.key).count,
        }))),
      }),
    };
  }
  return { onCell, reset, snapshot, get size() { return rows.size; } };
}
