// Clean-room implementation of dPMR signalling decoding, written
// from a specification built on ETSI TS 102 658 V2.6.1
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `dpmr` decoder on an iq tap
// at 24 kS/s, on the main thread. The PHY delivers bursts, already blanked
// of every traffic and unparsed bit; the layer-2 engine
// (headers, CCH slow-data framing, end frames, rows) turns them into the
// frozen list and table rows. A manufacturer-stopped block is flagged only:
// the content stop points land in rows.js. Appended-data content (where
// the C bit lives) is blanked whole, so no row is ever marked encrypted. No ID lookup:
// IDs are decimal numbers on live rows only.
import { BIT_MS, MIN_SPS, createDemodulator, createDpmrPhy } from './phy.js';
import { SYMBOL_RATE } from './codes.js';
import { MAX_ROWS as ROW_MAX, TABLE_COLUMNS, createDpmrLayer2, createRowStore, tableCells } from './rows.js';

export const MAX_ROWS = ROW_MAX;
export { TABLE_COLUMNS };

/**
 * @param {{ rateHz?: number, settings?: object, now?: () => number, onBurst?: (burst: object) => void }} [options]
 *   `onBurst` is the PHY seam (every blanked burst, before layer 2); the
 *   snapshot carries the layer's list and table rows. `writeBits` is the
 *   bit-level test seam (transmit-order bits, same framing as the
 *   demodulator emits).
 */
export function createDecoder({ rateHz = 24_000, settings = {}, now = () => Date.now(), onBurst = null } = {}) {
  let rate = rateHz;
  let atNow = now;
  let dirty = true;
  let view = null;
  const store = createRowStore();
  const rateOk = r => Number.isFinite(r) && Math.round(r / SYMBOL_RATE) >= MIN_SPS;
  let demod = rateOk(rateHz) ? createDemodulator({ rateHz }) : null;
  let emitted = 0;
  // Bit count at the last (re-)acquisition: while the PHY holds no lock the
  // grid may sit on a bad window (a mid-transmission join), so the
  // demodulator re-acquires on fresh samples about once a second.
  let acqEmit = 0;
  const ACQ_RETRY_BITS = 4800;
  let phy = null;
  const layer = createDpmrLayer2({
    emit: ev => store.onEvent(ev),
    armAppended: n => phy?.expectAppended(n),
  });
  phy = createDpmrPhy({
    onBurst: burst => {
      onBurst?.(burst);
      layer.onBurst(burst);
      dirty = true;
    },
  });

  return {
    process(block, blockRate, atMs) {
      if (!block || !(block.I instanceof Float32Array) || !(block.Q instanceof Float32Array)) return;
      if (blockRate !== undefined && blockRate !== rate) {
        rate = blockRate;
        // Below MIN_SPS samples per symbol there is nothing to slice: such
        // blocks are ignored (they threw on an empty buffer).
        demod = rateOk(rate) ? createDemodulator({ rateHz: rate }) : null;
        // Bits buffered at the old rate never join the new rate's.
        phy.resync();
        emitted = 0;
        acqEmit = 0;
      }
      if (demod === null) return;
      const t = Number.isFinite(atMs) ? atMs : atNow();
      const bits = demod.write(block.I, block.Q);
      // The last whole symbol ends within one symbol of the block's end, so
      // the new bits are stamped back from it. Counting from the stream
      // start drifted by every sample a re-acquisition dropped.
      const endMs = t + (Math.min(block.I.length, block.Q.length) * 1000) / rate;
      if (bits.length > 0) phy.writeBits(bits, endMs - bits.length * BIT_MS);
      emitted += bits.length;
      // Retry on the lock held NOW (the lock count never fell back
      // to 0, so after the first call the decoder never re-acquired). A
      // held lock restarts the wait, so a lost one gets a full interval.
      if (phy.locked()) acqEmit = emitted;
      else if (emitted - acqEmit > ACQ_RETRY_BITS) {
        acqEmit = emitted;
        demod.reset();
      }
      layer.tick(endMs);
      dirty = true;
    },
    /** Test seam: transmit-order bits straight into the frame assembler. */
    writeBits(bits, atMs = 0) {
      phy.writeBits(bits, atMs);
      dirty = true;
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      const s = store.snapshot();
      const table = new Map();
      for (const r of s.rows) {
        const key = `${r.kind}/${r.src ?? '-'}/${r.dst ?? '-'}`;
        const prev = table.get(key);
        if (prev) {
          table.set(key, Object.freeze({
            key,
            cells: Object.freeze({ ...prev.cells, lastAtMs: r.atMs, count: prev.cells.count + 1 }),
          }));
        } else {
          table.set(key, Object.freeze({ key, cells: tableCells(r) }));
        }
      }
      view = Object.freeze({
        list: Object.freeze({ rows: s.rows, dropped: s.dropped }),
        table: Object.freeze({
          columns: TABLE_COLUMNS,
          rows: Object.freeze([...table.values()].map(r => Object.freeze({ ...r }))),
        }),
      });
      return view;
    },
    stats() {
      const p = phy.stats();
      const l = layer.stats();
      return {
        messages: p.headersOk + p.cchOk + p.ends,
        bursts: p.headersOk + p.cchOk + p.ends,
        ...p,
        ...l,
      };
    },
    setSettings() {
      dirty = true;
    },
    reset() {
      phy.reset();
      layer.reset();
      store.reset();
      demod?.reset();
      emitted = 0;
      acqEmit = 0;
      dirty = true;
    },
    dispose() {
      store.reset();
      view = null;
      atNow = () => 0;
    },
  };
}
