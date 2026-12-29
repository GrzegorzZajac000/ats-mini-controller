// App code (not a port). The CPU budget with the full parse: the adsb decoder at 2.4 MS/s, 100 msg/s
// of DF 17 identification / position / velocity, DF 11, DF 4 / 5 and
// DF 20 / 21 Comm-B (BDS 2,0 / 4,0 / 6,0) from the builders over ten
// aircraft, a receiver locator set: CPR, Comm-B inference, alerts, the
// country lookup and the views all run. ≤ 0.6× of one NFM VfoChannel.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDecoder } from '@/sdr/decoders/adsb/decoder.js';
import { resetBlocks } from '@/sdr/decoders/adsb/blocks.js';
import { adsbAirbornePosition, adsbIdent, adsbVelocity, commB, df11, df4, df5 } from './helpers/decoderFrames.js';
import { adsbMagnitude, feed } from './helpers/adsbTestSignal.js';
import { bestRatio, nfmBaseline } from './helpers/decoderBudget.js';

let spies;
beforeEach(() => { spies = ['log', 'info', 'warn', 'error', 'debug'].map(k => vi.spyOn(console, k)); });
afterEach(() => {
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  resetBlocks();
});

const blocks = JSON.parse(readFileSync(join(process.cwd(), 'public/data/icao/v1/blocks.json'), 'utf8'));
const fetchJson = async url => (url.includes('icao') ? blocks : Promise.reject(new Error('offline')));

function traffic() {
  const out = [];
  for (let a = 0; a < 10; a++) {
    const icao = 0x488000 + a * 0x111;
    const lat = 52 + a * 0.05;
    const lon = 20.5 + a * 0.07;
    out.push(
      df11({ icao }),
      adsbIdent({ icao, call: `LOT${a}0` }),
      adsbAirbornePosition({ icao, lat, lon, altFt: 30_000, odd: false }),
      adsbAirbornePosition({ icao, lat, lon: lon + 0.001, altFt: 30_000, odd: true }),
      adsbVelocity({ icao, gsKn: 450, trackDeg: 80, vrFpm: 0 }),
      df4({ icao, altFt: 30_000 }),
      df5({ icao, squawk: a === 3 ? '7700' : '2000' }),
      commB(0x60, { headingDeg: 82, iasKn: 280, mach: 0.78, baroRateFpm: 0, ivvFpm: 0 }, { icao, altFt: 30_000 }),
      commB(0x20, { call: `LOT${a}0` }, { icao, df: 21, squawk: '2000' }),
      commB(0x40, { mcpFt: 32_000, fmsFt: 32_000, baroMb: 1013.2 }, { icao, altFt: 30_000 }),
    );
  }
  // Each aircraft's frames in its own 10-frame run keeps DF 11 first.
  return out.map((hex, i) => ({ hex, atUs: 1000 + i * 9_900 + (i % 3) * 0.2 }));
}

describe('full parse: adsb at 2.4 MS/s, 100 msg/s', () => {
  it('decodes the mix and costs at most 0.6× of one NFM VfoChannel', async () => {
    const fs = 2_400_000;
    const mag = adsbMagnitude({ fs, seconds: 1, frames: traffic(), snrDb: 20, seed: 4 });
    let d = createDecoder({ rateHz: fs, settings: { receiverGrid: 'KO02' }, fetchJson });
    feed(d, mag, fs);
    await new Promise(r => setTimeout(r, 0));
    const view = d.snapshot();
    expect(d.stats().messages).toBeGreaterThanOrEqual(95);
    expect(view.table.rows).toHaveLength(10);
    const cells = view.table.rows.map(r => r.cells);
    expect(cells.filter(c => c.selAltFt === 32_000).length).toBeGreaterThanOrEqual(9);
    expect(cells.filter(c => c.ias === 280).length).toBeGreaterThanOrEqual(9);
    expect(view.map.points.length).toBeGreaterThanOrEqual(9);
    expect(view.list.rows.map(r => r.alert)).toEqual(['sq7700']);
    const run = () => {
      d = createDecoder({ rateHz: fs, settings: { receiverGrid: 'KO02' }, fetchJson });
      feed(d, mag, fs);
      d.snapshot();
    };
    const ratio = bestRatio(run, nfmBaseline({ rate: fs }));
    process.stdout.write(`adsb full parse: ${ratio.toFixed(3)}×\n`);
    expect(ratio).toBeLessThanOrEqual(0.6);
  }, 60_000);
});
