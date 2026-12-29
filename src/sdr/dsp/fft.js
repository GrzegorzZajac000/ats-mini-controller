// App code, first written in the author's webusb_rtlsdr prototype
// (unpublished). TypeScript types became JSDoc.

export class FFT {
  // Use FFT.ofLength(), never `new` directly (upstream enforces this with a
  // private constructor; JS documents it instead).
  constructor(length) {
    this.length = length;
    this.cosTable = new Float32Array(length / 2);
    this.sinTable = new Float32Array(length / 2);
    this.reverseBits = new Uint32Array(length);
    this.window = null;
    this.scratchReal = null;
    this.scratchImag = null;
    // Coherent gain (sum of window coefficients). A full-scale complex tone
    // produces a peak bin of magnitude `coherentGain`, so dividing by it yields
    // dBFS where 0 dB = full scale — independent of FFT size and window.
    this.coherentGain = length;

    this.initTables();
  }

  static ofLength(minLength) {
    let length = 1;

    while (length < minLength) {
      length *= 2;
    }

    return new FFT(length);
  }

  initTables() {
    const n = this.length;

    for (let i = 0; i < n / 2; i++) {
      const angle = (-2 * Math.PI * i) / n;
      this.cosTable[i] = Math.cos(angle);
      this.sinTable[i] = Math.sin(angle);
    }

    const bits = Math.log2(n);

    for (let i = 0; i < n; i++) {
      let reversed = 0;
      let x = i;

      for (let j = 0; j < bits; j++) {
        reversed = (reversed << 1) | (x & 1);
        x >>= 1;
      }

      this.reverseBits[i] = reversed;
    }
  }

  setWindow(windowFn) {
    this.window = new Float32Array(this.length);
    let sum = 0;

    for (let i = 0; i < this.length; i++) {
      const w = windowFn(i, this.length);
      this.window[i] = w;
      sum += w;
    }

    this.coherentGain = sum > 0 ? sum : this.length;
  }

  clearWindow() {
    this.window = null;
    this.coherentGain = this.length;
  }

  transform(realIn, imagIn, realOut, imagOut) {
    const n = this.length;

    // The bit-reversal stage scatters realOut[j] = realIn[i]; if the caller
    // passes the same array for input and output, entries get overwritten
    // before being read. Copy into scratch first when the buffers alias.
    let srcReal = realIn;
    let srcImag = imagIn;

    if (realIn === realOut || imagIn === imagOut) {
      if (!this.scratchReal || this.scratchReal.length !== n) {
        this.scratchReal = new Float32Array(n);
        this.scratchImag = new Float32Array(n);
      }

      const scratchReal = this.scratchReal;
      const scratchImag = this.scratchImag;
      scratchReal.set(realIn);
      scratchImag.set(imagIn);
      srcReal = scratchReal;
      srcImag = scratchImag;
    }

    for (let i = 0; i < n; i++) {
      const j = this.reverseBits[i];

      if (this.window) {
        realOut[j] = srcReal[i] * this.window[i];
        imagOut[j] = srcImag[i] * this.window[i];
      } else {
        realOut[j] = srcReal[i];
        imagOut[j] = srcImag[i];
      }
    }

    for (let size = 2; size <= n; size *= 2) {
      const halfSize = size / 2;
      const step = n / size;

      for (let i = 0; i < n; i += size) {
        let k = 0;

        for (let j = i; j < i + halfSize; j++) {
          const evenReal = realOut[j];
          const evenImag = imagOut[j];

          const oddReal = realOut[j + halfSize] * this.cosTable[k] -
            imagOut[j + halfSize] * this.sinTable[k];
          const oddImag = realOut[j + halfSize] * this.sinTable[k] +
            imagOut[j + halfSize] * this.cosTable[k];

          realOut[j] = evenReal + oddReal;
          imagOut[j] = evenImag + oddImag;
          realOut[j + halfSize] = evenReal - oddReal;
          imagOut[j + halfSize] = evenImag - oddImag;

          k += step;
        }
      }
    }
  }

  inverse(realIn, imagIn, realOut, imagOut) {
    const n = this.length;

    // Same aliasing guard as transform(): the bit-reversal scatter would
    // otherwise overwrite entries before reading them for in-place calls.
    let srcReal = realIn;
    let srcImag = imagIn;

    if (realIn === realOut || imagIn === imagOut) {
      if (!this.scratchReal || this.scratchReal.length !== n) {
        this.scratchReal = new Float32Array(n);
        this.scratchImag = new Float32Array(n);
      }

      const scratchReal = this.scratchReal;
      const scratchImag = this.scratchImag;
      scratchReal.set(realIn);
      scratchImag.set(imagIn);
      srcReal = scratchReal;
      srcImag = scratchImag;
    }

    for (let i = 0; i < n; i++) {
      const j = this.reverseBits[i];
      realOut[j] = srcReal[i];
      imagOut[j] = -srcImag[i];
    }

    for (let size = 2; size <= n; size *= 2) {
      const halfSize = size / 2;
      const step = n / size;

      for (let i = 0; i < n; i += size) {
        let k = 0;

        for (let j = i; j < i + halfSize; j++) {
          const evenReal = realOut[j];
          const evenImag = imagOut[j];

          const oddReal = realOut[j + halfSize] * this.cosTable[k] -
            imagOut[j + halfSize] * this.sinTable[k];
          const oddImag = realOut[j + halfSize] * this.sinTable[k] +
            imagOut[j + halfSize] * this.cosTable[k];

          realOut[j] = evenReal + oddReal;
          imagOut[j] = evenImag + oddImag;
          realOut[j + halfSize] = evenReal - oddReal;
          imagOut[j + halfSize] = evenImag - oddImag;

          k += step;
        }
      }
    }

    const scale = 1 / n;

    for (let i = 0; i < n; i++) {
      realOut[i] *= scale;
      imagOut[i] = -imagOut[i] * scale;
    }
  }

  getMagnitude(real, imag, output) {
    const n = this.length;

    for (let i = 0; i < n; i++) {
      output[i] = Math.sqrt(real[i] * real[i] + imag[i] * imag[i]);
    }
  }

  getMagnitudeDb(real, imag, output) {
    const n = this.length;
    // Normalize to dBFS: 0 dB = a full-scale (unit-amplitude) tone. Without
    // this the bin power grows with FFT size (~+12 dB per size doubling),
    // pushing real signals tens of dB above 0 so any fixed display range
    // saturates. The -120 dB floor keeps empty bins finite.
    const invGain2 = 1 / (this.coherentGain * this.coherentGain);

    for (let i = 0; i < n; i++) {
      const mag = real[i] * real[i] + imag[i] * imag[i];
      output[i] = 10 * Math.log10(mag * invGain2 + 1e-12);
    }
  }

  getPower(real, imag, output) {
    const n = this.length;

    for (let i = 0; i < n; i++) {
      output[i] = real[i] * real[i] + imag[i] * imag[i];
    }
  }

  shiftToCenter(data) {
    const n = this.length;
    const half = n / 2;

    for (let i = 0; i < half; i++) {
      const temp = data[i];
      data[i] = data[i + half];
      data[i + half] = temp;
    }
  }
}
