// App code (not a port).
// A service
// the FIC marks with conditional access is never decoded, even when its
// payload would decode. dabGen's CA services carry random bytes (nothing
// could decode them anyway), so here the ensemble model is wrapped to mark
// a service whose audio IS decodable as encrypted: 0 AUs may reach the
// AudioDecoder (spy), no codec is made, no PCM is posted.
import { describe, expect, it, vi } from 'vitest';

const LOCKED = 0x5001;
vi.mock('@/sdr/decoders/dab/ensemble.js', async () => {
  const actual = await vi.importActual('@/sdr/decoders/dab/ensemble.js');
  return {
    ...actual,
    createEnsemble() {
      const e = actual.createEnsemble();
      let from = null;
      let to = null;
      const build = () => {
        const built = e.build();
        if (built === from) return to;
        from = built;
        const rows = Object.freeze(built.rows.map(r => {
          if (r.serviceId !== LOCKED) return r;
          const { action: _a, ...rest } = r;
          return Object.freeze({ ...rest, cells: Object.freeze({ ...r.cells, encrypted: true, status: 'encrypted' }) });
        }));
        to = { ...built, rows };
        return to;
      };
      return new Proxy(e, { get: (t, k) => (k === 'build' ? build : t[k]) });
    },
  };
});

const { createDecoder } = await import('@/sdr/decoders/dab/decoder.js');
const { dabEnsemble } = await import('./helpers/dabGen.js');

describe('dab: a CA-flagged service is never decoded', () => {
  it('its decodable audio reaches no AudioDecoder: 0 AUs, no codec, no PCM; a clear service still plays', async () => {
    const sig = dabEnsemble({
      services: [
        { sid: LOCKED, label: 'LOCKED', subchannel: 1, bitrateKbps: 96, protection: '3-A', audio: 'tone' },
        { sid: 0x5002, label: 'CLEAR', subchannel: 2, bitrateKbps: 48, protection: '3-A', audio: 'tone' },
      ],
      frames: 12,
      snrDb: 25,
      seed: 3,
    });
    const run = async service => {
      const log = { chunks: 0, instances: 0, queries: 0 };
      class AudioDecoder {
        static async isConfigSupported(config) { log.queries += 1; return { supported: true, config }; }
        constructor() { log.instances += 1; this.state = 'unconfigured'; }
        configure() { this.state = 'configured'; }
        decode() { log.chunks += 1; }
        close() { this.state = 'closed'; }
      }
      class EncodedAudioChunk { constructor(init) { Object.assign(this, init); } }
      const posts = [];
      const d = createDecoder({ rateHz: 2_048_000, settings: { freqHz: 174_928_000, service }, audio: { AudioDecoder, EncodedAudioChunk }, postAudio: m => posts.push(m) });
      d.control({ type: 'capture', rateHz: 2_048_000, centreHz: 174_928_000 });
      for (let at = 0; at < sig.i.length; at += 131_072) {
        d.process({ I: sig.i.subarray(at, at + 131_072), Q: sig.q.subarray(at, at + 131_072) }, 2_048_000, at / 2048);
        await new Promise(r => setTimeout(r, 0));
      }
      return { d, log, posts };
    };
    const locked = await run(LOCKED);
    expect(locked.log).toEqual({ chunks: 0, instances: 0, queries: 0 });
    expect(locked.posts).toHaveLength(0);
    expect(locked.d.stats().ausOk).toBe(0);
    expect(locked.d.symbols()).toBe(3);
    expect(locked.d.snapshot().nowPlaying).toMatchObject({ serviceId: LOCKED, status: 'encrypted' });
    // The positive control: the same decoder on the clear service decodes.
    const clear = await run(0x5002);
    expect(clear.log.chunks).toBeGreaterThan(0);
  }, 60_000);
});
