// App code (not a port).
// e-CzasPL on the 225 kHz carrier, from GUM's "struktura ramki, przesyłane dane
// i ich przeznaczenie" v. 1.0 and the observations at pa3fwm.nl/signals/poland225kHz:
// 50 bit/s phase modulation, a 1 the unmodulated carrier and a 0 the carrier
// retarded by 45°, the time bits most significant first. Neither document gives
// the CRC-8 or Reed-Solomon parameters, so the check bytes are not used: a frame
// counts only when the next one agrees with the time that passed between them.
const RATE = 2000;
const TICK = 5; // 400 ticks/s, 8 a bit
const BIT_TICKS = 8;
const PLL_KP = 0.0021;
const PLL_KI = 2.25e-6;
const FLL_BLOCK = 500;
const FLL_DEADBAND = 0.003; // rad/sample
const RING = 4096;
const RING_MASK = RING - 1;
const MIN_CORRELATION = 0.7;

const bitsOf = (byte, n = 8) => Array.from({ length: n }, (_, i) => (byte >> (n - 1 - i)) & 1);
// 0x680C start sequence, 0x5555 synchronisation, 0x60 frame marker, 0b101.
const TEMPLATE_BITS = [...bitsOf(0x68), ...bitsOf(0x0c), ...bitsOf(0x55), ...bitsOf(0x55), ...bitsOf(0x60), ...bitsOf(0b101, 3)];
const TEMPLATE_LEN = TEMPLATE_BITS.length * BIT_TICKS;
const TAIL_BITS = 37 + 24 + 8;
const SCRAMBLER = 0x0A47554D2B;
const EPOCH_MS = Date.UTC(2000, 0, 1);
const SLOT_MS = 3000;
const AGREE_MS = 1000;
const MAX_ELAPSED_MS = 300_000;

export function createEczas({ onTime }) {
  let theta = 0;
  let omega = 0;
  let prevRe = 0;
  let prevIm = 0;
  let accRe = 0;
  let accIm = 0;
  let fllCount = 0;
  let tickAcc = 0;
  let tickCount = 0;
  const ring = new Float32Array(RING);
  let n = 0;
  let waitUntil = 0; // the tick that closes the frame being read
  let frameAt = 0; // its last template tick
  let peak = null;
  let last = null;

  function correlate() {
    let mean = 0;
    for (let k = 0; k < TEMPLATE_LEN; k++) mean += ring[(n - k) & RING_MASK];
    mean /= TEMPLATE_LEN;
    let corr = 0;
    let energy = 0;
    let highSum = 0;
    let highCount = 0;
    let lowSum = 0;
    for (let t = 0; t < TEMPLATE_LEN; t++) {
      const v = ring[(n - TEMPLATE_LEN + 1 + t) & RING_MASK] - mean;
      const bit = TEMPLATE_BITS[(t / BIT_TICKS) | 0];
      corr += bit ? v : -v;
      energy += v * v;
      if (bit) { highSum += v; highCount += 1; } else { lowSum += v; }
    }
    const rho = energy > 0 ? corr / Math.sqrt(energy * TEMPLATE_LEN) : 0;
    const mid = mean + (highSum / highCount + lowSum / (TEMPLATE_LEN - highCount)) / 2;
    return { rho, mid };
  }

  function readFrame(mid, timeOf) {
    const bits = [];
    for (let k = 0; k < 37; k++) {
      let sum = 0;
      for (let t = 2; t < BIT_TICKS - 2; t++) sum += ring[(frameAt + 1 + k * BIT_TICKS + t) & RING_MASK];
      bits.push(sum / (BIT_TICKS - 4) > mid ? 1 : 0);
    }
    const unscrambled = bits.map((b, i) => b ^ (Math.floor(SCRAMBLER / 2 ** (36 - i)) % 2));
    let slots = 0;
    for (let k = 0; k < 30; k++) slots = slots * 2 + unscrambled[k];
    const utcMs = EPOCH_MS + slots * SLOT_MS;
    const zoneH = unscrambled[30] + 2 * unscrambled[31];
    // The time enters the receiver 25 bits (0.5 s) after the 12-byte frame begins.
    const firstBitTick = frameAt - TEMPLATE_LEN + 1 + 16 * BIT_TICKS;
    const refAtMs = timeOf(firstBitTick) + 500;
    if (last && Math.abs(((utcMs - last.utcMs) - (refAtMs - last.refAtMs))) <= AGREE_MS && refAtMs - last.refAtMs <= MAX_ELAPSED_MS && refAtMs > last.refAtMs) {
      onTime({ utcMs, refAtMs, zoneH, leapSoon: unscrambled[32] === 1, dstSoon: unscrambled[34] === 1 });
    }
    last = { utcMs, refAtMs };
  }

  function tick(timeOf) {
    n += 1;
    if (waitUntil !== 0) {
      if (n >= waitUntil) {
        readFrame(peak.mid, timeOf);
        waitUntil = 0;
        peak = null;
      }
      return;
    }
    if (n < TEMPLATE_LEN) return;
    const { rho, mid } = correlate();
    if (rho >= MIN_CORRELATION && (!peak || rho > peak.rho)) peak = { rho, mid, at: n };
    if (peak && n - peak.at >= BIT_TICKS) {
      frameAt = peak.at;
      waitUntil = peak.at + TAIL_BITS * BIT_TICKS + BIT_TICKS;
    }
  }

  return {
    process(I, Q, t0, msPer) {
      for (let i = 0; i < I.length; i++) {
        const cos = Math.cos(theta);
        const sin = Math.sin(theta);
        const re = I[i] * cos + Q[i] * sin;
        const im = Q[i] * cos - I[i] * sin;
        const err = Math.atan2(im, re);
        theta += omega + PLL_KP * err;
        omega += PLL_KI * err;
        if (theta > Math.PI) theta -= 2 * Math.PI;
        else if (theta < -Math.PI) theta += 2 * Math.PI;
        accRe += re * prevRe + im * prevIm;
        accIm += im * prevRe - re * prevIm;
        prevRe = re;
        prevIm = im;
        if (++fllCount >= FLL_BLOCK) {
          const residual = Math.atan2(accIm, accRe);
          if (Math.abs(residual) > FLL_DEADBAND) omega += residual;
          accRe = accIm = 0;
          fllCount = 0;
        }
        tickAcc += err;
        if (++tickCount === TICK) {
          ring[(n + 1) & RING_MASK] = tickAcc / TICK;
          tickAcc = 0;
          tickCount = 0;
          const nowMs = t0 + i * msPer;
          const atTick = n + 1;
          tick(k => nowMs - ((atTick - k) * TICK * 1000) / RATE);
        }
      }
    },
    reset() {
      theta = omega = prevRe = prevIm = accRe = accIm = 0;
      fllCount = tickAcc = tickCount = 0;
      ring.fill(0);
      n = 0;
      waitUntil = 0;
      peak = null;
      last = null;
    },
  };
}
