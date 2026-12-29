/* Contract: the tune keypad's quick bands are data. Each chip
 * tunes the active VFO to its band's anchor with the band's mode, width and
 * step, and every value must be one the receiver's own tables offer (a width
 * the Bandwidth select does not list would show as "(custom)", a step the
 * Step select does not list would show nothing). The ranges below are written
 * here from the band plans (IARU Region 1 VHF/UHF, the ITU marine VHF channel
 * table, the PMR446 and SRD allocations), not read from the module, so a
 * slipped digit in the data cannot agree with itself. ADS-B 1090 stays out
 * until the decoders land. */
import { describe, expect, it } from 'vitest';
import { QUICK_BANDS } from '@/sdr/quickBands';
import { BANDWIDTH_OPTIONS, STEP_OPTIONS_HZ, VFO_MODE_MORE, VFO_MODE_ORDER } from '@/sdr/tuning';
import de from '@/i18n/messages/de/SdrTuneSheet.json';
import en from '@/i18n/messages/en/SdrTuneSheet.json';
import it_ from '@/i18n/messages/it/SdrTuneSheet.json';
import pl from '@/i18n/messages/pl/SdrTuneSheet.json';

const MHZ = 1e6;
// [from, to] in Hz, both ends inside the band.
const RANGES = {
  fm: [88 * MHZ, 108 * MHZ], // broadcast FM, as the label says
  air: [118 * MHZ, 137 * MHZ], // aeronautical VHF (AM), as the label says
  twoMetre: [144 * MHZ, 146 * MHZ], // Region 1 2 m
  marine: [156 * MHZ, 162.025 * MHZ], // ITU marine VHF channels
  pmr: [446 * MHZ, 446.2 * MHZ], // PMR446 (16 analog channels)
  seventyCm: [430 * MHZ, 440 * MHZ], // Region 1 70 cm
  ism: [433.05 * MHZ, 434.79 * MHZ], // the 433 MHz ISM / SRD band
};

// The anchors: the frequency each chip lands on, its mode.
const ANCHORS = {
  fm: [100_000_000, 'wfm'],
  air: [121_500_000, 'am'], // the emergency frequency
  twoMetre: [145_500_000, 'nfm'], // the Region 1 FM calling frequency
  marine: [156_800_000, 'nfm'], // channel 16
  pmr: [446_006_250, 'nfm'], // channel 1
  seventyCm: [433_500_000, 'nfm'], // the Region 1 FM calling frequency
  ism: [433_920_000, 'nfm'], // the band's centre, where the sensors sit
};

const MODES = new Set([...VFO_MODE_ORDER, ...VFO_MODE_MORE]);

describe('QUICK_BANDS', () => {
  it('lists the seven bands in the design order, without ADS-B 1090', () => {
    expect(QUICK_BANDS.map(band => band.id)).toEqual(['fm', 'air', 'twoMetre', 'marine', 'pmr', 'seventyCm', 'ism']);
    expect(QUICK_BANDS.some(band => band.freqHz === 1_090_000_000)).toBe(false);
    expect(Object.isFrozen(QUICK_BANDS)).toBe(true);
    for (const band of QUICK_BANDS) expect(Object.isFrozen(band), band.id).toBe(true);
  });

  it.each(QUICK_BANDS.map(band => [band.id, band]))('%s: the anchor lies inside its band, in a known mode', (id, band) => {
    const [from, to] = RANGES[id];
    expect(band.freqHz).toBeGreaterThanOrEqual(from);
    expect(band.freqHz).toBeLessThanOrEqual(to);
    expect(Number.isInteger(band.freqHz)).toBe(true);
    expect([band.freqHz, band.mode]).toEqual(ANCHORS[id]);
    expect(MODES.has(band.mode)).toBe(true);
  });

  it.each(QUICK_BANDS.map(band => [band.id, band]))('%s: the width is one of its mode\'s presets, the step one of the Step select\'s', (id, band) => {
    expect(BANDWIDTH_OPTIONS[band.mode].optionsHz).toContain(band.bandwidthHz);
    expect(STEP_OPTIONS_HZ).toContain(band.stepHz);
  });

  // A step snap rounds to multiples of the step from 0 Hz: an anchor off that
  // grid would move at the first wheel notch or tap. The airband's 8.33 kHz
  // step is stored as 8330 Hz, a grid no 25 kHz channel lies on: it is the
  // one exception, and it moves by under 1.5 kHz, inside an AM passband.
  it.each(QUICK_BANDS.filter(band => band.id !== 'air').map(band => [band.id, band]))('%s: the anchor sits on its step grid', (id, band) => {
    expect(band.freqHz % band.stepHz).toBe(0);
  });

  it('the 2 m chip is 145.500 MHz NFM, 12.5 kHz wide, 12.5 kHz steps', () => {
    expect(QUICK_BANDS.find(band => band.id === 'twoMetre')).toEqual({
      id: 'twoMetre', freqHz: 145_500_000, mode: 'nfm', bandwidthHz: 12_500, stepHz: 12_500,
    });
  });

  it('the airband chip steps by 8.33 kHz', () => {
    expect(QUICK_BANDS.find(band => band.id === 'air').stepHz).toBe(8330);
  });

  it('labels whose words name a range hold an anchor inside it; every band has a label in all four locales', () => {
    for (const band of QUICK_BANDS) {
      for (const [locale, messages] of Object.entries({ en, pl, de, it: it_ })) {
        expect(typeof messages.bands[band.id], `${locale} bands.${band.id}`).toBe('string');
        expect(messages.bands[band.id].length, `${locale} bands.${band.id}`).toBeGreaterThan(0);
      }
      const range = /(\d+)–(\d+)/.exec(en.bands[band.id]);
      if (range) {
        expect(band.freqHz, en.bands[band.id]).toBeGreaterThanOrEqual(Number(range[1]) * MHZ);
        expect(band.freqHz, en.bands[band.id]).toBeLessThanOrEqual(Number(range[2]) * MHZ);
      }
    }
    // "ISM 433": the anchor is in the 433 MHz band.
    expect(Math.floor(QUICK_BANDS.find(band => band.id === 'ism').freqHz / MHZ)).toBe(433);
  });
});
