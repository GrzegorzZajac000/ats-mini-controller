// App code (not a port). IQ for the scanner tests: complex white noise plus
// tones, each optionally keyed on and off on the STREAM clock (sample index /
// rate), phase-continuous across next() calls. Written apart from
// src/sdr/scan/: the engine must not be checked against its own model.
export function iqSource({ rate, noiseDbfs = -60, tones = [], seed = 7 }) {
  // noiseDbfs: the total complex noise power across the whole rate, in dBFS.
  let n = 0;
  let s = seed >>> 0;
  const uniform = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) + 0.5) / 4294967296;
  const gauss = () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
  const sigma = Math.sqrt(10 ** (noiseDbfs / 10) / 2);
  return {
    next(count) {
      const I = new Float32Array(count);
      const Q = new Float32Array(count);
      for (let i = 0; i < count; i++, n++) {
        let re = sigma * gauss();
        let im = sigma * gauss();
        const ms = (n / rate) * 1000;
        for (const tone of tones) {
          const k = tone.keying;
          if (k && ((ms + (k.offsetMs ?? 0)) % (k.onMs + k.offMs)) >= k.onMs) continue;
          const a = 10 ** (tone.dbfs / 20);
          const phase = (2 * Math.PI * tone.offsetHz * n) / rate;
          re += a * Math.cos(phase);
          im += a * Math.sin(phase);
        }
        I[i] = re;
        Q[i] = im;
      }
      return { I, Q };
    },
  };
}
