// App code (not a port). A seeded fuzz of the worker transport's control ordering (feeds, controls, resets, drops, partial returns): every control reaches the worker once, in order, on the first block after it, and no block spans a control.
import { describe, expect, it } from 'vitest';
import { createWorkerTransport } from '@/sdr/decoders/transport.js';
import { createFakeWorkerPair } from './helpers/fakeDecoderWorker.js';

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

describe('fuzz', () => {
  for (const minSamples of [0, 24]) for (const ring of [3, 4]) it(`ctl order minSamples ${minSamples} ring ${ring}`, () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rand = rng(seed);
      const pair = createFakeWorkerPair();
      const got = [];
      pair.self.addEventListener('message', e => { if (e.data.type === 'block') got.push({ a: e.data.I[0], b: e.data.I[e.data.length - 1], ctl: e.data.ctl }); if (e.data.type === 'block') pair.self.postMessage({ type: 'return', I: e.data.I, Q: e.data.Q }, [e.data.I.buffer, e.data.Q.buffer]); });
      const t = createWorkerTransport({ worker: pair.worker, tap: 'iq', ring, minSamples });
      let tag = 0; let c = 0; const issued = [];
      for (let step = 0; step < 300; step++) {
        const r = rand();
        if (r < 0.5) {
          const n = 1 + Math.floor(rand() * 16);
          const I = new Float32Array(n); for (let k = 0; k < n; k++) I[k] = ++tag;
          t.feed({ I, Q: new Float32Array(n) }, 1, 0);
        } else if (r < 0.7) { c += 1; issued.push({ n: c, lastFed: tag }); t.control({ type: 'channels', n: c }); }
        else if (r < 0.75) t.reset();
        else pair.flush();
      }
      pair.flush();
      const blocks = got;
      const seen = [];
      for (const b of blocks) {
        const a = b.a;
        for (const x of b.ctl ?? []) seen.push(x.n);
        for (const x of b.ctl ?? []) expect(issued[x.n - 1].lastFed, `seed ${seed} late-ctl`).toBeLessThan(a);
        for (const i of issued) expect(i.lastFed >= b.a && i.lastFed < b.b, `seed ${seed} block spans ctl ${i.n}`).toBe(false);
        for (const i of issued) if (i.lastFed < a) expect(seen, `seed ${seed} missing ctl ${i.n} before sample ${a}`).toContain(i.n);
      }
      for (let i = 1; i < seen.length; i++) expect(seen[i], `seed ${seed} order`).toBeGreaterThan(seen[i - 1]);
    }
  }, 60_000);
});
