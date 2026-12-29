// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// MAC, LLC, MLE/MM and CMCE (parsed: AACH,
// BSCH/SYNC, BNCH/SYSINFO, MCCH SCH/F + SCH/HD; everything else is counted
// only). The layer-2 engine turns the live MCCH/FN18 blocks the PHY leaves
// unblanked into calls and neighbours.
// List rows { key, atMs, kind, ssi, gssi, encrypted, text }
// with kind under SdrDecoderTetra.kinds, plus `labels` on every clear row
// (rendered by viewFormat.messageParts); the table view stays the cell
// table (one row per MCC/MNC/LA/carrier). SSIs ride live rows only,
// never stats(), logs or errors. An encrypted block is flagged only:
// ssi/gssi read as null past every stop point.
import {
  decodeSchFSoft,
  decodeSchHdSoft,
  createReassembler,
  parseMacBlock,
} from './mac.js';
import { parseLlc } from './llc.js';
import { neighbourCarrier, parseMle } from './mle.js';
import { carrierHz } from './sysinfo.js';
import { CAUSE_NEEDS_ENCRYPTION, CAUSE_USER, createCallTracker, causeText, parseCmce } from './cmce.js';
import { extendedColourCode } from './bsch.js';

export const MAX_ROWS = 200;

const ENCRYPTED_TEXT = 'Encrypted: signalling is not read past this point';

// Every clear row carries `labels`, [key, params]
// pairs under SdrDecoderTetra.rows that viewFormat.messageParts renders in
// the page's language; `text` is the English twin (the en messages say the
// same). Params are strings: IDs and numbers are never grouped as counts.
const label = (key, params) => [`SdrDecoderTetra.rows.${key}`, params];
const str = v => String(v);

function callStart({ callId, calling, called }) {
  const id = str(callId);
  const hasFrom = calling !== null && calling !== undefined;
  const hasTo = called !== null && called !== undefined;
  if (hasFrom && hasTo) return { text: `Call ${id} from ${calling} to ${called}`, labels: [label('callFromTo', { id, src: str(calling), dst: str(called) })] };
  if (hasFrom) return { text: `Call ${id} from ${calling}`, labels: [label('callSetup', { id, src: str(calling) })] };
  if (hasTo) return { text: `Call ${id} to ${called}`, labels: [label('callTo', { id, dst: str(called) })] };
  return { text: `Call ${id}, IDs not heard yet`, labels: [label('callNoIds', { id })] };
}

function callEnd({ callId, cause }) {
  const id = str(callId);
  if (cause === null || cause === undefined) return { text: `Call ${id} ended`, labels: [label('callEnded', { id })] };
  // Only the causes the spec names get words (causeText); the rest read as a code.
  const kind = cause === CAUSE_USER ? 'user' : cause === CAUSE_NEEDS_ENCRYPTION ? 'encryption' : 'other';
  return { text: `Call ${id} ended (${causeText(cause)})`, labels: [label('callEnd', { id, cause: kind, code: str(cause) })] };
}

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
    const full = Object.freeze({ key: `t${serial}`, ...row });
    rows.push(full);
    if (rows.length > MAX_ROWS) {
      const gone = rows.shift();
      dropped++;
      for (const [k, v] of byCall) if (v === gone.key) byCall.delete(k);
    }
    return full;
  }

  function onCall(ev) {
    const id = `${ev.callId}:${Math.round(ev.atMs)}`;
    if (ev.action === 'end') {
      const rowKey = byCall.get(id);
      byCall.delete(id);
      if (rowKey) {
        const i = rows.findIndex(r => r.key === rowKey);
        if (i >= 0) rows[i] = Object.freeze({ ...rows[i], ...callEnd(ev) });
      }
      return;
    }
    const row = {
      atMs: Math.round(ev.endAtMs ?? ev.atMs),
      kind: 'call',
      ssi: ev.calling ?? null,
      gssi: ev.called ?? null,
      encrypted: ev.encrypted === true,
      ...callStart(ev),
    };
    if (ev.action === 'start' || !byCall.has(id)) {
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
      if (ev.type === 'neighbour') {
        const n = ev.neighbour;
        push({
          atMs: Math.round(ev.atMs), kind: 'neighbour', ssi: null, gssi: null,
          encrypted: false,
          // The neighbour's downlink main carrier (its extension, or
          // the serving cell's band elements, table 18.64 note 1), null
          // while neither is known or the band is reserved.
          freqHz: ev.freqHz ?? null,
          ...(n.la !== null && n.la !== undefined
            ? { text: `Neighbour carrier ${n.main}, area ${n.la}`, labels: [label('neighbourArea', { carrier: str(n.main), la: str(n.la) })] }
            : { text: `Neighbour carrier ${n.main}`, labels: [label('neighbour', { carrier: str(n.main) })] }),
        });
        return;
      }
      if (ev.type === 'control') {
        // The location-update accept is the only control row (MM).
        const la = ev.la ?? null;
        push({
          atMs: Math.round(ev.atMs), kind: 'control', ssi: null, gssi: null,
          encrypted: false,
          ...(la !== null
            ? { text: `Location update accepted, area ${la}`, labels: [label('locationAcceptedArea', { la: str(la) })] }
            : { text: 'Location update accepted', labels: [label('locationAccepted', {})] }),
        });
        return;
      }
      if (ev.type === 'encrypted') {
        push({
          atMs: Math.round(ev.atMs), kind: 'call', ssi: null, gssi: null,
          encrypted: true, text: ENCRYPTED_TEXT,
        });
      }
    },
    snapshot() {
      return { rows: rows.slice(), dropped };
    },
    reset() {
      rows.length = 0;
      byCall.clear();
      dropped = 0;
    },
  };
}

const live = soft => soft instanceof Int8Array && soft.length > 0 && Array.prototype.some.call(soft, v => v !== 0);

/**
 * The layer-2 engine: per-burst MAC/LLC/MLE/MM/CMCE decoding over the
 * live MCCH/FN18 blocks. `onBurst(burst, ctx)` with `ctx` = { net: { mcc,
 * mnc, colour } | null, serving: { mcc, mnc, la } }. Bursts carry no new
 * keys out (a test pins the burst shape); all state stays here. `tick(atMs)`
 * ends calls silent for 60 s. Stats are counts only — no IDs.
 */
export function createTetraLayer2({ emit }) {
  const reasm = { mcch: createReassembler(), fn18: createReassembler() };
  const tracker = createCallTracker({ emit });
  const counts = {
    bursts: 0, missed: 0, noNet: 0,
    schFOk: 0, schFBad: 0, schHdOk: 0, schHdBad: 0,
    macBad: 0, nullPdu: 0, broadcast: 0, dBlck: 0,
    encrypted: 0, llcBad: 0, udata: 0,
    mleOk: 0, mmAccept: 0, neighbours: 0, control: 0,
    counted: 0,
  };
  const fire = ev => emit?.(ev);

  function onTmsdu(tmsdu, atMs, serving, ctx) {
    const llc = parseLlc(tmsdu);
    if (llc.pdu === 'unknown') {
      counts.llcBad++;
      counts.counted++;
      return;
    }
    // BL-UDATA carries the MLE network broadcast and unacknowledged
    // signalling (TL-UNITDATA): parsed like the acknowledged PDUs.
    if (llc.pdu === 'udata') counts.udata++;
    const mle = parseMle(llc.tlsdu, serving);
    if (mle.layer === 'cmce') {
      const pdu = parseCmce(mle.cmceBits);
      // The MAC address names the PDU's addressee: on
      // D-SETUP the called party, on D-CONNECT the calling MS (14.7.1.4).
      if (pdu.pdu === 'setup') {
        tracker.onCmce(pdu, { calling: pdu.calling ?? null, called: ctx.addressSsi }, atMs);
      } else if (pdu.pdu === 'connect') {
        tracker.onCmce(pdu, { calling: ctx.addressSsi, called: null }, atMs);
      } else if (pdu.pdu === 'release' || pdu.pdu === 'disconnect') {
        tracker.onCmce(pdu, {}, atMs);
      } else {
        // SDS/STATUS presence, TX-control and the rest: counted only —
        // content bits never leave the parser.
        tracker.onCmce(pdu, {}, atMs);
        counts.counted++;
      }
      return;
    }
    counts.mleOk++;
    if (mle.layer === 'mle' && mle.mle?.pdu === 'nwrkBroadcast' && mle.mle.ok) {
      for (const neighbour of mle.mle.neighbours) {
        counts.neighbours++;
        const hz = carrierHz(neighbourCarrier(neighbour, serving.carrier ?? null));
        fire({ type: 'neighbour', neighbour, freqHz: hz?.downlinkHz ?? null, atMs });
      }
      return;
    }
    if (mle.layer === 'mm' && mle.mm?.pdu === 'locationAccept' && mle.mm.ok === true) {
      counts.mmAccept++;
      counts.control++;
      const la = mle.mm.la ?? serving.la ?? null;
      fire({ type: 'control', subtype: 'mmAccept', la, atMs });
      return;
    }
    counts.counted++;
  }

  function onMacPdu(mac, atMs, serving, channel) {
    if (!mac || mac.pdu === 'unknown') { counts.macBad++; return; }
    if (mac.pdu === 'null') { counts.nullPdu++; return; }
    if (mac.pdu === 'broadcast' || mac.pdu === 'dBlck') {
      if (mac.pdu === 'broadcast') counts.broadcast++; else counts.dBlck++;
      counts.counted++;
      return;
    }
    if (mac.pdu === 'frag') {
      const r = reasm[channel].push(mac.data, mac.end, atMs);
      if (r.done) onTmsdu(r.bits, atMs, serving, r.ctx ?? { addressSsi: null });
      else counts.counted++;
      return;
    }
    if (mac.pdu === 'resource') {
      if (mac.encrypted) {
        // E1: flagged only — no address, no TM-SDU, no IDs.
        // A pending clear start is dropped, and an encrypted fragmentation
        // start leaves nothing pending, so its MAC-FRAG/MAC-END arrive as
        // orphans and are never parsed.
        reasm[channel].reset();
        counts.encrypted++;
        fire({ type: 'encrypted', atMs });
        return;
      }
      // The SSI part of the address only (table 21.55: 001, 011, and the
      // first 24 bits of 101/110); an SMI or event label is never a party.
      const ctx = { addressSsi: mac.ssi ?? null };
      // Length indication 111111 starts fragmentation (table 21.55).
      if (mac.fragStart) {
        reasm[channel].start(mac.tmsdu, ctx, atMs);
        counts.counted++;
      } else {
        onTmsdu(mac.tmsdu, atMs, serving, ctx);
      }
      return;
    }
    counts.macBad++;
  }

  function onMacBlock(info, atMs, serving, channel) {
    // PDU dissociation (23.4.3.3): every associated PDU of the block.
    for (const mac of parseMacBlock(info)) onMacPdu(mac, atMs, serving, channel);
  }

  function trySchHd(soft216, e, atMs, serving, channel) {
    const { ok, info } = decodeSchHdSoft(soft216, e);
    if (!ok) {
      // A lost block may have been a fragment: never join across it.
      counts.schHdBad++;
      reasm[channel].reset();
      return;
    }
    counts.schHdOk++;
    onMacBlock(info, atMs, serving, channel);
  }

  return {
    onBurst(burst, ctx = {}) {
      if (!burst || burst.burst === null || burst.missed) {
        counts.missed++;
        // A missed slot may have carried a fragment:
        // drop what its channel had pending. Unnumbered: both channels.
        const tn = burst?.tn ?? null;
        const fn = burst?.fn ?? null;
        if (fn === null || tn === null) { reasm.mcch.reset(); reasm.fn18.reset(); }
        else if (fn === 18) reasm.fn18.reset();
        else if (tn === 1) reasm.mcch.reset();
        return;
      }
      counts.bursts++;
      const { net = null, serving = {} } = ctx;
      const isMcch = burst.burst === 'NDB' && burst.tn === 1 && burst.fn >= 1 && burst.fn <= 17;
      const isFn18 = burst.fn === 18;
      if (!isMcch && !isFn18) return;
      if (!net) {
        // No scrambling code yet (no SYNC): count live blocks, parse nothing.
        if ((burst.soft?.bkn1 && live(burst.soft.bkn1)) || (burst.soft?.bkn2 && live(burst.soft.bkn2))) counts.noNet++;
        return;
      }
      const e = extendedColourCode({ mcc: net.mcc, mnc: net.mnc, colour: net.colour });
      const channel = isFn18 ? 'fn18' : 'mcch';
      if (burst.burst === 'NDB') {
        if (isMcch && burst.training === 1 && burst.soft?.bkn1 && burst.soft?.bkn2
          && live(burst.soft.bkn1) && live(burst.soft.bkn2)) {
          // SCH/F spans both halves.
          const both = new Int8Array(432);
          both.set(burst.soft.bkn1, 0);
          both.set(burst.soft.bkn2, 216);
          const { ok, info } = decodeSchFSoft(both, e);
          if (!ok) {
            counts.schFBad++;
            reasm[channel].reset();
          } else {
            counts.schFOk++;
            onMacBlock(info, burst.atMs, serving, channel);
          }
          return;
        }
        // SCH/HD: each live half on its own. FN18 block 2 is tried as the
        // decoder's SYSINFO first; when that found none (`sysinfo` null:
        // FCS failed or not a SYSINFO, table 21.65 type check) it is an
        // SCH/HD like FN18 block 1 and the MCCH halves.
        const halves = [];
        if (burst.soft?.bkn1 && live(burst.soft.bkn1) && (isFn18 || burst.training !== 1)) {
          halves.push(burst.soft.bkn1);
        }
        const fn18Hd = isFn18 && burst.sysinfo === null;
        if ((fn18Hd || (!isFn18 && burst.training === 2)) && burst.soft?.bkn2 && live(burst.soft.bkn2)) {
          halves.push(burst.soft.bkn2);
        }
        // An MCCH slot with no live block (blanked by the AACH as
        // traffic/unallocated) may have carried a fragment nobody saw:
        // never join across it, exactly like a missed slot.
        if (isMcch && halves.length === 0) reasm.mcch.reset();
        for (const half of halves) trySchHd(half, e, burst.atMs, serving, channel);
        return;
      }
      // SB: block 2 is SCH/HD or BNCH on FN18; the decoder
      // tries SYSINFO first, the engine takes a failed one as SCH/HD.
      if (isFn18 && burst.sysinfo === null && burst.sysinfo !== undefined
        && burst.soft?.bkn2 && live(burst.soft.bkn2)) {
        trySchHd(burst.soft.bkn2, e, burst.atMs, serving, channel);
      }
    },
    tick(atMs) {
      tracker.tick(atMs);
    },
    reset() {
      reasm.mcch.reset();
      reasm.fn18.reset();
      tracker.reset();
      for (const k of Object.keys(counts)) counts[k] = 0;
    },
    stats() {
      const r = { mcch: reasm.mcch.stats(), fn18: reasm.fn18.stats() };
      return {
        ...counts,
        reassemblyStarted: r.mcch.started + r.fn18.started,
        reassemblyDone: r.mcch.completed + r.fn18.completed,
        reassemblyDropped: r.mcch.dropped + r.fn18.dropped,
        reassemblyOrphans: r.mcch.orphans + r.fn18.orphans,
        reassemblyExpired: r.mcch.expired + r.fn18.expired,
        ...tracker.stats(),
      };
    },
  };
}
