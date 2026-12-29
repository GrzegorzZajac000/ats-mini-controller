// App code (not a port).
// Removes a decoded FT8 or FT4 transmission from the audio, so a weaker
// station under it can be decoded by a further pass. Textbook coherent
// subtraction: the known tones give the transmission's GFSK waveform; its
// time and frequency are refined against the audio (the waterfall's
// resolution is too coarse); the complex amplitude is the low-passed product
// of audio and conjugate waveform, so fading and drift are followed; and the
// waveform at that amplitude comes off the audio.
// Pure DSP, no browser dependency. One subtractor per signal shape; its
// scratch buffers are reused from one transmission to the next.

/** erf(x), Abramowitz & Stegun 7.1.26 (|error| < 1.5e-7). */
function erf(x) {
  const s = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}

/** The Gaussian frequency pulse of a GFSK symbol, 3 symbols long. */
function gfskPulse(sps, bt) {
  const K = Math.PI * Math.sqrt(2 / Math.log(2));
  const pulse = new Float64Array(3 * sps);
  for (let i = 0; i < pulse.length; i++) {
    const t = i / sps - 1.5;
    pulse[i] = (erf(K * bt * (t + 0.5)) - erf(K * bt * (t - 0.5))) / 2;
  }
  return pulse;
}

/** A moving average of `len` samples, centred, in place; the ends average what they have. */
function smooth(data, n, len, scratch) {
  const half = len >> 1;
  scratch[0] = 0;
  for (let i = 0; i < n; i++) scratch[i + 1] = scratch[i] + data[i];
  for (let i = 0; i < n; i++) {
    const from = Math.max(0, i - half);
    const to = Math.min(n, i + half + 1);
    data[i] = (scratch[to] - scratch[from]) / (to - from);
  }
}

/**
 * @param {{ rate: number, sps: number, spacingHz: number, bt: number, symbols: number }} shape
 * audio rate, samples a symbol (a whole number), tone spacing, the GFSK
 * bandwidth-time product and the transmission's length in symbols
 */
export function createSubtractor({ rate, sps, spacingHz, bt, symbols }) {
  const pulse = gfskPulse(sps, bt);
  const n = symbols * sps;
  const peak = (2 * Math.PI * spacingHz) / rate;
  const dphi = new Float64Array((symbols + 2) * sps);
  const phase = new Float64Array(n);
  const prodI = new Float32Array(n);
  const prodQ = new Float32Array(n);
  const sum = new Float64Array(n + 1);
  // The search runs on the audio mixed to the signal and cut to 32 samples a
  // symbol: a step of 1/32 symbol is fine enough, and a trial costs 1/32.
  const decim = Math.max(1, Math.round(sps / 32));
  const nd = Math.floor(n / decim);
  const yI = new Float32Array(nd + 64);
  const yQ = new Float32Array(nd + 64);
  const refI = new Float32Array(nd);
  const refQ = new Float32Array(nd);
  const SPREAD = 12; // trials either side: ±3/8 symbol
  const BLOCK = 8; // decimated samples summed before the frequency trials
  const zI = new Float64Array(Math.ceil(nd / BLOCK));
  const zQ = new Float64Array(Math.ceil(nd / BLOCK));

  function buildPhase(tones) {
    dphi.fill(0);
    for (let i = 0; i < symbols; i++) {
      const at = (i + 1) * sps - sps;
      for (let j = 0; j < 3 * sps; j++) {
        const k = at + j;
        if (k < dphi.length) dphi[k] += peak * tones[i] * pulse[j];
      }
    }
    // The tones before the first and after the last, so the ends do not ring.
    for (let j = 0; j < 2 * sps; j++) {
      dphi[j] += peak * pulse[j + sps] * tones[0];
      dphi[j + symbols * sps] += peak * pulse[j] * tones[symbols - 1];
    }
    let phi = 0;
    for (let i = 0; i < n; i++) {
      phase[i] = phi;
      phi += dphi[i + sps];
    }
  }

  /** The best start (samples) and frequency (Hz) near the waterfall's. */
  function refine(pcm, baseHz, startSample, maxTone) {
    const centreHz = baseHz + (maxTone * spacingHz) / 2;
    const w = (2 * Math.PI * centreHz) / rate;
    const first = startSample - SPREAD * decim;
    const count = nd + 2 * SPREAD;
    for (let d = 0; d < count; d++) {
      let i = 0;
      let q = 0;
      for (let s = 0; s < decim; s++) {
        const at = first + d * decim + s;
        if (at < 0 || at >= pcm.length) continue;
        const a = w * at;
        i += pcm[at] * Math.cos(a);
        q -= pcm[at] * Math.sin(a);
      }
      yI[d] = i;
      yQ[d] = q;
    }
    for (let k = 0; k < nd; k++) {
      const at = k * decim;
      const a = phase[at] + 2 * Math.PI * ((baseHz - centreHz) / rate) * at;
      refI[k] = Math.cos(a);
      refQ[k] = Math.sin(a);
    }
    const blocks = Math.ceil(nd / BLOCK);
    const dfStep = spacingHz / 12;
    const blockS = (BLOCK * decim) / rate;
    let best = -1;
    let bestOff = 0;
    let bestDf = 0;
    for (let off = 0; off <= 2 * SPREAD; off++) {
      zI.fill(0);
      zQ.fill(0);
      for (let k = 0; k < nd; k++) {
        const b = Math.floor(k / BLOCK);
        const yi = yI[k + off];
        const yq = yQ[k + off];
        zI[b] += yi * refI[k] + yq * refQ[k];
        zQ[b] += yq * refI[k] - yi * refQ[k];
      }
      for (let f = -6; f <= 6; f++) {
        const df = f * dfStep;
        const dw = 2 * Math.PI * df * blockS;
        let ci = 0;
        let cq = 0;
        for (let b = 0; b < blocks; b++) {
          const c = Math.cos(dw * b);
          const s = Math.sin(dw * b);
          ci += zI[b] * c + zQ[b] * s;
          cq += zQ[b] * c - zI[b] * s;
        }
        const p = ci * ci + cq * cq;
        if (p > best) {
          best = p;
          bestOff = off;
          bestDf = df;
        }
      }
    }
    return { start: first + bestOff * decim, baseHz: baseHz + bestDf };
  }

  return {
    /**
     * Take one transmission off `pcm`, in place.
     * @param {Float32Array} pcm the audio at `rate`
     * @param {ArrayLike<number>} tones its channel tones
     * @param {number} baseHz tone 0's frequency, as the waterfall has it
     * @param {number} startSample its first sample, as the waterfall has it
     */
    subtract(pcm, tones, baseHz, startSample) {
      buildPhase(tones);
      let maxTone = 0;
      for (let i = 0; i < symbols; i++) if (tones[i] > maxTone) maxTone = tones[i];
      const found = refine(pcm, baseHz, startSample, maxTone);
      const w = (2 * Math.PI * found.baseHz) / rate;
      for (let i = 0; i < n; i++) {
        const at = found.start + i;
        if (at < 0 || at >= pcm.length) {
          prodI[i] = 0;
          prodQ[i] = 0;
          continue;
        }
        const a = w * i + phase[i];
        prodI[i] = pcm[at] * Math.cos(a);
        prodQ[i] = -pcm[at] * Math.sin(a);
      }
      // Twice over one symbol: a triangle, low enough to drop the 2f product
      // and the neighbouring tones, quick enough to follow a fade.
      smooth(prodI, n, sps, sum);
      smooth(prodI, n, sps, sum);
      smooth(prodQ, n, sps, sum);
      smooth(prodQ, n, sps, sum);
      for (let i = 0; i < n; i++) {
        const at = found.start + i;
        if (at < 0 || at >= pcm.length) continue;
        const a = w * i + phase[i];
        pcm[at] -= 2 * (prodI[i] * Math.cos(a) - prodQ[i] * Math.sin(a));
      }
    },
  };
}
