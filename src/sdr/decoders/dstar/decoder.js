// Clean-room implementation of D-STAR signalling decoding, written
// from a specification built on JARL D-STAR System
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `dstar` decoder on an iq tap
// at 24 kS/s, on the main thread. The PHY delivers bursts, already blanked
// of every voice bit; the layer-2 engine (headers, slow-data
// carriage, end frames, rows) turns them into the frozen list and table
// rows (exported like any decoder's). Callsigns are opaque
// display strings: shown, never resolved or looked up.
import { BIT_MS, MIN_SPS, createDemodulator, createDstarPhy } from './phy.js';
import { BIT_RATE } from './codes.js';
import { MAX_ROWS as ROW_MAX, TABLE_COLUMNS, createDstarLayer2, createRowStore, tableCells } from './rows.js';

export const MAX_ROWS = ROW_MAX;
export { TABLE_COLUMNS };

/**
 * @param {{ rateHz?: number, settings?: object, now?: () => number, onBurst?: (burst: object) => void }} [options]
 *   `onBurst` is the PHY seam (every blanked burst, before layer 2); the
 *   snapshot carries the layer's list and table rows. `writeBits` is the
 *   bit-level test seam (transmit-order channel bits, same framing as the
 *   demodulator emits).
 */
export function createDecoder({ rateHz = 24_000, settings = {}, now = () => Date.now(), onBurst = null } = {}) {
  let rate = rateHz;
  let atNow = now;
  let dirty = true;
  let view = null;
  const store = createRowStore();
  const rateOk = r => Number.isFinite(r) && Math.round(r / BIT_RATE) >= MIN_SPS;
  let demod = rateOk(rateHz) ? createDemodulator({ rateHz }) : null;
  let phy = null;
  const layer = createDstarLayer2({
    emit: ev => store.onEvent(ev),
  });
  phy = createDstarPhy({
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
        // Below MIN_SPS samples per bit there is nothing to integrate:
        // such blocks are ignored (they threw on an empty buffer).
        demod = rateOk(rate) ? createDemodulator({ rateHz: rate }) : null;
        // Bits buffered at the old rate never join the new rate's.
        phy.resync();
      }
      if (demod === null) return;
      const t = Number.isFinite(atMs) ? atMs : atNow();
      const bits = demod.write(block.I, block.Q);
      // The last whole bit ends within one bit of the block's end, so the
      // new bits are stamped back from it (counting bits from the
      // stream start added the stream time a second time in the PHY).
      const endMs = t + (Math.min(block.I.length, block.Q.length) * 1000) / rate;
      if (bits.length > 0) phy.writeBits(bits, endMs - bits.length * BIT_MS);
      phy.tick(endMs);
      dirty = true;
    },
    /** Test seam: transmit-order channel bits straight into the frame assembler. */
    writeBits(bits, atMs = 0) {
      phy.writeBits(bits, atMs);
      phy.tick(atMs);
      dirty = true;
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      const s = store.snapshot();
      const table = new Map();
      for (const r of s.rows) {
        const key = `${r.kind}/${r.from ?? '-'}/${r.to ?? '-'}`;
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
        messages: p.headersOk + p.ends,
        bursts: p.frames, ...p, ...l,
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
      dirty = true;
    },
    dispose() {
      store.reset();
      view = null;
      atNow = () => 0;
    },
  };
}
