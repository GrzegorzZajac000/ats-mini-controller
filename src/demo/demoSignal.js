// What the simulated radio "receives". Invented: a channel has a carrier or
// not by a hash of its frequency, so the scanner and Seek find the same
// stations every time and no real station is named or implied.

const NOISE_RSSI = 5;

// Certain to be there: the frequency the demo starts on and its memory slots.
const STRONG = new Map([
  [100600000, 52], [94200000, 46], [999000, 49], [6070000, 41], [9580000, 47], [15300000, 38],
]);

function hash(n) {
  let h = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return (h ^ (h >>> 15)) >>> 0;
}

// Channel spacing, how far off the carrier still counts, share of channels in use (%).
function plan(hz, group) {
  if (group === 'FM') return { grid: 100000, reach: 50000, share: 14 };
  if (hz < 1710000) return { grid: 9000, reach: 2000, share: 35 };
  return { grid: 5000, reach: 2000, share: 24 };
}

/**
 * @param {number} hz tuned frequency
 * @param {'FM'|'AM'|'SSB'} group
 * @param {number} seconds demo clock, for slow fading
 * @param {number} [heardHz] a frequency that has a station whatever the hash says
 * @returns {{ rssi: number, snr: number }}
 */
export function demoSignal(hz, group, seconds, heardHz = 0) {
  const { grid, reach, share } = plan(hz, group);
  const channel = Math.round(hz / grid) * grid;
  const strongHz = [...STRONG.keys()].find(s => Math.abs(s - hz) <= reach);
  const seed = hash(channel / 1000);
  const peak = strongHz ? STRONG.get(strongHz)
    : heardHz && Math.abs(heardHz - hz) <= reach ? 40
    : Math.abs(channel - hz) <= reach && seed % 100 < share ? 18 + ((seed >>> 8) % 28) : 0;
  if (!peak) return { rssi: NOISE_RSSI + (hash(Math.floor(seconds) + channel / 1000) % 4), snr: 0 };
  // FM is steady; anything below fades a few dB over tens of seconds.
  const depth = group === 'FM' ? 1 : 4;
  const rssi = Math.round(peak + depth * Math.sin(seconds / 6 + (seed % 7)));
  return { rssi, snr: Math.max(1, Math.round((rssi - NOISE_RSSI) * 0.55)) };
}
