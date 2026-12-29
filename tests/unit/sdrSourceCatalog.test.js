// App code (not a port). The driver catalog: light data and one
// import() closure per driver. With the RTL stick as its only USB driver,
// the picker's filters are exactly today's USB_DEVICE_FILTERS, a granted
// device of those ids is the RTL driver's, and load() brings the adapter.
// The catalog itself reaches nothing of the driver statically (the boundary
// pin, tests/unit/sdrDriverBoundary.test.js, walks it as a generic root).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DRIVERS, driverById, driverForUsb, usbFilters } from '@/sdr/sources/catalog.js';
import { validateCapabilities } from '@/sdr/sources/capabilities.js';
import { RTLSDR_STATIC_CAPABILITIES, rtlsdrCapabilities } from '@/sdr/sources/rtlsdr/rtlsdrCapabilities.js';
import { USB_DEVICE_FILTERS } from '@/sdr/usb/constants.js';
import { IQFILE_STATIC_CAPABILITIES, iqFileCapabilities } from '@/sdr/sources/file/iqFileCapabilities.js';

const strip = source => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

describe('the driver catalog', () => {
  it('has the RTL stick and the IQ file, frozen, with their static capabilities', () => {
    expect(DRIVERS.map(d => d.id)).toEqual(['rtlsdr', 'iqfile']);
    expect(Object.isFrozen(DRIVERS)).toBe(true);
    const rtl = driverById('rtlsdr');
    expect(Object.isFrozen(rtl)).toBe(true);
    expect(rtl).toMatchObject({ id: 'rtlsdr', transport: 'webusb' });
    expect(rtl.staticCapabilities).toBe(RTLSDR_STATIC_CAPABILITIES);
    expect(validateCapabilities(rtl.staticCapabilities).driverId).toBe(rtl.id);
    const file = driverById('iqfile');
    expect(Object.isFrozen(file)).toBe(true);
    expect(file).toMatchObject({ id: 'iqfile', transport: 'file', usbFilters: [], worksWith: [], worksWithBasic: [] });
    expect(file.staticCapabilities).toBe(IQFILE_STATIC_CAPABILITIES);
    expect(validateCapabilities(file.staticCapabilities).driverId).toBe(file.id);
    expect(file.preStart).toBeUndefined();
    // Nothing a recording opens is tunable beyond its band, so the recent
    // tunes' cap (the largest static maxTuneHz) stays the stick's.
    expect(file.staticCapabilities.maxTuneHz).toBe(0);
    expect(driverById('hackrf')).toBeNull();
    expect(driverById(undefined)).toBeNull();
  });

  it('the picker\'s filters are the union of the USB drivers\' ids: today exactly USB_DEVICE_FILTERS', () => {
    expect(usbFilters()).toEqual(USB_DEVICE_FILTERS);
    expect(usbFilters()).toBe(usbFilters());
    expect(Object.isFrozen(usbFilters())).toBe(true);
  });

  it('a granted USB device belongs to the driver whose filter matches its vid:pid, or to none', () => {
    expect(driverForUsb({ vendorId: 0x0bda, productId: 0x2838 })?.id).toBe('rtlsdr');
    expect(driverForUsb({ vendorId: 0x0bda, productId: 0x2832, serialNumber: 'x' })?.id).toBe('rtlsdr');
    expect(driverForUsb({ vendorId: 0x0bda, productId: 0x1234 })).toBeNull();
    expect(driverForUsb({ vendorId: 0x1d50, productId: 0x6089 })).toBeNull(); // a HackRF One: no driver yet
    expect(driverForUsb(null)).toBeNull();
    // The file driver claims no USB device, whatever it is.
    for (const id of [[0x0bda, 0x2838], [0x1d50, 0x6089], [0, 0]]) {
      expect(driverForUsb({ vendorId: id[0], productId: id[1] })?.id).not.toBe('iqfile');
    }
  });

  it('names the receivers it works with for the connect card, proper nouns in every locale', () => {
    const rtl = driverById('rtlsdr');
    expect(rtl.worksWith).toEqual(['RTL-SDR Blog V3', 'RTL-SDR Blog V4', 'Nooelec NESDR', 'Any RTL2832U + R820T/R828D']);
    // Supported in part (the card adds "(fewer options)"): the Blog V4L
    // (basic support, no HF yet) and the tuners that open in basic mode.
    expect(rtl.worksWithBasic).toEqual(['RTL-SDR Blog V4L', 'E4000 · FC0012/13 · FC2580']);
    // The file entry adds no receiver to the card's list.
    expect(DRIVERS.flatMap(d => [...d.worksWith, ...d.worksWithBasic])).toEqual([...rtl.worksWith, ...rtl.worksWithBasic]);
  });

  // the live descriptor and the pre-open hints are the
  // driver's, so the service names no RTL rule for them.
  it('capabilitiesFor(info, settings) is the RTL descriptor, the same frozen object; preStart reads the USB strings', () => {
    const rtl = driverById('rtlsdr');
    const info = { label: 'Blog V4', manufacturer: 'RTLSDRBlog', serialNumber: '1', vendorId: 0x0bda, productId: 0x2838, tuner: 'R828D', basicMode: false, biasTForced: null };
    const settings = { hfMode: 'auto', converterOffsetMhz: -125 };
    const caps = rtl.capabilitiesFor(info, settings);
    expect(caps).toBe(rtlsdrCapabilities(info, settings));
    expect(Object.isFrozen(caps)).toBe(true);
    expect(caps.hf.upconverterHz).toBe(28_800_000);
    const file = driverById('iqfile');
    const fileInfo = { driverId: 'iqfile', label: 'a.wav', file: { sampleFormat: 'cu8', sampleRate: 1_024_000, centreHz: 1e8 } };
    expect(file.capabilitiesFor(fileInfo, settings)).toBe(iqFileCapabilities(fileInfo));
    expect(file.capabilitiesFor(null, null)).toBe(IQFILE_STATIC_CAPABILITIES);
    expect(rtl.capabilitiesFor(null, null)).toBe(RTLSDR_STATIC_CAPABILITIES);
    expect(rtl.preStart({ vendorId: 0x0bda, productId: 0x2838, manufacturerName: 'RTLSDRBlog', productName: 'Blog V4' })).toEqual({ v4: true, v4l: false });
    expect(rtl.preStart({ vendorId: 0x0bda, productId: 0x2838, manufacturerName: 'RTLSDRBlog', productName: 'Blog V4L' })).toEqual({ v4: false, v4l: true });
    expect(rtl.preStart({ vendorId: 0x0bda, productId: 0x2838, manufacturerName: 'Realtek', productName: 'RTL2838UHIDIR' })).toEqual({ v4: false, v4l: false });
    expect(rtl.preStart({ vendorId: 0x0bda, productId: 0x2838, manufacturerName: 'Nooelec', productName: 'NESDR SMArt v4' })).toEqual({ v4: false, v4l: false });
  });

  it('load() is an import() of the driver\'s load.js: createSource and requestDevice', async () => {
    const driver = await driverById('rtlsdr').load();
    expect(typeof driver.createSource).toBe('function');
    expect(typeof driver.requestDevice).toBe('function');
    const source = driver.createSource({ sampleRate: 2_400_000, frequency: 100e6 });
    expect(source).toBeInstanceOf(driver.RtlSdrSource);
    expect(source.capabilities).toBe(RTLSDR_STATIC_CAPABILITIES);
    const fileDriver = await driverById('iqfile').load();
    expect(typeof fileDriver.probeIqFile).toBe('function');
    expect(typeof fileDriver.createSource).toBe('function');
    expect(fileDriver.requestDevice).toBeUndefined();
  });

  it('is light: its static imports are the RTL capabilities and path rules and the file capabilities, the drivers come through import()', () => {
    const text = strip(readFileSync('src/sdr/sources/catalog.js', 'utf8'));
    const statics = [...text.matchAll(/(?:^|[\s;}])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]/g)].map(m => m[1]);
    expect(statics).toEqual(['./rtlsdr/rtlsdrCapabilities.js', './rtlsdr/rtlsdrPaths.js', './file/iqFileCapabilities.js']);
    expect([...text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => m[1])).toEqual(['./rtlsdr/load.js', './file/load.js']);
  });
});
