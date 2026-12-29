// App code (not a port). Basic support for the RTL-SDR Blog V4L:
// identity from its exact USB strings and the R820T-alike its
// R828S answers as, its own flag (never the V4's), and capabilities with the
// tuner path only (HF not yet supported, said, not hidden).
import { describe, expect, it } from 'vitest';
import { BLOG_V4L_TUNER_NAME, isBlogV4LiteStrings, isBlogV4Strings } from '@/sdr/tuner/blogV4.js';
import { validateCapabilities } from '@/sdr/sources/capabilities.js';
import {
  RTLSDR_STATIC_CAPABILITIES, hfOptionsFor, isV4Device, isV4LiteDevice, rtlsdrCapabilities,
} from '@/sdr/sources/rtlsdr/rtlsdrCapabilities.js';
import { describeDevice, pairedEntry, tunerLabelFor } from '@/sdr/sources/rtlsdr/rtlsdrIdentity.js';
import { canCentreOn, directMethodFor, hfRuleSettings } from '@/sdr/sources/rtlsdr/rtlsdrPaths.js';
import { MAX_TUNE_HZ } from '@/sdr/tuning';

const strings = (manufacturerName, productName) => ({ manufacturerName, productName });
const USB_V4L = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: '4', manufacturerName: 'RTLSDRBlog', productName: 'Blog V4L' });
const USB_V4 = Object.freeze({ ...USB_V4L, productName: 'Blog V4' });
const V4L_INFO = Object.freeze({ label: 'Blog V4L', manufacturer: 'RTLSDRBlog', tuner: 'R828S' });
const V4_INFO = Object.freeze({ label: 'Blog V4', manufacturer: 'RTLSDRBlog', tuner: 'R828D' });

describe('the Blog V4L identity', () => {
  it('matches the exact V4L strings only, and never the V4 check', () => {
    expect(isBlogV4LiteStrings(strings('RTLSDRBlog', 'Blog V4L'))).toBe(true);
    expect(isBlogV4LiteStrings(strings(' RTLSDRBlog ', ' Blog V4L '))).toBe(true);
    for (const [maker, product] of [
      ['RTLSDRBlog', 'Blog V4'], ['RTLSDRBlog', 'blog v4l'], ['RTLSDRBlog', 'Blog V4L2'], ['rtlsdrblog', 'Blog V4L'],
      ['Realtek', 'Blog V4L'], ['Nooelec', 'NESDR SMArt v4'], [null, null], ['', ''],
    ]) expect(isBlogV4LiteStrings(strings(maker, product)), `${maker} ${product}`).toBe(false);
    // Each check is exact: neither string set is the other's.
    expect(isBlogV4Strings(strings('RTLSDRBlog', 'Blog V4L'))).toBe(false);
    expect(isBlogV4Strings(strings('RTLSDRBlog', 'Blog V4'))).toBe(true);
  });

  it('names the R820T-alike the probe finds R828S on a V4L, and leaves every other stick\'s tuner as probed', () => {
    expect(BLOG_V4L_TUNER_NAME).toBe('R828S');
    expect(tunerLabelFor(USB_V4L, 'R820T')).toBe('R828S');
    expect(tunerLabelFor(USB_V4L, 'R828D')).toBe('R828D');
    expect(tunerLabelFor(USB_V4L, null)).toBeNull();
    expect(tunerLabelFor(USB_V4, 'R820T')).toBe('R820T');
    expect(tunerLabelFor({ ...USB_V4L, manufacturerName: 'Realtek', productName: 'RTL2838UHIDIR' }, 'R820T')).toBe('R820T');
    expect(describeDevice(USB_V4L, { tuner: 'R820T' })).toMatchObject({ label: 'Blog V4L', tuner: 'R828S' });
    expect(pairedEntry(USB_V4L, 'R820T').tuner).toBe('R828S');
  });

  it('is its own flag: a V4L is never isV4Device, a V4 never isV4LiteDevice', () => {
    expect(isV4LiteDevice(V4L_INFO)).toBe(true);
    expect(isV4Device(V4L_INFO)).toBe(false);
    expect(isV4LiteDevice(V4_INFO)).toBe(false);
    expect(isV4Device(V4_INFO)).toBe(true);
    // Before start the strings are all there is.
    expect(isV4LiteDevice({ ...V4L_INFO, tuner: null })).toBe(true);
    // Another tuner behind the V4L strings is not the board we know.
    expect(isV4LiteDevice({ ...V4L_INFO, tuner: 'R828D' })).toBe(false);
    expect(isV4LiteDevice({ ...V4L_INFO, tuner: 'R820T' })).toBe(false);
    expect(isV4LiteDevice({ label: 'RTL2838UHIDIR', manufacturer: 'Realtek', tuner: 'R820T' })).toBe(false);
    expect(isV4LiteDevice(null)).toBe(false);
  });
});

describe('the Blog V4L capabilities (basic support)', () => {
  it('reach only the tuner path from 24 MHz, whatever HF mode is stored, and say HF is not there yet', () => {
    for (const hfMode of ['auto', 'directI', 'directQ', 'converter', 'off']) {
      const caps = rtlsdrCapabilities(V4L_INFO, { hfMode, converterOffsetMhz: 0 });
      expect(() => validateCapabilities(caps)).not.toThrow();
      expect(caps.ranges, hfMode).toEqual([{ fromHz: 24_000_000, toHz: MAX_TUNE_HZ }]);
      expect(caps.hf).toEqual({ options: ['off'], upconverterHz: null, unavailable: 'notYet' });
      expect(caps).toMatchObject({ label: 'Blog V4L', chip: 'R828S', tunable: true, tcxo: true, biasT: { forced: null } });
    }
    expect(hfOptionsFor(false, true)).toEqual(['off']);
  });

  it('every HF rule sees the path off: no direct sampling, nothing below the floor (an external converter still shifts)', () => {
    for (const hfMode of ['auto', 'directI', 'directQ']) {
      const rules = hfRuleSettings({ hfMode, converterOffsetMhz: 0 }, true);
      expect(directMethodFor(rules, 7_100_000, false)).toBe('off');
      expect(canCentreOn(rules, 7_100_000, false)).toBe(false);
      expect(canCentreOn(rules, 145_000_000, false)).toBe(true);
    }
    // A downconverter (+100 MHz): 24 MHz on the stick is 124 MHz on the antenna.
    const ranges = rtlsdrCapabilities(V4L_INFO, { hfMode: 'auto', converterOffsetMhz: 100 }).ranges;
    expect(ranges).toEqual([{ fromHz: 124_000_000, toHz: MAX_TUNE_HZ }]);
  });

  it('leave the V4 and the classic sticks as they were', () => {
    expect(rtlsdrCapabilities(V4_INFO, { hfMode: 'auto' }).hf).toEqual({ options: ['auto', 'converter', 'off'], upconverterHz: 28_800_000 });
    expect(RTLSDR_STATIC_CAPABILITIES.hf).toEqual({ options: ['auto', 'directI', 'directQ', 'converter', 'off'], upconverterHz: null });
    expect(RTLSDR_STATIC_CAPABILITIES.tcxo).toBe(false);
    const classic = rtlsdrCapabilities({ label: 'RTL2838UHIDIR', manufacturer: 'Realtek', tuner: 'R820T' }, { hfMode: 'auto' });
    expect(classic.ranges[0]).toEqual({ fromHz: 0, toHz: 23_999_999, path: 'directQ' });
  });
});
