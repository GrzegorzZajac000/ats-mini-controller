// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `tetra` decoder on an iq
// tap at 72 kS/s, in a Worker. The PHY delivers bursts, already blanked
// of every traffic and unparsed bit; BSCH/SYSINFO become the cell
// rows, AACH is counted. Layer 2 (MAC/LLC/MLE/MM/CMCE, rows) turns the
// live MCCH blocks into calls and neighbours. An encrypted block is flagged only:
// the E1/E3 content stop points land in the MAC.
import { createTetraPhy } from './bursts.js';
import { decodeAachBlock, describeAach, parseAach } from './aach.js';
import { decodeBschSoftParsed, extendedColourCode } from './bsch.js';
import { decodeSysinfoSoftParsed, encClassOf } from './sysinfo.js';
import { MAX_ROWS as ROW_MAX, createCellStore } from './cells.js';
import { createRowStore, createTetraLayer2 } from './rows.js';

export { parseAach };

export const MAX_ROWS = ROW_MAX;

/**
 * @param {{ rateHz?: number, settings?: object, now?: () => number, onBurst?: (burst: object) => void }} [options]
 *   `onBurst` is the PHY seam (every blanked burst, before layer 2); the
 *   snapshot carries the cell rows.
 */
export function createDecoder({ rateHz = 72_000, settings = {}, now = () => Date.now(), onBurst = null } = {}) {
  let rate = rateHz;
  let atNow = now;
  let dirty = true;
  let view = null;
  const store = createCellStore();
  const layerStore = createRowStore();
  const layer = createTetraLayer2({ emit: ev => layerStore.onEvent(ev) });
  let net = null; // { mcc, mnc, colour } from the last good SYNC
  let servingLa = null; // LA from the last good SYSINFO (neighbour inherit, MM rows)
  let servingCarrier = null; // carrier elements from the last good SYSINFO (neighbour Hz)
  // The last AACH decode: the PHY asks for its verdict on MCCH
  // positions before the burst arrives here; the same block is not decoded
  // twice.
  let lastAach = null;
  const decodeAach = bb => {
    if (lastAach !== null && lastAach.bb === bb) return lastAach.r;
    const r = decodeAachBlock(bb, net);
    lastAach = { bb, r };
    return r;
  };
  // Frames 1–17 (table 21.82): header 00 is common control; otherwise field 1
  // is the downlink usage marker — UMt traffic, UMx unallocated, UMr/UMc/UMa
  // control. Unknown (no SYNC yet, RM failure) → null.
  const aachVerdict = bb => {
    if (net === null) return null;
    const r = decodeAach(bb);
    if (!r.ok) return null;
    const { header, um1 } = describeAach(r.info);
    if (header === 0) return 'control';
    if (um1 === 'UMt') return 'traffic';
    if (um1 === 'UMx') return 'unallocated';
    return 'control';
  };
  const stats = {
    bursts: 0, sbs: 0, ndbs: 0, missed: 0, locks: 0, drops: 0,
    bschOk: 0, bschBad: 0, sysinfoOk: 0, sysinfoBad: 0, sysinfoOther: 0,
    aachOk: 0, aachBad: 0, encrypted: 0,
  };

  function onPhyBurst(burst) {
    stats.bursts++;
    if (burst.burst === 'SB') stats.sbs++;
    else if (burst.burst === 'NDB') stats.ndbs++;
    if (burst.missed) stats.missed++;
    // The decode rides the PHY seam so the cell table and layer 2 read parsed
    // PDUs off the same burst objects: `sync` on an SB, `sysinfo` on an
    // FN18 block 2, null where the FCS fails or nothing was attempted.
    burst.sync = null;
    burst.sysinfo = null;
    if (burst.burst === null) {
      dirty = true;
      onBurst?.(burst);
      return;
    }
    // AACH on every burst: descramble with the
    // figure 23.5 code once the SYNC named it, else count only.
    if (net !== null) {
      if (decodeAach(burst.bb).ok) stats.aachOk++;
      else stats.aachBad++;
    }
    lastAach = null;
    if (burst.burst === 'SB' && burst.sb !== null && burst.soft?.sb !== null) {
      const { ok, sync } = decodeBschSoftParsed(burst.soft.sb);
      if (!ok) {
        stats.bschBad++;
      } else {
        stats.bschOk++;
        burst.sync = sync;
        net = { mcc: sync.mleSync.mcc, mnc: sync.mleSync.mnc, colour: sync.colourCode };
        phy.seedNumbering(burst.slot, { tn: sync.tn, fn: sync.fn, mn: sync.mn });
        // No row yet: a cell row needs LA + carrier from the SYSINFO;
        // the SYNC only names the network and seeds the counters.
      }
    }
    // FN18 block 2: a BNCH decodes to the SYSINFO (layer 2 tells BNCH from
    // SCH/HD by MAC context; this layer takes the FCS verdict). The locking SB has
    // null counters (it caused the seed), so its own SYNC gates it too.
    const onFn18 = burst.fn === 18 || (burst.sync !== null && burst.sync.fn === 18);
    if (onFn18 && burst.bkn2 !== null && net !== null && burst.soft?.bkn2 !== null) {
      const e = extendedColourCode({ mcc: net.mcc, mnc: net.mnc, colour: net.colour });
      const { ok, other, sysinfo } = decodeSysinfoSoftParsed(burst.soft.bkn2, e);
      // A block whose FCS passes but which is not a SYSINFO (an SCH/HD
      // MAC PDU on block 2, table 21.65 type check) leaves `sysinfo` null,
      // so layer 2 decodes it as SCH/HD.
      if (!ok) {
        if (other) stats.sysinfoOther++;
        else stats.sysinfoBad++;
      } else {
        stats.sysinfoOk++;
        burst.sysinfo = sysinfo;
        servingLa = sysinfo.mleSysinfo.la;
        servingCarrier = sysinfo.carrier;
        store.onCell(
          { mcc: net.mcc, mnc: net.mnc, la: sysinfo.mleSysinfo.la, carrier: { ...sysinfo.carrier }, encClass: encClassOf(sysinfo) },
          burst.atMs,
        );
      }
    }
    // Layer 2: the live MCCH/FN18 blocks become calls
    // and neighbours. The burst shape is unchanged (a test pins its keys).
    layer.onBurst(burst, {
      net,
      serving: net === null ? {} : { mcc: net.mcc, mnc: net.mnc, la: servingLa, carrier: servingCarrier },
    });
    dirty = true;
    onBurst?.(burst);
  }

  const make = () => createTetraPhy({ rateHz: rate, onBurst: onPhyBurst, aachVerdict });
  let phy = make();

  return {
    process(block, blockRate, atMs) {
      if (!block || !(block.I instanceof Float32Array) || !(block.Q instanceof Float32Array)) return;
      if (blockRate && blockRate !== rate) {
        rate = blockRate;
        phy = make();
      }
      const t = atMs ?? atNow();
      phy.process(block.I, block.Q, t);
      const s = phy.stats();
      stats.locks = s.locks;
      stats.drops = s.drops;
      layer.tick(t);
      dirty = true;
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      const s = store.snapshot();
      const l = layerStore.snapshot();
      view = Object.freeze({
        list: Object.freeze({ rows: Object.freeze([...s.list.rows, ...l.rows]), dropped: s.list.dropped + l.dropped }),
        table: Object.freeze({ columns: s.table.columns, rows: s.table.rows }),
      });
      return view;
    },
    stats() {
      const l = layer.stats();
      const { encrypted: layerEncrypted, ...layerRest } = l;
      // The host's `messages` (card status, msgs/s), as the DMR
      // decoder reports its bursts; a count only, never an identity.
      return { messages: stats.bursts, ...stats, ...layerRest, encrypted: stats.encrypted + layerEncrypted, cells: store.size };
    },
    setSettings(next = {}) {
      settings = { ...settings, ...next };
      dirty = true;
    },
    reset() {
      phy.reset();
      layer.reset();
      store.reset();
      layerStore.reset();
      net = null;
      lastAach = null;
      servingLa = null;
      servingCarrier = null;
      for (const k of Object.keys(stats)) stats[k] = 0;
      dirty = true;
    },
    dispose() {
      store.reset();
      layerStore.reset();
      view = null;
      atNow = () => 0;
    },
    /** Test seam. */
    get phy() { return phy; },
  };
}
