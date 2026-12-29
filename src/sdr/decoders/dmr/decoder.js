// Clean-room implementation of DMR Tier II/III signalling decoding, written
// from a specification built on ETSI TS 102 361-1/-2/-4
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `dmr` decoder on an iq
// tap at 24 kS/s, in a Worker. The PHY delivers bursts, already blanked
// of every voice and protected bit; layer 2 (LC, CSBK, data
// headers, calls, rows) turns them into the frozen list and table rows.
// No IDs appear in stats(), logs or errors.
import { createDmrPhy } from './burst.js';
import { createLayer2 } from './calls.js';
import { MAX_ROWS as ROW_MAX, createRowStore } from './rows.js';

export const MAX_ROWS = ROW_MAX;

function cleanSettings(settings = {}) {
  const colourCode = settings.colourCode ?? 'any';
  const slot = settings.slot ?? 'both';
  return {
    colourCode: colourCode === 'any' || (Number.isInteger(colourCode) && colourCode >= 0 && colourCode <= 15) ? colourCode : 'any',
    slot: slot === 1 || slot === 2 || slot === 'both' ? slot : 'both',
  };
}

/**
 * @param {{ rateHz?: number, settings?: object, now?: () => number, onBurst?: (burst: object) => void }} [options]
 *   `onBurst` is the PHY seam (every blanked burst, before layer 2); the
 *   snapshot carries layer 2's list and table rows.
 */
export function createDecoder({ rateHz = 24_000, settings = {}, now = () => Date.now(), onBurst = null } = {}) {
  let rate = rateHz;
  let current = cleanSettings(settings);
  let dirty = true;
  let view = null;
  let atNow = now;
  const store = createRowStore();
  const layer = createLayer2({ emit: ev => store.onEvent(ev) });

  function accept(burst) {
    onBurst?.(burst);
    if (current.slot !== 'both' && burst.slot !== current.slot) return;
    // A set colour code filters strictly: a burst with no CC yet (a voice
    // A) cannot prove it belongs and is dropped; the call still starts at
    // its header or first good embedded LC, which carry the CC.
    if (current.colourCode !== 'any' && burst.cc !== current.colourCode) return;
    layer.onBurst(burst);
    dirty = true;
  }

  const make = () => createDmrPhy({ rateHz: rate, onBurst: accept });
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
      layer.tick(t);
      dirty = true;
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      const s = store.snapshot();
      view = Object.freeze({
        list: Object.freeze({ rows: s.list.rows, dropped: s.list.dropped }),
        table: Object.freeze({ columns: s.table.columns, rows: s.table.rows }),
      });
      return view;
    },
    stats() {
      const s = phy.stats();
      const l = layer.stats();
      return {
        messages: s.bursts, bursts: s.bursts, syncs: s.syncs, locks: s.locks,
        drops: s.drops, slotTypeBad: s.slotTypeBad, polarityFlips: s.polarityFlips,
        calls: l.calls, callEnds: l.callEnds, csbk: l.csbk,
        dataHeaders: l.dataHeaders, systems: l.systems, encrypted: l.encryptedCalls,
        dataBlocks: l.dataBlocksOk, dataMessages: l.dataMessagesOk,
        tier1Bursts: l.tier1Bursts, tier1Calls: l.tier1Calls,
        counted: l.piHeaders + l.idle + l.payloadCounted + l.mbcContinuation + l.csbkCounted
          + l.countedLc + l.unknownFlco + l.manufacturer + l.activity + l.nullShortLc
          + l.unknownDt + l.rcBursts + l.embeddedBad + l.embeddedAbandoned
          + l.dataBlocksBad + l.dataDuplicates + l.dataMessagesBad
          + l.shortLcBad + l.csbkBad + l.dataHeadersBad,
      };
    },
    setSettings(next = {}) {
      current = { ...current, ...cleanSettings({ ...current, ...next }) };
      dirty = true;
    },
    reset() {
      phy.reset();
      layer.reset();
      store.reset();
      dirty = true;
    },
    dispose() {
      store.reset();
      view = null;
      atNow = () => 0;
    },
    /** Test seam. */
    get phy() { return phy; },
  };
}
