// App code (not a port).
// ETSI EN 300 401 v2.1.1 (§6 MCI, §8 SI) and ETSI TS 101 756: the ensemble
// and service table the `dab` decoder shows,
// built from the FIG fields fig.js hands over, and the FIG 0/17
// (programme type) parser, written here from §8.1.5 (not ported).
//
// FIG 0/17, v2.1.1 layout, 4 bytes an entry: SId (16), S/D (1), rfa (1),
// rfu (2), rfa (2), rfu (2), rfa (3), international code (5). The bits v2
// marks rfu were the language and complementary-code flags of the earlier
// editions (each then adding one byte); a v2 transmitter sends them 0, so
// honouring them parses both editions.
//
// Conditional access (§6.3.1, §6.3.2): a service whose CAId ≠ 0, or whose
// primary component has its CA flag (or its packet component a CAOrg), is
// `encrypted`: listed, never offered for listening (no
// descrambling).

import { eccCountryIso } from '../../rds/rdsTables.js';
import { UEP_TABLE, eepBitrate, languageName, programmeTypeName } from './tables.js';

const MAX_SERVICES = 64;

const col = (key, kind, extra = {}) => Object.freeze({ key, labelKey: `SdrDecoderDab.columns.${key}`, kind, ...extra });

/** The table's columns. */
export const COLUMNS = Object.freeze([
  col('label', 'text'),
  col('serviceId', 'text'),
  col('block', 'text'),
  col('pty', 'text'),
  col('language', 'text'),
  col('bitrateKbps', 'int'),
  col('protection', 'text'),
  col('codec', 'text', { valuesKey: 'SdrDecoderDab.codec' }),
  col('status', 'text', { valuesKey: 'SdrDecoderDab.status' }),
  col('dls', 'text'),
  col('atMs', 'time'),
]);

export const LISTEN_LABEL_KEY = 'SdrDecoderDab.listen';

const hex = (v, digits) => v.toString(16).toUpperCase().padStart(digits, '0');

/** FIG 0/17 field bytes → { sid, pty } entries (§8.1.5); stops at the first entry that does not fit. */
export function parseFig0_17(bytes) {
  const out = [];
  let at = 0;
  while (at + 4 <= bytes.length) {
    const sid = (bytes[at] << 8) | bytes[at + 1];
    const flags = bytes[at + 2];
    const languageFlag = (flags >> 5) & 1;
    const complementaryFlag = (flags >> 4) & 1;
    const len = 4 + languageFlag + complementaryFlag;
    if (at + len > bytes.length) break;
    out.push({ sid, sd: flags >> 7, pty: bytes[at + 3 + languageFlag] & 0x1f });
    at += len;
  }
  return out;
}

/** The UTC time of FIG 0/10 fields, in ms since 1970. */
export const fig0_10Ms = ({ mjd, hours, minutes, seconds, ms }) => (mjd - 40_587) * 86_400_000 + hours * 3_600_000 + minutes * 60_000 + seconds * 1000 + ms;

/**
 * The ensemble model. `handler` is fig.js's handler; `stamp(atMs)` sets the
 * time the next FIGs are filed under; `view()` the snapshot's parts.
 */
export function createEnsemble() {
  let ens = null;
  const subchannels = new Map();
  const services = new Map();
  const packets = new Map();
  const languageBySubch = new Map();
  const languageByScid = new Map();
  let target = { freqHz: null, block: null };
  let atMs = 0;
  let dirty = true;
  let cached = null;

  const ensemble = () => {
    if (!ens) ens = { eid: null, label: '', shortLabel: '', ecc: null, ltoMin: null, interTable: 1, timeUtc: null };
    return ens;
  };

  function service(sid) {
    let s = services.get(sid);
    if (!s) {
      if (services.size >= MAX_SERVICES) return null;
      s = { sid, pd: 0, caId: 0, components: [], label: '', shortLabel: '', pty: null, atMs };
      services.set(sid, s);
    }
    s.atMs = atMs;
    return s;
  }

  const touch = () => { dirty = true; };

  const handler = {
    ensemble({ eid }) {
      const e = ensemble();
      if (e.eid !== eid) { e.eid = eid; touch(); }
    },
    subchannel(sc) {
      const was = subchannels.get(sc.id);
      if (!was || was.start !== sc.start || was.long !== sc.long || was.uepIndex !== sc.uepIndex || was.option !== sc.option || was.level !== sc.level || was.size !== sc.size) {
        subchannels.set(sc.id, { ...sc });
        touch();
      }
    },
    component(c) {
      const s = service(c.sid);
      if (!s) return;
      if (s.pd !== c.pd || s.caId !== c.caId) {
        s.pd = c.pd;
        s.caId = c.caId;
        touch();
      }
      const key = c.tmid === 3 ? `p${c.scid}` : `s${c.subch}`;
      const i = s.components.findIndex(x => x.key === key);
      const next = { key, tmid: c.tmid, type: c.type ?? null, subch: c.subch ?? null, scid: c.scid ?? null, primary: c.primary, ca: c.ca };
      const was = i < 0 ? null : s.components[i];
      if (was && was.tmid === next.tmid && was.type === next.type && was.primary === next.primary && was.ca === next.ca) return;
      if (i < 0) {
        if (s.components.length >= 16) return;
        s.components.push(next);
      } else {
        s.components[i] = next;
      }
      touch();
    },
    packet(p) {
      const was = packets.get(p.scid);
      if (was && was.subch === p.subch && was.caOrg === p.caOrg && was.dscty === p.dscty) return;
      if (!was && packets.size >= MAX_SERVICES) return;
      packets.set(p.scid, { ...p });
      touch();
    },
    language(l) {
      const map = l.subch !== undefined ? languageBySubch : languageByScid;
      const key = l.subch !== undefined ? l.subch : l.scid;
      if (map.get(key) === l.language) return;
      if (!map.has(key) && map.size >= MAX_SERVICES) return;
      map.set(key, l.language);
      touch();
    },
    country({ ltoMin, ecc, interTable }) {
      const e = ensemble();
      if (e.ecc !== ecc || e.ltoMin !== ltoMin || e.interTable !== interTable) {
        e.ecc = ecc;
        e.ltoMin = ltoMin;
        e.interTable = interTable;
        touch();
      }
    },
    dateTime(t) {
      ensemble().timeUtc = fig0_10Ms(t);
      touch();
    },
    fig0_17(bytes) {
      for (const { sid, pty } of parseFig0_17(bytes)) {
        const s = service(sid);
        if (s && s.pty !== pty) { s.pty = pty; touch(); }
      }
    },
    label({ kind, id, label, shortLabel }) {
      if (kind === 'ensemble') {
        const e = ensemble();
        if (e.eid === null) e.eid = id;
        if (e.label !== label || e.shortLabel !== shortLabel) {
          e.label = label;
          e.shortLabel = shortLabel;
          touch();
        }
        return;
      }
      const s = service(id);
      if (s && (s.label !== label || s.shortLabel !== shortLabel)) {
        s.label = label;
        s.shortLabel = shortLabel;
        touch();
      }
    },
  };

  function protectionOf(sc) {
    if (!sc) return { protection: null, bitrateKbps: null };
    if (!sc.long) {
      const row = UEP_TABLE[sc.uepIndex];
      return row ? { protection: `UEP ${row[2]}`, bitrateKbps: row[1] } : { protection: null, bitrateKbps: null };
    }
    if (sc.option > 1) return { protection: null, bitrateKbps: null };
    return { protection: `EEP ${sc.level + 1}-${sc.option === 1 ? 'B' : 'A'}`, bitrateKbps: eepBitrate(sc.option, sc.level, sc.size) };
  }

  function rowOf(s) {
    const comp = s.components.find(c => c.primary) ?? s.components[0];
    if (!comp) return null;
    const pkt = comp.tmid === 3 ? packets.get(comp.scid) : null;
    const subch = comp.tmid === 3 ? pkt?.subch ?? null : comp.subch;
    const sc = subch === null ? null : subchannels.get(subch);
    const codec = comp.tmid === 0 && comp.type === 63 ? 'aac' : comp.tmid === 0 && comp.type === 0 ? 'mp2' : 'data';
    const encrypted = s.caId !== 0 || comp.ca || !!pkt?.caOrg;
    const lang = comp.tmid === 3 ? languageByScid.get(comp.scid) : languageBySubch.get(subch);
    const status = encrypted ? 'encrypted' : codec === 'aac' ? 'playable' : codec === 'mp2' ? 'notPlayable' : 'data';
    const sidText = hex(s.sid >>> 0, s.pd ? 8 : 4);
    const cells = Object.freeze({
      atMs: s.atMs,
      freqHz: target.freqHz,
      block: target.block,
      ensembleLabel: ens?.label ?? '',
      serviceId: sidText,
      label: s.label || sidText,
      shortLabel: s.shortLabel,
      pty: s.pty === null ? '' : programmeTypeName(s.pty, ens?.interTable ?? 1),
      language: lang === undefined ? '' : languageName(lang),
      subchannel: subch,
      ...protectionOf(sc),
      codec,
      status,
      encrypted,
      dls: null,
    });
    const row = { key: `s${sidText}`, serviceId: s.sid >>> 0, cells };
    if (!encrypted && codec === 'aac') row.action = Object.freeze({ key: 'service', value: s.sid >>> 0, labelKey: LISTEN_LABEL_KEY });
    return Object.freeze(row);
  }

  function build() {
    const rows = [];
    for (const s of services.values()) {
      const r = rowOf(s);
      if (r) rows.push(r);
    }
    rows.sort((a, b) => String(a.cells.label).localeCompare(String(b.cells.label), 'en') || a.serviceId - b.serviceId);
    const e = ens;
    const ensembleView = e
      ? Object.freeze({
        ensembleId: e.eid === null ? null : hex(e.eid, 4),
        ensembleLabel: e.label,
        shortLabel: e.shortLabel,
        ecc: e.ecc,
        country: e.ecc === null || e.eid === null ? null : eccCountryIso(e.ecc, e.eid >> 12),
        ltoMin: e.ltoMin,
        timeUtc: e.timeUtc,
        freqHz: target.freqHz,
        block: target.block,
      })
      : null;
    return { rows: Object.freeze(rows), ensemble: ensembleView };
  }

  return {
    handler,
    /** The time FIGs from now on are filed under (the block's stream time). */
    stamp(ms) {
      atMs = ms;
    },
    setTarget(freqHz, block) {
      if (target.freqHz !== freqHz || target.block !== block) {
        target = { freqHz, block };
        dirty = true;
      }
    },
    get dirty() {
      return dirty;
    },
    /** The table rows and the ensemble line, rebuilt only when something changed. */
    build() {
      if (dirty || !cached) {
        cached = build();
        dirty = false;
      }
      return cached;
    },
    encryptedCount() {
      let n = 0;
      for (const r of this.build().rows) if (r.cells.encrypted) n += 1;
      return n;
    },
    /** The subchannel record of a service's primary component (the MSC needs start and size), or null. */
    subchannelOf(sid) {
      const s = services.get(sid);
      const comp = s && (s.components.find(c => c.primary) ?? s.components[0]);
      if (!comp) return null;
      const subch = comp.tmid === 3 ? packets.get(comp.scid)?.subch : comp.subch;
      return subch === undefined || subch === null ? null : subchannels.get(subch) ?? null;
    },
    clear() {
      ens = null;
      subchannels.clear();
      services.clear();
      packets.clear();
      languageBySubch.clear();
      languageByScid.clear();
      dirty = true;
      cached = null;
    },
  };
}
