// App code, first written in the author's webusb_rtlsdr prototype
// (unpublished). TypeScript types became JSDoc.

export const rectangular = () => 1;

export const hamming = (i, n) => {
  return 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1));
};

export const hann = (i, n) => {
  return 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
};

export const blackman = (i, n) => {
  const a0 = 0.42;
  const a1 = 0.5;
  const a2 = 0.08;
  const t = (2 * Math.PI * i) / (n - 1);
  return a0 - a1 * Math.cos(t) + a2 * Math.cos(2 * t);
};

export const blackmanHarris = (i, n) => {
  const a0 = 0.35875;
  const a1 = 0.48829;
  const a2 = 0.14128;
  const a3 = 0.01168;
  const t = (2 * Math.PI * i) / (n - 1);
  return a0 - a1 * Math.cos(t) + a2 * Math.cos(2 * t) - a3 * Math.cos(3 * t);
};

export const flattop = (i, n) => {
  const a0 = 0.21557895;
  const a1 = 0.41663158;
  const a2 = 0.277263158;
  const a3 = 0.083578947;
  const a4 = 0.006947368;
  const t = (2 * Math.PI * i) / (n - 1);
  return a0 - a1 * Math.cos(t) + a2 * Math.cos(2 * t) - a3 * Math.cos(3 * t) + a4 * Math.cos(4 * t);
};

export const gaussian = sigma => {
  return (i, n) => {
    const center = (n - 1) / 2;
    const x = (i - center) / (sigma * center);
    return Math.exp(-0.5 * x * x);
  };
};

export const kaiser = beta => {
  const bessel = x => {
    let sum = 1;
    let term = 1;

    for (let k = 1; k <= 20; k++) {
      term *= (x * x) / (4 * k * k);
      sum += term;

      if (term < 1e-10) {
        break;
      }
    }

    return sum;
  };

  const denominator = bessel(beta);

  return (i, n) => {
    const t = 2 * i / (n - 1) - 1;
    const arg = beta * Math.sqrt(1 - t * t);
    return bessel(arg) / denominator;
  };
};
