import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import AboutView from '@/features/content/views/AboutView';
import { RTL2832U } from '@/sdr/device/rtl2832u.js';
import { Radio } from '@/sdr/radio/radio.js';
import { DirectSampling } from '@/sdr/usb/constants.js';
import { renderWithIntl } from '../utils/render.js';

const ROOT = path.resolve(__dirname, '../..');
function walk(dir) {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}
const sdrFiles = walk(path.join(ROOT, 'src/sdr')).filter(f => f.endsWith('.js'));

describe('RTL-SDR provenance', () => {
  it('contains no port or translation of GPL librtlsdr code', () => {
    for (const file of sdrFiles) {
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/Port of librtlsdr|r82xx_set_bandwidth|ported from librtlsdr/i);
    }
  });

  // The provenance audit's short librtlsdr-shaped remnants: the
  // computed FIR packing, the mux-table member names and the two comments
  // that cited librtlsdr for a hardware fact. The facts stay; the GPL
  // identifiers and the packing code do not.
  it('keeps no librtlsdr identifier or packing code from the audit list', () => {
    const offenders = [];
    for (const file of sdrFiles) {
      const text = readFileSync(file, 'utf8');
      for (const re of [/\bopenD\b/, /\brfMuxPloy\b/, /\btfC\b/, /real_rsamp_ratio/, /librtlsdr: the integer-divider/, /packFirCoefficients/]) {
        if (re.test(text)) offenders.push(`${path.relative(ROOT, file)}: ${re}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('credits every Apache-2.0 origin in the derived files and ships the licence text', () => {
    const derived = ['device/rtl2832u.js', 'usb/rtl-com.js', 'tuner/r8xx-base.js', 'tuner/r820t.js'];
    for (const rel of derived) {
      const head = readFileSync(path.join(ROOT, 'src/sdr', rel), 'utf8').slice(0, 1200);
      expect(head, rel).toMatch(/Apache License, Version 2\.0/);
      expect(head, rel).toMatch(/Modified by/);
    }
    const notices = readFileSync(path.join(ROOT, 'public/third-party-licenses.txt'), 'utf8');
    expect(notices).toMatch(/TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION/);
    for (const name of ['rtlsdrjs', 'radioreceiver', 'webrtlsdr']) expect(notices).toContain(name);
  });

  // Each derived file names exactly the holders of the upstream files it
  // comes from (checked against the upstream headers):
  // jtarrio/webrtlsdr's errors.ts and tuner.ts carry Tarrio alone, its r8xx /
  // r820t / rtl2832u / rtlcom carry Tarrio + Google, and rtlsdrjs's
  // rtl2832u.js / rtlcom.js carry Google + Mistry. In the DSP layer (the
  // provenance audit), FIRFilter.lowPass comes from Google Radio
  // Receiver's dsp.js and jtarrio/signals' coefficients.ts, and the AM
  // carrier tracker from signals' demodulators.ts; both signals files carry
  // Tarrio + Google.
  const ORIGINS = {
    'dsp/filters.js': ['Google Inc.', 'Jacobo Tarrio Barreiro'],
    'demod/am-demodulator.js': ['Google Inc.', 'Jacobo Tarrio Barreiro'],
    'errors.js': ['Jacobo Tarrio Barreiro'],
    'tuner/tuner.js': ['Jacobo Tarrio Barreiro'],
    'tuner/r8xx-base.js': ['Google Inc.', 'Jacobo Tarrio Barreiro'],
    'tuner/r820t.js': ['Google Inc.', 'Jacobo Tarrio Barreiro'],
    // Split out of r820t.js (the Blog V4 identity and offset): its holders.
    'tuner/blogV4.js': ['Google Inc.', 'Jacobo Tarrio Barreiro'],
    'device/rtl2832u.js': ['Google Inc.', 'Sandeep Mistry', 'Jacobo Tarrio Barreiro'],
    'usb/rtl-com.js': ['Google Inc.', 'Sandeep Mistry', 'Jacobo Tarrio Barreiro'],
    'usb/constants.js': ['Google Inc.', 'Sandeep Mistry', 'Jacobo Tarrio Barreiro'],
  };
  const HOLDERS = ['Google Inc.', 'Sandeep Mistry', 'Jacobo Tarrio Barreiro'];

  it('opens each derived file with its own upstream copyright holders and the Apache notice', () => {
    for (const [rel, holders] of Object.entries(ORIGINS)) {
      const text = readFileSync(path.join(ROOT, 'src/sdr', rel), 'utf8');
      const [first] = text.split('\n');
      expect(first, rel).toMatch(/^\/\/ Copyright /);
      for (const holder of HOLDERS) {
        expect(first.includes(holder), `${rel}: ${holder}`).toBe(holders.includes(holder));
      }
      const head = text.slice(0, 1500);
      expect(head, rel).toMatch(/Licensed under the Apache License, Version 2\.0/);
      expect(head, rel).toMatch(/public\/third-party-licenses\.txt/);
      expect(head, rel).toMatch(/Modified by Grzegorz Zając for ATS Mini Controller \(2026\)/);
    }
  });

  // webusb_rtlsdr has no LICENSE, never will, and its pinned commit holds
  // no sources: the app copy is the source of truth, so no header may still
  // call it a published MIT library, pin that commit or ask for re-ports.
  it('no header still claims webusb_rtlsdr as an MIT library to re-port from', () => {
    const files = [
      ...sdrFiles,
      path.join(ROOT, 'src/functions/sdrAudioWorklet.js'),
      path.join(ROOT, 'src/devices/rtlsdr/RtlsdrDevice.js'),
    ];
    const stale = /MIT-licensed|own MIT|MIT example|@bd10972|Re-port from[\s/]+upstream|do not let the two diverge/;
    const offenders = files.filter(file => stale.test(readFileSync(file, 'utf8'))).map(file => path.relative(ROOT, file));
    expect(offenders).toEqual([]);
  });

  it('ships the MIT text for ft8_lib with its holder', () => {
    const notices = readFileSync(path.join(ROOT, 'public/third-party-licenses.txt'), 'utf8');
    expect(notices).toContain('ft8_lib');
    expect(notices).toContain('Copyright (c) 2018 Kārlis Goba');
    // The ft8_lib block names the RTL-SDR decoder that runs the port.
    const ft8 = notices.split(/^-{20,}$/m).find(b => b.includes('Component:  ft8_lib')) ?? '';
    expect(ft8.replace(/\s+/g, ' ')).toContain('src/decoders/ft8/');
    expect(ft8).toContain('src/sdr/decoders/ft8/decoder.js');
    expect(readFileSync(path.join(ROOT, 'src/sdr/decoders/ft8/decoder.js'), 'utf8')).toMatch(/port of ft8_lib, MIT/);
    expect(readFileSync(path.join(ROOT, 'src/content/about.js'), 'utf8')).toMatch(/ft8_lib.*src\/sdr\/decoders\/ft8\/decoder\.js/);
    expect(notices).toMatch(/Permission is hereby granted, free of charge, to any person obtaining a copy/);
    // The Apache text appears once, whole: from the title to the appendix.
    expect(notices.match(/TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION/g)).toHaveLength(1);
    expect(notices).toContain('END OF TERMS AND CONDITIONS');
  });

  it('lists the DSP files under Radio Receiver and jtarrio/signals in the notice file', () => {
    const notices = readFileSync(path.join(ROOT, 'public/third-party-licenses.txt'), 'utf8');
    const blocks = notices.split(/^-{20,}$/m);
    const block = name => blocks.find(b => b.includes(`Component:  ${name}`)) ?? '';
    expect(block('Radio Receiver (radioreceiver)')).toContain('src/sdr/dsp/filters.js');
    const signals = block('signals');
    expect(signals).toContain('Source:     https://github.com/jtarrio/signals');
    expect(signals).toContain('Copyright 2024 Jacobo Tarrio Barreiro. All rights reserved.');
    expect(signals).toContain('Copyright 2013 Google Inc. All rights reserved.');
    expect(signals).toContain('src/sdr/dsp/filters.js');
    expect(signals).toContain('src/sdr/demod/am-demodulator.js');
    // Every webrtlsdr-derived file is named in its block, blogV4.js included.
    const webrtlsdr = block('webrtlsdr');
    for (const rel of ['errors.js', 'tuner/tuner.js', 'tuner/r8xx-base.js', 'tuner/r820t.js', 'tuner/blogV4.js', 'device/rtl2832u.js', 'usb/rtl-com.js', 'usb/constants.js']) {
      expect(webrtlsdr, rel).toContain(`src/sdr/${rel}`);
    }
  });
});

// Every decoder file is
// the app's own, and the framework (top level, probe/) names no copyleft
// decoder project, not even as a source of ideas.
const DECODER_HEADER = '// App code (not a port).';
const COPYLEFT_DECODERS = /rtl_433|multimon|dump1090|readsb|direwolf|acarsdec|dumpvdl2|sdrangel|sdr\+\+|sdrpp|gqrx|gnu\s*radio|\bgpl\b|\blgpl\b|\bagpl\b/i;
function decoderLicenceFindings(rel, text, framework) {
  const out = [];
  if (!text.startsWith(DECODER_HEADER)) out.push(`${rel}: header`);
  if (framework && COPYLEFT_DECODERS.test(text)) out.push(`${rel}: names ${text.match(COPYLEFT_DECODERS)[0]}`);
  return out;
}

// The
// clean-room decoders, ADS-B / Mode S, POCSAG and VHF ACARS, each written by
// an implementer from a spec another agent wrote from the standards. Every
// file under their folders opens with exactly its folder's three-line
// header, and nothing after it names a copyleft decoder project; the three
// builder sections of tests/unit/helpers/decoderFrames.js, a second reading
// of the same specs, open with the same headers.
const CLEAN_ROOM_HEADERS = Object.freeze({
  adsb: [
    '// Clean-room implementation of ADS-B / Mode S decoding, written',
    '// from a specification built on ICAO Annex 10 Vol. IV and Doc 9871',
    '// and textbooks. No GPL/LGPL decoder source was consulted.',
  ].join('\n'),
  pocsag: [
    '// Clean-room implementation of POCSAG decoding, written',
    '// from a specification built on ITU-R M.584-2',
    '// and textbooks. No GPL/LGPL decoder source was consulted.',
  ].join('\n'),
  acars: [
    '// Clean-room implementation of VHF ACARS decoding, written',
    '// from a specification built on ARINC 618 public descriptions',
    '// and textbooks. No GPL/LGPL decoder source was consulted.',
  ].join('\n'),
});
const CLEAN_ROOM_DIRS = Object.keys(CLEAN_ROOM_HEADERS);
const CLEAN_ROOM_COPYLEFT = /rtl_433|multimon|dump1090|dump978|readsb|tar1090|pymodes|1090 MHz Riddle|modesdeco|rtl_adsb|\bPDW\b|direwolf|acarsdec|acarsserv|vdlm2dec|dumpvdl2|jaero|sdrangel|sdr\+\+|sdrpp|gqrx|gnu\s*radio|\bgpl\b|\blgpl\b|\bagpl\b/i;
function cleanRoomFindings(rel, text, dir) {
  const header = CLEAN_ROOM_HEADERS[dir];
  if (!header) return [`${rel}: no clean-room folder`];
  const out = [];
  if (!text.startsWith(`${header}\n`)) out.push(`${rel}: header`);
  const body = (text.startsWith(header) ? text.slice(header.length) : text).replace(/No GPL\/LGPL decoder source was consulted\./g, '');
  if (CLEAN_ROOM_COPYLEFT.test(body)) out.push(`${rel}: names ${body.match(CLEAN_ROOM_COPYLEFT)[0]}`);
  for (const other of Object.values(CLEAN_ROOM_HEADERS)) if (other !== header && text.includes(other)) out.push(`${rel}: another decoder's header`);
  return out;
}

describe('Clean-room decoder provenance', () => {
  const root = path.join(ROOT, 'src/sdr/decoders');

  it('opens every file of adsb/, pocsag/ and acars/ with its own three-line header, and names no copyleft project', () => {
    const findings = [];
    for (const dir of CLEAN_ROOM_DIRS) {
      const files = walk(path.join(root, dir));
      expect(files.length, dir).toBeGreaterThanOrEqual(4);
      for (const full of files) {
        // adsb/modeac.js carries the Mode A/C clean-room header
        // (pinned in "DMR signalling and Mode A/C decoder files"), not the ADS-B one.
        if (dir === 'adsb' && path.basename(full) === 'modeac.js') continue;
        findings.push(...cleanRoomFindings(path.relative(ROOT, full), readFileSync(full, 'utf8'), dir));
      }
    }
    expect(findings).toEqual([]);
  });

  it('the three builder sections of decoderFrames.js open with the same headers, once each, in order', () => {
    const text = readFileSync(path.join(ROOT, 'tests/unit/helpers/decoderFrames.js'), 'utf8');
    const at = CLEAN_ROOM_DIRS.map(dir => text.indexOf(CLEAN_ROOM_HEADERS[dir]));
    for (const [i, dir] of CLEAN_ROOM_DIRS.entries()) {
      expect(at[i], dir).toBeGreaterThan(0);
      expect(text.indexOf(CLEAN_ROOM_HEADERS[dir], at[i] + 1), `${dir} once`).toBe(-1);
      // Each header opens its section: the line before it is the section rule.
      expect(text.slice(0, at[i]).trimEnd().split('\n').pop(), dir).toMatch(/^\/\/ ── /);
    }
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    const sections = text.slice(at[0]);
    expect(CLEAN_ROOM_COPYLEFT.test(sections.replace(/No GPL\/LGPL decoder source was consulted\./g, ''))).toBe(false);
  });

  it('the rule fires (positive probe)', () => {
    const h = CLEAN_ROOM_HEADERS.pocsag;
    expect(cleanRoomFindings('x.js', '// App code (not a port).\n', 'pocsag')).toEqual(['x.js: header']);
    expect(cleanRoomFindings('x.js', `${h}\n// as multimon-ng does\n`, 'pocsag')).toEqual(['x.js: names multimon']);
    expect(cleanRoomFindings('x.js', `${CLEAN_ROOM_HEADERS.adsb}\n`, 'pocsag')).toEqual(['x.js: header', "x.js: another decoder's header"]);
    expect(cleanRoomFindings('x.js', `${h}\n// ITU-R M.584-2 §4\n`, 'pocsag')).toEqual([]);
    expect(cleanRoomFindings('x.js', `${h}\n`, 'rs41')).toEqual(['x.js: no clean-room folder']);
  });
});

describe('Decoder framework provenance', () => {
  const root = path.join(ROOT, 'src/sdr/decoders');
  const files = walk(root).filter(f => /\.(js|mjs)$/.test(f));

  it('opens every file under src/sdr/decoders with the app-code line; the framework names no copyleft project', () => {
    expect(files.length).toBeGreaterThanOrEqual(8);
    const findings = files.flatMap(full => {
      const rel = path.relative(root, full);
      // The clean-room decoders have their own header (pinned below).
      if (CLEAN_ROOM_DIRS.some(dir => rel.startsWith(`${dir}${path.sep}`))) return [];
      // So do the VDL Mode 2, WSPR and Oregon clean-room files (pinned in "VDL Mode 2, WSPR and ISM decoder headers").
      if (cleanRoomKeyOf(rel.split(path.sep).join('/'))) return [];
      // The FT4 ports of ft8_lib open with the port-header form (pinned below).
      if (FT4_PORT_FILES.includes(rel.split(path.sep).join('/'))) return [];
      // So do the DAB-Radio ports (pinned in "DAB-Radio port, own FEC and DTMF").
      if (DAB_PORT_FILES.includes(rel.split(path.sep).join('/'))) return [];
      // So do the meteor_demod / meteor_decode ports (pinned in "Meteor and satellite.js ports").
      if (METEOR_PORTS.some(p => p.files.includes(rel.split(path.sep).join('/')))) return [];
      // So do the DMR clean-room files (pinned in "DMR signalling and Mode A/C decoder files").
      if (rel.startsWith(`dmr${path.sep}`)) return [];
      // So do the TETRA clean-room files (pinned in "TETRA decoder files").
      if (rel.startsWith(`tetra${path.sep}`)) return [];
      // So do the dPMR clean-room files (pinned in "dPMR files").
      if (rel.startsWith(`dpmr${path.sep}`)) return [];
      // So do the D-STAR clean-room files (pinned in "D-STAR files").
      if (rel.startsWith(`dstar${path.sep}`)) return [];
      const framework = !rel.includes(path.sep) || rel.startsWith(`probe${path.sep}`);
      return decoderLicenceFindings(rel, readFileSync(full, 'utf8'), framework);
    });
    expect(findings).toEqual([]);
  });

  it('the rule fires (positive probe)', () => {
    expect(decoderLicenceFindings('x.js', '// Some header\n', true)).toEqual(['x.js: header']);
    expect(decoderLicenceFindings('x.js', `${DECODER_HEADER}\n// like rtl_433 does\n`, true)).toEqual(['x.js: names rtl_433']);
    expect(decoderLicenceFindings('x.js', `${DECODER_HEADER}\n// GPL\n`, true)).toEqual(['x.js: names GPL']);
    expect(decoderLicenceFindings('x.js', `${DECODER_HEADER}\n// ICAO Annex 10\n`, true)).toEqual([]);
  });
});

// The newer own
// decoders open with the app-code line plus one line naming the standard they
// were written from; the FT4 files ported from kgoba/ft8_lib (MIT) open with
// the port-header form: the project and its licence, the upstream file and
// the Modified-by line (Apache-style §4(b) courtesy, as for the FT8 port).
const OWN_STANDARD_DIRS = Object.freeze(['navtex', 'dsc', 'dscHf', 'fsk', 'sitor', 'psk31', 'wefax']);
const FT4_PORT_FILES = Object.freeze(['ft4/constants.js', 'ft4/decode.js']);
const FT4_PORT_HEADER = /[Pp]orted from kgoba\/ft8_lib \(MIT licence\)/;

function ownStandardFindings(rel, text) {
  const out = [];
  const [first, second = ''] = text.split('\n', 2);
  if (first !== DECODER_HEADER) out.push(`${rel}: header`);
  if (!/^\/\/ Written from \S/.test(second)) out.push(`${rel}: standard line`);
  if (COPYLEFT_DECODERS.test(text)) out.push(`${rel}: names ${text.match(COPYLEFT_DECODERS)[0]}`);
  return out;
}

function ft4PortFindings(rel, text) {
  const out = [];
  // The opening comment block only: the header, not a later mention.
  const head = text.split('\n').filter((line, i, all) => all.slice(0, i + 1).every(l => l.startsWith('//'))).join('\n');
  if (!head.startsWith('// ') || !FT4_PORT_HEADER.test(head)) out.push(`${rel}: port header`);
  if (!/ft8\/[a-z_]+\.[ch]\b/.test(head)) out.push(`${rel}: upstream file`);
  if (!/^\/\/ Modified by Grzegorz Zając for ATS Mini Controller \(2026\): /m.test(head)) out.push(`${rel}: modified-by`);
  if (/GPL/.test(text)) out.push(`${rel}: names GPL`);
  return out;
}

describe('Own-standard decoder and FT4 port headers', () => {
  const root = path.join(ROOT, 'src/sdr/decoders');

  it('every file of the own-standard decoders opens with the app-code line and the standard it was written from', () => {
    const findings = OWN_STANDARD_DIRS.flatMap(dir => {
      const files = walk(path.join(root, dir)).filter(f => /\.(js|mjs)$/.test(f));
      expect(files.length, dir).toBeGreaterThanOrEqual(1);
      return files.map(f => ownStandardFindings(path.relative(root, f), readFileSync(f, 'utf8'))).flat();
    });
    expect(findings).toEqual([]);
  });

  it('the FT4 ports open with the ft8_lib (MIT) port header, the upstream file and the Modified-by line', () => {
    const findings = FT4_PORT_FILES.flatMap(rel => ft4PortFindings(rel, readFileSync(path.join(root, rel), 'utf8')));
    expect(findings).toEqual([]);
    // The rest of ft4/ is app code under the framework rule.
    const rest = walk(path.join(root, 'ft4')).map(f => path.relative(root, f).split(path.sep).join('/'))
      .filter(rel => /\.(js|mjs)$/.test(rel) && !FT4_PORT_FILES.includes(rel));
    for (const rel of rest) expect(readFileSync(path.join(root, rel), 'utf8').startsWith(DECODER_HEADER), rel).toBe(true);
  });

  it('the rules fire (positive probes)', () => {
    expect(ownStandardFindings('x.js', `${DECODER_HEADER}\n// Some notes\n`)).toEqual(['x.js: standard line']);
    expect(ownStandardFindings('x.js', `${DECODER_HEADER}\n// Written from ITU-R M.493-15.\n`)).toEqual([]);
    expect(ft4PortFindings('x.js', `${DECODER_HEADER}\n`)).toEqual(['x.js: port header', 'x.js: upstream file', 'x.js: modified-by']);
    expect(ft4PortFindings('x.js', '// FT4 bits, ported from kgoba/ft8_lib (MIT licence)\n// ft8/decode.c.\n// Modified by Grzegorz Zając for ATS Mini Controller (2026): JS.\n')).toEqual([]);
  });
});

// The
// clean-room VDL Mode 2, WSPR and Oregon Scientific files, each written by an
// implementer from a spec another agent built on the allowed sources. Every file of
// vdl2/ and wspr/ and ism/protocols/oregon.js opens with exactly its variant
// of the three-line header; nothing after it names a copyleft project of the
// earlier list or the later additions. A fourth variant once planned, RS41, is
// not pinned: RS41 was stopped before any file existed.
// The test-side builders (a second reading of the same specs) open with the
// same headers. The ISM pulse analyser is own code: the app-code line, and
// its signal files name the textbook they follow on the next line.
const KEYED_CLEAN_ROOM = Object.freeze({
  'vdl2/': [
    '// Clean-room implementation of VDL Mode 2',
    '// decoding, written from a specification built on ICAO Annex 10 Vol III and Doc 9776',
    '// and textbooks. No GPL/LGPL decoder source was consulted.',
  ].join('\n'),
  'wspr/': [
    '// Clean-room implementation of WSPR decoding, written',
    "// from a specification built on G4JNT's WSPR description",
    '// and textbooks. No GPL/LGPL decoder source was consulted.',
  ].join('\n'),
  'ism/protocols/oregon.js': [
    '// Clean-room implementation of Oregon Scientific ISM sensor decoding, written',
    '// from a specification built on the 2011 "Oregon Scientific RF Protocol Description"',
    '// and textbooks. No GPL/LGPL decoder source was consulted.',
  ].join('\n'),
});
const KEYED_COPYLEFT = /libacars|radiosonde_auto_rx|auto_rx|zilog80|rs1729|sondeudp|dxlAPRS|SondeMonitor|wsjt|wsprd|jtdx|js8call|wsprnet/i;
/** The clean-room key a decoders-relative path falls under, or null. */
function cleanRoomKeyOf(rel) {
  return Object.keys(KEYED_CLEAN_ROOM).find(key => (key.endsWith('/') ? rel.startsWith(key) : rel === key)) ?? null;
}
function keyedFindings(rel, text, key) {
  const header = KEYED_CLEAN_ROOM[key];
  if (!header) return [`${rel}: no clean-room key`];
  const out = [];
  if (!text.startsWith(`${header}\n`)) out.push(`${rel}: header`);
  const body = (text.startsWith(header) ? text.slice(header.length) : text).replace(/No GPL\/LGPL decoder source was consulted\./g, '');
  for (const re of [CLEAN_ROOM_COPYLEFT, KEYED_COPYLEFT]) if (re.test(body)) out.push(`${rel}: names ${body.match(re)[0]}`);
  const all = [...Object.values(CLEAN_ROOM_HEADERS), ...Object.values(KEYED_CLEAN_ROOM)];
  for (const other of all) if (other !== header && text.includes(other)) out.push(`${rel}: another decoder's header`);
  return out;
}
const ISM_OWN_FILES = Object.freeze(['ism/pulses.js', 'ism/analyser.js', 'ism/decoder.js', 'ism/load.js', 'ism/protocols/index.js']);
const ISM_SIGNAL_FILES = Object.freeze(['ism/pulses.js', 'ism/analyser.js', 'ism/decoder.js']);
function ismOwnFindings(rel, text, signal) {
  const out = [];
  const [first, second = ''] = text.split('\n', 2);
  if (first !== DECODER_HEADER) out.push(`${rel}: header`);
  if (signal && !/^\/\/ Follows: \S/.test(second)) out.push(`${rel}: textbook line`);
  for (const re of [COPYLEFT_DECODERS, KEYED_COPYLEFT]) if (re.test(text)) out.push(`${rel}: names ${text.match(re)[0]}`);
  return out;
}
// The builders: whole files under tests/unit/helpers (or the test file that
// carries its own encoder), each a second reading of one of these specs.
const KEYED_BUILDERS = Object.freeze([
  ['tests/unit/helpers/vdl2Signal.js', 'vdl2/'],
  ['tests/unit/helpers/wsprSignal.js', 'wspr/'],
  ['tests/unit/sdrDecoderIsmProtocol.test.js', 'ism/protocols/oregon.js'],
]);

describe('VDL Mode 2, WSPR and ISM decoder headers', () => {
  const root = path.join(ROOT, 'src/sdr/decoders');
  const rels = walk(root).map(f => path.relative(root, f).split(path.sep).join('/')).filter(rel => /\.(js|mjs)$/.test(rel));

  it('every file of vdl2/, wspr/ and ism/protocols/oregon.js opens with its own clean-room header and names no copyleft project', () => {
    const findings = [];
    for (const key of Object.keys(KEYED_CLEAN_ROOM)) {
      const files = rels.filter(rel => cleanRoomKeyOf(rel) === key);
      expect(files.length, key).toBeGreaterThanOrEqual(key.endsWith('/') ? 4 : 1);
      for (const rel of files) findings.push(...keyedFindings(rel, readFileSync(path.join(root, rel), 'utf8'), key));
    }
    expect(findings).toEqual([]);
  });

  it('the rest of ism/ is own code: the app-code line, the textbook line on the signal files, no copyleft name', () => {
    const own = rels.filter(rel => rel.startsWith('ism/') && !cleanRoomKeyOf(rel));
    expect(own.sort()).toEqual([...ISM_OWN_FILES].sort());
    const findings = own.flatMap(rel => ismOwnFindings(rel, readFileSync(path.join(root, rel), 'utf8'), ISM_SIGNAL_FILES.includes(rel)));
    expect(findings).toEqual([]);
  });

  it('the test-side builders open with the same headers and name no copyleft project', () => {
    const findings = KEYED_BUILDERS.flatMap(([file, key]) => keyedFindings(file, readFileSync(path.join(ROOT, file), 'utf8'), key));
    expect(findings).toEqual([]);
  });

  it('the rules fire (positive probes)', () => {
    const v = KEYED_CLEAN_ROOM['vdl2/'];
    expect(cleanRoomKeyOf('vdl2/phy.js')).toBe('vdl2/');
    expect(cleanRoomKeyOf('ism/protocols/oregon.js')).toBe('ism/protocols/oregon.js');
    expect(cleanRoomKeyOf('ism/protocols/index.js')).toBe(null);
    expect(keyedFindings('x.js', `${DECODER_HEADER}\n`, 'vdl2/')).toEqual(['x.js: header']);
    expect(keyedFindings('x.js', `${v}\n// as dumpvdl2 does\n`, 'vdl2/')).toEqual(['x.js: names dumpvdl2']);
    expect(keyedFindings('x.js', `${v}\n// see libacars\n`, 'vdl2/')).toEqual(['x.js: names libacars']);
    expect(keyedFindings('x.js', `${KEYED_CLEAN_ROOM['wspr/']}\n// like wsprd\n`, 'wspr/')).toEqual(['x.js: names wsprd']);
    expect(keyedFindings('x.js', `${KEYED_CLEAN_ROOM['wspr/']}\n`, 'vdl2/')).toEqual(['x.js: header', "x.js: another decoder's header"]);
    expect(keyedFindings('x.js', `${v}\n// ETSI EN 301 841-1 §6\n`, 'vdl2/')).toEqual([]);
    expect(keyedFindings('x.js', `${v}\n`, 'rs41/')).toEqual(['x.js: no clean-room key']);
    expect(ismOwnFindings('x.js', `${DECODER_HEADER}\n// Some notes\n`, true)).toEqual(['x.js: textbook line']);
    expect(ismOwnFindings('x.js', `${DECODER_HEADER}\n// Follows: Couch ch. 3\n// rtl_433 tables\n`, true)).toEqual(['x.js: names rtl_433']);
    expect(ismOwnFindings('x.js', `${DECODER_HEADER}\n// Follows: Lyons ch. 13.\n`, true)).toEqual([]);
  });
});

// Every file under dab/ is either a port of williamyang98/
// DAB-Radio (MIT) with the port header (the project and its licence, the
// verbatim copyright line, the Modified-by line) or own code with the app-code
// line. The ported set is exactly the cleared "port" list.
// fec/ and dtmf/ are own code. No file of the three
// names a copyleft project DAB-Radio leans on (Karn's RS/Viterbi, libfec,
// welle.io, faad2, FFTW, mpg123, ViterbiDecoderCpp) or a GPL licence.
// Allow-list: these words appear only in this comment and in the regex and
// probes below, never in src/.
const DAB_PORT_FILES = Object.freeze([
  'dab/dls.js', 'dab/fic.js', 'dab/fig.js', 'dab/mapper.js', 'dab/msc.js',
  'dab/ofdm.js', 'dab/pad.js', 'dab/prs.js', 'dab/superframe.js', 'dab/tables.js',
]);
const DAB_PORT_HEADER = /Ported from williamyang98\/DAB-Radio \(MIT licence\)/;
const DAB_FORBIDDEN = /Karn|libfec|welle|faad|fftw|mpg123|ViterbiDecoderCpp|GPL|LGPL/i;
/** 'port', 'own' or null: which of the two openings a dab/ file has. */
function dabHeaderKind(text) {
  const lines = text.split('\n');
  if (lines[0] === DECODER_HEADER) return 'own';
  const head = lines.slice(0, 3);
  if (head[0].startsWith('// ') && DAB_PORT_HEADER.test(head[0])
    && head[1] === '// Copyright (c) 2022 William Yang'
    && /^\/\/ Modified by Grzegorz Zając for ATS Mini Controller \(2026\): \S/.test(head[2] ?? '')) return 'port';
  return null;
}
function forbiddenFindings(rel, text) {
  return DAB_FORBIDDEN.test(text) ? [`${rel}: names ${text.match(DAB_FORBIDDEN)[0]}`] : [];
}

describe('DAB-Radio port, own FEC and DTMF', () => {
  const root = path.join(ROOT, 'src/sdr/decoders');
  const relsIn = dir => walk(path.join(root, dir)).map(f => path.relative(root, f).split(path.sep).join('/')).filter(rel => /\.(js|mjs)$/.test(rel));
  const read = rel => readFileSync(path.join(root, rel), 'utf8');

  it('every file under dab/ opens with the DAB-Radio port header or the app-code line, and the ported set is the pinned list', () => {
    const rels = relsIn('dab');
    expect(rels.length).toBeGreaterThanOrEqual(DAB_PORT_FILES.length + 1);
    const kinds = Object.fromEntries(rels.map(rel => [rel, dabHeaderKind(read(rel))]));
    expect(rels.filter(rel => kinds[rel] === null)).toEqual([]);
    expect(rels.filter(rel => kinds[rel] === 'port').sort()).toEqual([...DAB_PORT_FILES].sort());
  });

  it('fec/ and dtmf/ open with the own-code line', () => {
    for (const dir of ['fec', 'dtmf']) {
      const rels = relsIn(dir);
      expect(rels.length, dir).toBeGreaterThanOrEqual(2);
      for (const rel of rels) expect(read(rel).split('\n')[0], rel).toBe(DECODER_HEADER);
    }
  });

  it('no file under dab/, fec/ or dtmf/ names a copyleft source', () => {
    const findings = ['dab', 'fec', 'dtmf'].flatMap(dir => relsIn(dir).flatMap(rel => forbiddenFindings(rel, read(rel))));
    expect(findings).toEqual([]);
  });

  it('the notice file has the DAB-Radio block and THIRD_PARTY its row', async () => {
    const notices = readFileSync(path.join(ROOT, 'public/third-party-licenses.txt'), 'utf8');
    const block = notices.split(/^-{20,}$/m).find(b => b.includes('Component:  DAB-Radio')) ?? '';
    expect(block).toMatch(/Copyright:\s+Copyright \(c\) 2022 William Yang/);
    expect(block).toMatch(/Licence:\s+MIT/);
    expect(block).toContain('src/sdr/decoders/dab/');
    for (const rel of DAB_PORT_FILES) expect(block, rel).toContain(rel.slice('dab/'.length));
    // The MIT text the block points to is in the file.
    expect(notices).toContain('Permission is hereby granted, free of charge');
    const { THIRD_PARTY } = await import('@/content/about.js');
    const row = THIRD_PARTY.find(r => r.name === 'DAB-Radio');
    expect(row).toMatchObject({ holder: '© 2022 William Yang', licence: 'MIT', url: 'https://github.com/williamyang98/DAB-Radio' });
  });

  it('the rules fire (positive probes)', () => {
    const port = '// Ported from williamyang98/DAB-Radio (MIT licence) src/dab/x.cpp.\n// Copyright (c) 2022 William Yang\n// Modified by Grzegorz Zając for ATS Mini Controller (2026): JS.\n';
    expect(dabHeaderKind(port)).toBe('port');
    expect(dabHeaderKind(`${DECODER_HEADER}\n// EN 300 401\n`)).toBe('own');
    expect(dabHeaderKind('// Ported from williamyang98/DAB-Radio (MIT licence) x.\n// Copyright (c) 2022 W. Yang\n// Modified by Grzegorz Zając for ATS Mini Controller (2026): JS.\n')).toBe(null);
    expect(dabHeaderKind('// Ported from williamyang98/DAB-Radio (MIT licence) x.\n// Copyright (c) 2022 William Yang\n')).toBe(null);
    expect(dabHeaderKind('// Ported from DAB-Radio x.\n// Copyright (c) 2022 William Yang\n// Modified by Grzegorz Zając for ATS Mini Controller (2026): JS.\n')).toBe(null);
    for (const word of ['Karn', 'libfec', 'welle.io', 'faad2', 'FFTW3', 'mpg123', 'ViterbiDecoderCpp', 'GPL', 'LGPL-2.1']) {
      expect(forbiddenFindings('x.js', `// based on ${word}\n`), word).toHaveLength(1);
    }
    expect(forbiddenFindings('x.js', `${DECODER_HEADER}\n// Lin & Costello ch. 7\n`)).toEqual([]);
  });
});

// Every file under src/sdr/decoders/meteor/ and
// src/sdr/sat/ is either a port with the exact header of its upstream (the
// repository, "(MIT licence)", the upstream paths, the pinned commit, the
// verbatim copyright line(s), the Modified-by line; satellite.js also the
// Vallado credit line) or own code with the app-code line. The ported set per
// upstream is the provenance record's "port" list (the satellite.js files
// are grouped by layer). The upstream paths a header names are all in
// its port rows, and none is meteor_decode's ecc/viterbi or ecc/rs
// (replaced by fec/, never opened). No file of meteor/, sat/, fec/ or
// tleFetch.js names a copyleft or forbidden project: SatDump, meteor_qpsk,
// the gr- modules, medet, libpredict, gpredict, pyorbital, OOTK, satellite.js'
// AGPL-derived check-for-decay, or a GPL/LGPL/AGPL licence. Allow-list: these
// words appear only in this comment, the regex and the probes below.
const METEOR_PORTS = Object.freeze([
  {
    component: 'meteor_demod',
    repo: 'dbdexter-dev/meteor_demod',
    commit: 'bf8f6eb',
    copyright: ['// Copyright © 2021 dbdexter-dev'],
    dir: 'src/sdr/decoders/',
    files: ['meteor/agc.js', 'meteor/demod.js', 'meteor/pll.js', 'meteor/rrc.js', 'meteor/timing.js'],
    // The 12 port rows (provenance record, meteor_demod table).
    upstream: ['demod.c', 'demod.h', 'dsp/agc.c', 'dsp/agc.h', 'dsp/filter.c', 'dsp/filter.h', 'dsp/pll.c', 'dsp/pll.h', 'dsp/sincos.c', 'dsp/sincos.h', 'dsp/timing.c', 'dsp/timing.h'],
  },
  {
    component: 'meteor_decode',
    repo: 'dbdexter-dev/meteor_decode',
    commit: 'e7ca456',
    copyright: ['// Copyright © 2021 dbdexter-dev'],
    dir: 'src/sdr/decoders/',
    files: ['meteor/channel.js', 'meteor/correlator.js', 'meteor/decoder.js', 'meteor/diffcode.js', 'meteor/jpeg.js', 'meteor/mpdu.js', 'meteor/packet.js', 'meteor/vcdu.js'],
    // The 25 port rows, plus decode.{c,h} (a port allowed where needed, and used).
    upstream: [
      'channel.c', 'channel.h', 'correlator/autocorrelator.c', 'correlator/autocorrelator.h', 'correlator/correlator.c', 'correlator/correlator.h',
      'decode.c', 'decode.h', 'deinterleave/deinterleave.c', 'deinterleave/deinterleave.h', 'diffcode/diffcode.c', 'diffcode/diffcode.h',
      'jpeg/huffman.c', 'jpeg/huffman.h', 'jpeg/jpeg.c', 'jpeg/jpeg.h', 'parser/mcu_parser.c', 'parser/mcu_parser.h', 'parser/mpdu_parser.c', 'parser/mpdu_parser.h',
      'protocol/cadu.h', 'protocol/mcu.c', 'protocol/mcu.h', 'protocol/mpdu.c', 'protocol/mpdu.h', 'protocol/vcdu.c', 'protocol/vcdu.h',
    ],
  },
  {
    component: 'satellite.js',
    repo: 'shashwatak/satellite-js',
    // The released 7.1.0 commit.
    commit: '6abedb0',
    copyright: ['// Copyright (C) 2013 Shashwat Kandadai, UCSC Jack Baskin School of Engineering', '// Copyright © 2012–2016 Brandon Rhodes'],
    credit: '// SGP4 after Vallado, Crawford, Hujsak and Kelso, AIAA 2006-6753',
    dir: 'src/sdr/',
    files: ['sat/frames.js', 'sat/sgp4.js', 'sat/tle.js'],
    // The 10 port rows of the subset (propagate.ts is own).
    upstream: [
      'src/io.ts', 'src/propagation/sgp4init.ts', 'src/propagation/initl.ts', 'src/propagation/sgp4.ts', 'src/propagation/gstime.ts',
      'src/transforms.ts', 'src/constants.ts', 'src/ext.ts', 'src/propagation/SatRec.ts', 'src/common-types.ts',
    ],
  },
]);
// Own code in the same folders: the app-code line.
const METEOR_OWN_FILES = Object.freeze([
  'decoders/meteor/descramble.js', 'decoders/meteor/load.js', 'decoders/meteor/passes.js', 'decoders/meteor/worker.js',
  'sat/passes.js', 'tleFetch.js',
]);
const METEOR_FORBIDDEN = /SatDump|meteor_qpsk|gr-|medet|libpredict|gpredict|pyorbital|OOTK|check-for-decay|GPL/i;
const MODIFIED_BY = /^\/\/ Modified by Grzegorz Zając for ATS Mini Controller \(2026\): \S/;

/** `a/{b,c}.{d,e}` → ['a/b.d', 'a/b.e', 'a/c.d', 'a/c.e'] (shell-style brace groups, as the headers write them). */
function expandBraces(token) {
  const m = token.match(/^([^{]*)\{([^}]*)\}(.*)$/);
  return m ? m[2].split(',').flatMap(part => expandBraces(`${m[1]}${part}${m[3]}`)) : [token];
}
/** The comma- or space-separated tokens of a path list, commas inside braces kept. */
function pathTokens(list) {
  return list.match(/[^\s,{]*(?:\{[^}]*\}[^\s,{]*)*/g).filter(Boolean);
}
/** The upstream paths named on a port header's first line, or null when the line is not that upstream's. */
function portUpstreamPaths(port, first) {
  const prefix = `// Ported from ${port.repo} (MIT licence) `;
  const suffix = ` @${port.commit}.`;
  if (!first.startsWith(prefix) || !first.endsWith(suffix)) return null;
  return pathTokens(first.slice(prefix.length, -suffix.length)).flatMap(expandBraces);
}
/** 'port:<component>', 'own' or null: which opening a meteor/ or sat/ file has; `problems` collects the port-header faults. */
function meteorHeaderKind(text, problems = []) {
  const lines = text.split('\n');
  if (lines[0] === DECODER_HEADER) return 'own';
  for (const port of METEOR_PORTS) {
    const paths = portUpstreamPaths(port, lines[0]);
    if (paths === null) continue;
    let at = 1;
    const fail = why => {
      problems.push(why);
      return null;
    };
    for (const line of port.copyright) if (lines[at++] !== line) return fail(`${port.component}: copyright`);
    if (!MODIFIED_BY.test(lines[at++] ?? '')) return fail(`${port.component}: modified-by`);
    if (port.credit && !(lines[at] ?? '').startsWith(port.credit)) return fail(`${port.component}: credit`);
    if (paths.length === 0) return fail(`${port.component}: upstream paths`);
    for (const p of paths) {
      if (/^ecc\/(viterbi|rs)\b/.test(p)) return fail(`${port.component}: names ${p}`);
      if (!port.upstream.includes(p)) return fail(`${port.component}: ${p} is not a pinned port row`);
    }
    return `port:${port.component}`;
  }
  return null;
}
function meteorForbiddenFindings(rel, text) {
  return METEOR_FORBIDDEN.test(text) ? [`${rel}: names ${text.match(METEOR_FORBIDDEN)[0]}`] : [];
}

describe('Meteor and satellite.js ports', () => {
  const sdr = path.join(ROOT, 'src/sdr');
  const relsIn = dir => walk(path.join(sdr, dir)).map(f => path.relative(sdr, f).split(path.sep).join('/')).filter(rel => /\.(js|mjs)$/.test(rel));
  const read = rel => readFileSync(path.join(sdr, rel), 'utf8');
  const portRel = (port, file) => `${port.dir}${file}`.slice('src/sdr/'.length);

  it('every file under meteor/ and sat/ opens with its upstream port header or the app-code line; each ported set is the pinned list', () => {
    const rels = [...relsIn('decoders/meteor'), ...relsIn('sat')];
    const expected = METEOR_PORTS.reduce((n, p) => n + p.files.length, 0) + METEOR_OWN_FILES.length - 1;
    expect(rels.length).toBeGreaterThanOrEqual(expected);
    const problems = [];
    const kinds = Object.fromEntries(rels.map(rel => [rel, meteorHeaderKind(read(rel), problems)]));
    expect(problems).toEqual([]);
    expect(rels.filter(rel => kinds[rel] === null)).toEqual([]);
    for (const port of METEOR_PORTS) {
      const ported = rels.filter(rel => kinds[rel] === `port:${port.component}`).sort();
      expect(ported, port.component).toEqual(port.files.map(f => portRel(port, f)).sort());
    }
    for (const rel of METEOR_OWN_FILES) expect(meteorHeaderKind(read(rel)), rel).toBe('own');
  });

  it('no port header names meteor_decode’s ecc/viterbi or ecc/rs as an upstream file', () => {
    for (const port of METEOR_PORTS) {
      for (const file of port.files) {
        const first = read(portRel(port, file)).split('\n')[0];
        expect(first, file).not.toMatch(/ecc\/(viterbi|rs)/);
      }
    }
  });

  it('no file under meteor/, sat/ or fec/, nor tleFetch.js, names a copyleft or forbidden source', () => {
    const rels = [...relsIn('decoders/meteor'), ...relsIn('sat'), ...relsIn('decoders/fec'), 'tleFetch.js'];
    expect(rels.length).toBeGreaterThanOrEqual(20);
    expect(rels.flatMap(rel => meteorForbiddenFindings(rel, read(rel)))).toEqual([]);
  });

  it('the notice file has the three blocks with the copyright lines, the app paths and MIT, and THIRD_PARTY their rows', async () => {
    const notices = readFileSync(path.join(ROOT, 'public/third-party-licenses.txt'), 'utf8');
    const blocks = notices.split(/^-{20,}$/m);
    const { THIRD_PARTY } = await import('@/content/about.js');
    for (const port of METEOR_PORTS) {
      const block = blocks.find(b => b.includes(`Component:  ${port.component}\n`)) ?? '';
      expect(block, port.component).toContain(`https://github.com/${port.repo}`);
      expect(block, port.component).toContain(port.commit);
      expect(block, port.component).toMatch(/Licence:\s+MIT/);
      // The copyright lines verbatim (the notice wraps long lines: compare with the whitespace folded).
      const folded = block.replace(/\s+/g, ' ');
      for (const line of port.copyright) expect(folded, port.component).toContain(line.slice('// '.length));
      // Every ported file by its app path (the directory once, then the file names).
      const dirs = [...new Set(port.files.map(f => `${port.dir}${f.slice(0, f.lastIndexOf('/') + 1)}`))];
      for (const dir of dirs) expect(folded, port.component).toContain(dir);
      for (const file of port.files) expect(folded, `${port.component}: ${file}`).toMatch(new RegExp(`\\b${file.slice(file.lastIndexOf('/') + 1).replace('.', '\\.')}\\b`));
      const row = THIRD_PARTY.find(r => r.name === port.component);
      expect(row, port.component).toMatchObject({ licence: 'MIT', url: `https://github.com/${port.repo}` });
      expect(row.holder, port.component).toContain(port.component === 'satellite.js' ? 'Shashwat Kandadai' : '2021 dbdexter-dev');
    }
    expect(notices).toContain('Permission is hereby granted, free of charge');
  });

  it('the rules fire (positive probes)', () => {
    const [demod, , sat] = METEOR_PORTS;
    const demodHead = '// Ported from dbdexter-dev/meteor_demod (MIT licence) dsp/agc.c, dsp/agc.h @bf8f6eb.\n// Copyright © 2021 dbdexter-dev\n// Modified by Grzegorz Zając for ATS Mini Controller (2026): JS.\n';
    expect(meteorHeaderKind(demodHead)).toBe('port:meteor_demod');
    expect(meteorHeaderKind('// Ported from dbdexter-dev/meteor_decode (MIT licence) jpeg/{huffman,jpeg}.{c,h} @e7ca456.\n// Copyright © 2021 dbdexter-dev\n// Modified by Grzegorz Zając for ATS Mini Controller (2026): JS.\n')).toBe('port:meteor_decode');
    expect(meteorHeaderKind('// Ported from dbdexter-dev/meteor_decode (MIT licence) jpeg/jpeg.c, jpeg/huffman.h @e7ca456.\n// Copyright © 2021 dbdexter-dev\n// Modified by Grzegorz Zając for ATS Mini Controller (2026): JS.\n')).toBe('port:meteor_decode');
    expect(meteorHeaderKind(`${DECODER_HEADER}\n// CCSDS 131.0-B\n`)).toBe('own');
    const why = [];
    expect(meteorHeaderKind('// Ported from dbdexter-dev/meteor_decode (MIT licence) ecc/viterbi.c @e7ca456.\n// Copyright © 2021 dbdexter-dev\n// Modified by Grzegorz Zając for ATS Mini Controller (2026): JS.\n', why)).toBe(null);
    expect(why).toEqual(['meteor_decode: names ecc/viterbi.c']);
    expect(meteorHeaderKind('// Ported from dbdexter-dev/meteor_decode (MIT licence) ecc/rs.c @e7ca456.\n// Copyright © 2021 dbdexter-dev\n// Modified by Grzegorz Zając for ATS Mini Controller (2026): JS.\n')).toBe(null);
    expect(meteorHeaderKind('// Ported from dbdexter-dev/meteor_decode (MIT licence) main.c @e7ca456.\n// Copyright © 2021 dbdexter-dev\n// Modified by Grzegorz Zając for ATS Mini Controller (2026): JS.\n')).toBe(null);
    expect(meteorHeaderKind(demodHead.replace('@bf8f6eb', '@0000000'))).toBe(null);
    expect(meteorHeaderKind(demodHead.replace('(MIT licence) ', ''))).toBe(null);
    expect(meteorHeaderKind(demodHead.replace('© 2021 dbdexter-dev', '© 2021 dbdexter'))).toBe(null);
    expect(meteorHeaderKind(demodHead.replace(/\/\/ Modified.*\n/, ''))).toBe(null);
    const satHead = `// Ported from shashwatak/satellite-js (MIT licence) src/io.ts, src/propagation/{initl,sgp4}.ts @6abedb0.\n${sat.copyright.join('\n')}\n// Modified by Grzegorz Zając for ATS Mini Controller (2026): JS.\n${sat.credit} (link).\n`;
    expect(meteorHeaderKind(satHead)).toBe('port:satellite.js');
    expect(meteorHeaderKind(satHead.replace(/\/\/ SGP4 after.*\n/, ''))).toBe(null);
    expect(meteorHeaderKind(satHead.replace('src/io.ts', 'src/propagation/propagate.ts'))).toBe(null);
    expect(meteorHeaderKind(satHead.replace('@6abedb0', '@57fef13'))).toBe(null);
    expect(meteorHeaderKind(satHead.replace(/\/\/ Copyright © 2012–2016 Brandon Rhodes\n/, ''))).toBe(null);
    expect(demod.files.length).toBe(5);
    for (const word of ['SatDump', 'meteor_qpsk', 'gr-satellites', 'gr-lrpt', 'medet', 'libpredict', 'gpredict', 'pyorbital', 'OOTK', 'check-for-decay', 'GPL', 'LGPL', 'AGPL-3.0']) {
      expect(meteorForbiddenFindings('x.js', `// after ${word}\n`), word).toHaveLength(1);
    }
    expect(meteorForbiddenFindings('x.js', `${DECODER_HEADER}\n// Spacetrack Report No. 3; CCSDS 131.0-B\n`)).toEqual([]);
  });
});

describe('R8xx IF filter provenance', () => {
  // The clean-room files: new work, no Apache notice, and the
  // statement of how they were written.
  const CLEAN_ROOM = [
    'src/sdr/tuner/r8xx-filter.js',
    'src/sdr/dsp/filter-response.js',
    'src/sdr/device/filter-measurement.js',
    'src/features/sdr/SdrSettingsRail/TunerFilterDialog.js',
    'src/features/sdr/SdrSettingsRail/TunerFilterDialog.module.scss',
  ];
  const HEADER = [
    '// Clean-room implementation of the R8xx IF-filter control, written from a',
    '// specification built on the Rafael Micro R820T2 Register Description, the',
    '// R820T datasheet and the Realtek RTL2832U datasheet. No GPL/LGPL driver',
    '// source was consulted.',
  ].join('\n');

  it('opens every new file with the clean-room header', () => {
    for (const rel of CLEAN_ROOM) {
      const text = readFileSync(path.join(ROOT, rel), 'utf8');
      expect(text.startsWith(HEADER), rel).toBe(true);
      expect(text.slice(0, 1500), rel).not.toMatch(/Apache License/);
    }
  });

  it('says in the two derived files that the R8xx setBandwidth is now the clean-room one', () => {
    for (const rel of ['src/sdr/tuner/r8xx-base.js', 'src/sdr/device/rtl2832u.js']) {
      const head = readFileSync(path.join(ROOT, rel), 'utf8').slice(0, 1500);
      expect(head, rel).toMatch(/setBandwidth (below )?is (now )?the clean-room implementation/);
      expect(head, rel).not.toMatch(/Until a clean-room setBandwidth lands|removed for its GPL origin/);
    }
  });
});

describe('R8xx mux table', () => {
  // Renaming the table's members must not move a single bit: reg 0x17 bit 3,
  // reg 0x1a bits 7:6 + 1:0 and reg 0x1b as before, per band row.
  it('programs the same mux registers per band', async () => {
    const { R8xxBase } = await import('@/sdr/tuner/r8xx-base.js');
    const writes = [];
    const tuner = new R8xxBase({ setI2CReg: async (addr, reg, value) => { writes.push([reg, value]); } });
    const muxRegs = async loHz => {
      writes.length = 0;
      await tuner.setMux(loHz);
      return Object.fromEntries(writes.filter(([reg]) => [0x17, 0x1a, 0x1b].includes(reg)).map(([reg, value]) => [reg, value]));
    };
    // Init defaults: 0x17 = 0x30, 0x1a = 0x60, 0x1b = 0x00.
    expect(await muxRegs(30e6)).toEqual({ 0x17: 0x38, 0x1a: 0x22, 0x1b: 0xdf });
    expect(await muxRegs(100e6)).toEqual({ 0x17: 0x30, 0x1a: 0x22, 0x1b: 0x34 });
    expect(await muxRegs(320e6)).toEqual({ 0x17: 0x30, 0x1a: 0x61, 0x1b: 0x00 });
    expect(await muxRegs(600e6)).toEqual({ 0x17: 0x30, 0x1a: 0x60, 0x1b: 0x00 });
  });
});

describe('About page licence credits', () => {
  it('links the plain-text licence file without a locale prefix and lists the RTL-SDR origins', () => {
    renderWithIntl(<AboutView faqs={[]} structuredData={{}} />);
    const link = screen.getByRole('link', { name: 'Third-party licences (full texts)' });
    // A .txt in public/ lives at the site root; the locale-aware Link would
    // send it to /en/third-party-licenses.txt, a 404.
    expect(link.getAttribute('href')).toBe('/third-party-licenses.txt');
    // ExternalLink appends "(opens in a new tab)" to each package name
    // (jsdom drops the space before it, hence the \s*).
    const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const [name, href] of [
      ['rtlsdrjs', 'https://github.com/sandeepmistry/rtlsdrjs'],
      ['Radio Receiver (radioreceiver)', 'https://github.com/google/radioreceiver'],
      ['webrtlsdr', 'https://github.com/jtarrio/webrtlsdr'],
      ['jtarrio/signals', 'https://github.com/jtarrio/signals'],
    ]) {
      const pkg = screen.getByRole('link', { name: new RegExp(`^${escape(name)}\\s*\\(opens in a new tab\\)$`) });
      expect(pkg.getAttribute('href'), name).toBe(href);
    }
  });

  // The Aviation data comes from OurAirports, public domain
  // (Unlicense). No attribution is required; it is listed anyway, as data.
  it('lists the OurAirports data with its public-domain licence', () => {
    renderWithIntl(<AboutView faqs={[]} structuredData={{}} />);
    const pkg = screen.getByRole('link', { name: /^OurAirports\s*\(opens in a new tab\)$/ });
    expect(pkg.getAttribute('href')).toBe('https://ourairports.com/data/');
    const licence = screen.getByRole('link', { name: /^Unlicense \(public domain\)\s*\(opens in a new tab\)$/ });
    expect(licence.getAttribute('href')).toBe('https://unlicense.org/');
  });
});

describe('OurAirports data notice', () => {
  it('carries a data block naming the source, the licence and where the data lives', () => {
    const notices = readFileSync(path.join(ROOT, 'public/third-party-licenses.txt'), 'utf8');
    const block = notices.split(/^-{20,}$/m).find(b => b.includes('Component:  OurAirports')) ?? '';
    expect(block).toContain('Source:     https://ourairports.com/data/');
    expect(block).toMatch(/Licence:\s+The Unlicense \(public domain\)/);
    expect(block).toContain('public/data/aviation/v1/');
    expect(block).toContain('scripts/build-aviation-data.mjs');
    expect(block).toMatch(/data, not code/i);
  });
});

describe('Natural Earth data notice', () => {
  it('carries a data block naming the release, the public-domain terms and where the data lives', () => {
    const notices = readFileSync(path.join(ROOT, 'public/third-party-licenses.txt'), 'utf8');
    const block = notices.split(/^-{20,}$/m).find(b => b.includes('Component:  Natural Earth')) ?? '';
    expect(block).toContain('https://www.naturalearthdata.com/');
    expect(block).toContain('5.1.2');
    expect(block).toMatch(/Licence:\s+Public domain, https:\/\/www\.naturalearthdata\.com\/about\/terms-of-use\//);
    for (const layer of ['ne_50m_land', 'ne_50m_coastline', 'ne_50m_admin_0_boundary_lines_land']) expect(block).toContain(layer);
    expect(block).toContain('public/data/map/v1/ne50m.json');
    expect(block).toContain('scripts/build-map-data.mjs');
    expect(block).toMatch(/data, not code/i);
  });

  it('is listed on the About page as public-domain data', async () => {
    const { THIRD_PARTY } = await import('@/content/about.js');
    const row = THIRD_PARTY.find(r => r.name.startsWith('Natural Earth'));
    expect(row).toMatchObject({ url: 'https://www.naturalearthdata.com/', licence: 'Public domain', licenceUrl: 'https://www.naturalearthdata.com/about/terms-of-use/' });
  });
});

// A com double that records what the device layer writes. Only the calls
// setSampleRate / setTunerBandwidth reach are implemented, so a path that
// starts touching something else fails loudly instead of passing quietly.
function recordingCom() {
  const log = [];
  return {
    log,
    beginControlTransfer: async () => { log.push(['lock']); },
    endControlTransfer: () => { log.push(['unlock']); },
    setDemodReg: async (page, addr, value, len) => { log.push(['demod', page, addr, value, len]); },
    setUsbReg: async (addr, value, len) => { log.push(['usb', addr, value, len]); },
    adjustForSampleRate: rate => { log.push(['adjust', rate]); },
    openI2C: async () => { log.push(['i2c-open']); },
    closeI2C: async () => { log.push(['i2c-close']); },
  };
}

// The demod IF lives in page 1 registers 0x19-0x1b (setIfFrequency).
const ifWrites = log => log.filter(([kind, page, addr]) => kind === 'demod' && page === 1 && addr >= 0x19 && addr <= 0x1b);

function deviceWithTuner(tuner) {
  const com = recordingCom();
  const device = new RTL2832U(com);
  device.tuner = tuner;
  device.centerFrequency = 100_000_000;
  return { device, com };
}

describe('RTL2832U tuner bandwidth plumbing', () => {
  // Between the GPL algorithm's removal and the clean-room replacement the
  // R8xx tuner has no setBandwidth: it keeps the fixed IF filter open()
  // programs, and every bandwidth path must still resolve.
  it('resolves for a tuner without setBandwidth and leaves the tuner and the IF alone', async () => {
    const calls = [];
    const tuner = {
      setFrequency: async hz => { calls.push(['setFrequency', hz]); return hz; },
      getIntermediateFrequency: () => { calls.push(['getIF']); return 3_570_000; },
    };
    const { device, com } = deviceWithTuner(tuner);

    await expect(device.setTunerBandwidth(1_000_000)).resolves.toBeUndefined();
    await expect(device.setSampleRate(2_048_000)).resolves.toBe(2_048_000);

    // The choice is still recorded, so a tuner that gains setBandwidth (or a
    // later sample-rate change) picks it up.
    expect(device.userBandwidth).toBe(1_000_000);
    expect(calls).toEqual([]);
    expect(com.log.some(([kind]) => kind === 'i2c-open')).toBe(false);
    expect(ifWrites(com.log)).toEqual([]);
    // The sample rate itself was programmed (resampler ratio high/low words).
    expect(com.log.filter(([kind, , addr]) => kind === 'demod' && (addr === 0x9f || addr === 0xa1))).toHaveLength(2);
  });

  it('auto-tracking (0) after a sample-rate change also resolves without setBandwidth', async () => {
    const { device, com } = deviceWithTuner({
      setFrequency: async hz => hz,
      getIntermediateFrequency: () => 3_570_000,
    });
    await device.setTunerBandwidth(0);
    await device.setSampleRate(2_400_000);
    expect(device.userBandwidth).toBe(0);
    expect(com.log.some(([kind]) => kind === 'i2c-open')).toBe(false);
    expect(ifWrites(com.log)).toEqual([]);
  });

  // The contract a tuner with setBandwidth relies on: program the filter,
  // retune the LO with the repeater still open, then move the demod IF to
  // the tuner's (possibly new) IF. The stub's IF value is arbitrary.
  it('calls setBandwidth then setFrequency inside one I2C window, then reprograms the demod IF', async () => {
    const order = [];
    const com = recordingCom();
    const device = new RTL2832U(com);
    let ifHz = 3_570_000;
    device.tuner = {
      setBandwidth: async hz => { order.push(['setBandwidth', hz, com.log.at(-1)[0]]); ifHz = 2_000_000; return ifHz; },
      setFrequency: async hz => { order.push(['setFrequency', hz, com.log.at(-1)[0]]); return hz; },
      getIntermediateFrequency: () => ifHz,
    };
    device.centerFrequency = 145_500_000;

    await device.setTunerBandwidth(1_000_000);

    expect(order).toEqual([
      ['setBandwidth', 1_000_000, 'i2c-open'],
      ['setFrequency', 145_500_000, 'i2c-open'],
    ]);
    const kinds = com.log.map(([kind]) => kind);
    const closeAt = kinds.indexOf('i2c-close');
    expect(kinds.indexOf('i2c-open')).toBeLessThan(closeAt);
    // The demod IF follows the tuner's new IF, after the repeater closed.
    const writes = ifWrites(com.log);
    expect(writes).toHaveLength(3);
    expect(com.log.indexOf(writes[0])).toBeGreaterThan(closeAt);
    const xtal = device.getXtalFrequency();
    const multiplier = Math.floor(-1 * (2_000_000 * (1 << 22)) / xtal);
    expect(writes.map(([, , , value]) => value)).toEqual([
      (multiplier >> 16) & 0x3f,
      (multiplier >> 8) & 0xff,
      multiplier & 0xff,
    ]);
  });
});

// The clean-room R8xx IF filter's plumbing. Stub tuners
// record what the device asks; one case drives the real R820T.
describe('RTL2832U tuner bandwidth plumbing (IF filter)', () => {
  function stubTuner({ ifHz = 3_570_000 } = {}) {
    const calls = [];
    let currentIf = ifHz;
    let state = { loLimited: false };
    return {
      calls,
      setBandwidth: async (hz, opts) => {
        calls.push(['setBandwidth', hz, opts]);
        return { mode: 'default', ifHz: currentIf };
      },
      setFrequency: async hz => { calls.push(['setFrequency', hz]); return hz; },
      getIntermediateFrequency: () => currentIf,
      getBandwidthState: () => state,
      pllFrequencyFor: hz => hz,
      getMinimumFrequency: () => 24_000_000,
      open: async () => { calls.push(['open']); },
      close: async () => { calls.push(['close']); },
      setAutoGain: async () => { calls.push(['setAutoGain']); },
      setManualGain: async () => {},
      setFilterTable: (table, ctx) => { calls.push(['setFilterTable', table, ctx]); return { accepted: true, reason: null }; },
      setState: next => { state = next; },
      setIf: hz => { currentIf = hz; },
    };
  }

  it('Auto: a rate change hands the tuner 0 with the rate and the centre', async () => {
    const tuner = stubTuner();
    const { device } = deviceWithTuner(tuner);
    await device.setSampleRate(2_400_000);
    expect(tuner.calls[0]).toEqual(['setBandwidth', 0, { sampleRate: 2_400_000, centerHz: 100_000_000 }]);
    expect(tuner.calls[1]).toEqual(['setFrequency', 100_000_000]);
  });

  it('records the bandwidth in direct sampling and re-applies it on the way out without tuning the HF frequency', async () => {
    const tuner = stubTuner();
    const { device } = deviceWithTuner(tuner);
    device.directSamplingMethod = DirectSampling.Q;
    device.directSampling = DirectSampling.Q;
    device.centerFrequency = 7_000_000;
    await device.setTunerBandwidth(2_000_000);
    expect(device.userBandwidth).toBe(2_000_000);
    expect(tuner.calls).toEqual([]);
    await device.setCenterFrequency(100_000_000);
    const bw = tuner.calls.filter(([name]) => name === 'setBandwidth');
    expect(bw).toHaveLength(1);
    expect(bw[0][1]).toBe(2_000_000);
    expect(tuner.calls.filter(([name]) => name === 'setFrequency')).toEqual([['setFrequency', 100_000_000]]);
    expect(tuner.calls.findIndex(([name]) => name === 'open')).toBeLessThan(tuner.calls.findIndex(([name]) => name === 'setBandwidth'));
  });

  it('refuses a bad width before recording it', async () => {
    const { device } = deviceWithTuner(stubTuner());
    await expect(device.setTunerBandwidth(-5)).rejects.toMatchObject({ type: 'InvalidParameter' });
    await expect(device.setTunerBandwidth('1e6')).rejects.toMatchObject({ type: 'InvalidParameter' });
    expect(device.userBandwidth).toBe(0);
  });

  it('re-applies the bandwidth once after a filter table and returns the tuner’s verdict', async () => {
    const tuner = stubTuner();
    const { device } = deviceWithTuner(tuner);
    device.userBandwidth = 1_000_000;
    const info = await device.setTunerFilterTable({ v: 1 }, { eepromHash: 'abc' });
    expect(info).toEqual({ accepted: true, reason: null });
    expect(tuner.calls.filter(([name]) => name === 'setFilterTable')).toEqual([['setFilterTable', { v: 1 }, { eepromHash: 'abc' }]]);
    expect(tuner.calls.filter(([name]) => name === 'setBandwidth')).toHaveLength(1);
    // A tuner that takes no table says so.
    const plain = deviceWithTuner({ setFrequency: async hz => hz, getIntermediateFrequency: () => 3_570_000 }).device;
    expect(await plain.setTunerFilterTable({ v: 1 })).toEqual({ accepted: false, reason: 'unsupported' });
  });

  // The real R820T behind the device: a measured IF of 5 MHz, then a tune
  // near the top of the range (1766 + 5 MHz would pass the 1770 MHz LO).
  it('re-decides the IF under the LO ceiling on a tune and re-centres it on the way back', async () => {
    const { R820T } = await import('@/sdr/tuner/r820t.js');
    const bitrev = b => Number.parseInt(b.toString(2).padStart(8, '0').split('').reverse().join(''), 2);
    const com = {
      ...recordingCom(),
      setGpioOutput: async () => {}, setGpioBit: async () => {},
      setI2CReg: async () => {},
      setI2CRegBuffer: async () => {},
      getI2CReg: async () => 0x69,
      getI2CRegBuffer: async (addr, reg, len) => {
        const logical = new Uint8Array(len);
        if (len >= 3) logical[2] = 0x40;
        if (len >= 5) logical[4] = 6;
        return logical.map(bitrev);
      },
      getDeviceStrings: () => ({}),
    };
    const tuner = new R820T(com);
    await tuner.open();
    tuner.setFilterTable({
      v: 1, algo: 1, tuner: 'R820T', measuredAt: 'x', calCode: 6, fingerprint: null,
      configs: [{ filtBw: 0, filtCode: 0, hpf: 9, lowHz: 2_000_000, highHz: 8_000_000, low1Hz: 2_500_000, high1Hz: 7_500_000 }],
    });
    const device = new RTL2832U(com);
    device.tuner = tuner;
    device.sampleRate = 2_400_000;
    device.userBandwidth = 4_000_000;
    await device.setCenterFrequency(100_000_000);
    await device.setTunerBandwidth(4_000_000);
    expect(tuner.getIntermediateFrequency()).toBe(5_000_000);

    const setBandwidth = vi.spyOn(tuner, 'setBandwidth');
    com.log.length = 0;
    await expect(device.setCenterFrequency(1_766_000_000)).resolves.toBeGreaterThan(1_765_000_000);
    expect(setBandwidth).toHaveBeenCalledWith(4_000_000, { sampleRate: 2_400_000, centerHz: 1_766_000_000 });
    expect(tuner.getIntermediateFrequency()).toBe(4_000_000);
    expect(tuner.getBandwidthState()).toMatchObject({ loLimited: true });
    // The demod IF followed, after the repeater closed.
    const writes = ifWrites(com.log);
    expect(writes.length).toBeGreaterThanOrEqual(3);
    expect(com.log.indexOf(writes[0])).toBeGreaterThan(com.log.map(([k]) => k).lastIndexOf('i2c-close'));

    setBandwidth.mockClear();
    await device.setCenterFrequency(100_000_000);
    expect(setBandwidth).toHaveBeenCalledWith(4_000_000, { sampleRate: 2_400_000, centerHz: 100_000_000 });
    expect(tuner.getIntermediateFrequency()).toBe(5_000_000);
    // An unremarkable tune does not touch the filter.
    setBandwidth.mockClear();
    await device.setCenterFrequency(145_000_000);
    expect(setBandwidth).not.toHaveBeenCalled();
  });
});

describe('Radio pause tokens and the start-time bandwidth fallback', () => {
  const gel = () => new Promise(resolve => setTimeout(resolve, 0));

  it('resumes only after every holder released; stop() releases all', async () => {
    const radio = new Radio();
    let reads = 0;
    radio.device = {
      readSamples: async () => { reads += 1; await gel(); return { data: new Uint8Array(64), frequency: 1, sampleRate: 2_048_000 }; },
      close: async () => {},
    };
    radio.state = 2; // RadioState.Running
    radio.streamingLoop = radio.runStreamingLoop();
    await new Promise(resolve => setTimeout(resolve, 10));
    const a = radio.pauseStreaming();
    const b = radio.pauseStreaming();
    expect(await radio.whenParked({ timeoutMs: 500 })).toBe(true);
    const held = reads;
    radio.resumeStreaming(a);
    radio.resumeStreaming(Symbol('stranger'));
    radio.resumeStreaming();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(reads).toBe(held);
    expect(radio.isStreamPaused()).toBe(true);
    radio.resumeStreaming(b);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(reads).toBeGreaterThan(held);
    radio.pauseStreaming();
    radio.pauseStreaming();
    await radio.stop();
    expect(radio.isStreamPaused()).toBe(false);
    expect(radio.device).toBe(null);
  });

  it('times out whenParked while a read never returns', async () => {
    const radio = new Radio();
    radio.device = { readSamples: () => new Promise(() => {}), close: async () => {} };
    radio.streamingLoop = radio.runStreamingLoop();
    radio.pauseStreaming();
    expect(await radio.whenParked({ timeoutMs: 30 })).toBe(false);
  });

  it('falls back to Auto when the device refuses the stored bandwidth, and says so', async () => {
    const { RadioError } = await import('@/sdr/errors.js');
    const widths = [];
    const fake = {
      setHfUpconverter: async () => ({ retuned: false }),
      setDirectSamplingMethod: async () => {},
      setSampleRate: async () => {},
      getSampleRate: () => 2_400_000,
      setCenterFrequency: async hz => hz,
      setGain: async () => {},
      getTuner: () => ({}),
      setTunerFilterTable: async () => ({ accepted: true, reason: null }),
      setTunerBandwidth: async hz => {
        widths.push(hz);
        if (hz !== 0) throw RadioError.invalidParameter('bandwidth', 'test');
      },
      setAgcMode: async () => {},
      setFrequencyCorrection: async () => {},
      enableBiasTee: async () => {},
      resetBuffer: async () => {},
      readSamples: () => new Promise(() => {}),
      close: async () => {},
    };
    const open = vi.spyOn(RTL2832U, 'open').mockResolvedValue(fake);
    try {
      const radio = new Radio({ sampleRate: 2_400_000 });
      await radio.setTunerBandwidth(7_000_000);
      const events = [];
      radio.addEventListener('radio', e => events.push(e.detail));
      await radio.start({});
      expect(radio.isRunning()).toBe(true);
      expect(widths).toEqual([7_000_000, 0]);
      expect(radio.pendingTunerBandwidth).toBe(0);
      expect(events.filter(e => e.type === 'warning')).toEqual([expect.objectContaining({ code: 'tuner-bandwidth-reset' })]);
      radio.stopRequested = true;
      radio.releaseAllPauses();
    } finally {
      open.mockRestore();
    }
  });
});

// Every file of the seven
// decoders and the HDLC core is own code with its header and a line naming
// what it follows; none carries a copyleft notice or names a copyleft
// decoder as its source.
describe('CW, RTTY, SSTV, FT8, tones, APRS and AIS decoder files', () => {
  const DIRS = ['cw', 'rtty', 'sstv', 'ft8', 'tones', 'aprs', 'ais', 'hdlc'];
  const files = DIRS.flatMap(dir => {
    const at = path.join(ROOT, 'src/sdr/decoders', dir);
    return readdirSync(at).filter(name => name.endsWith('.js')).map(name => path.join(at, name));
  });

  it('there are files in every directory', () => {
    for (const dir of DIRS) expect(files.some(f => f.includes(`/decoders/${dir}/`)), dir).toBe(true);
  });

  it.each(files.map(f => [path.relative(ROOT, f), f]))('%s opens with the own-code header and no copyleft notice', (_, file) => {
    const text = readFileSync(file, 'utf8');
    expect(text.split('\n')[0]).toBe('// App code (not a port).');
    expect(text).not.toMatch(/GNU (Lesser |Affero )?General Public License|SPDX-License-Identifier:\s*(A|L)?GPL/i);
    expect(text).not.toMatch(/\b(?:port|translation|derived) (?:of|from) (?:direwolf|multimon-ng|rtl_433|AIS-catcher|rtl-ais|gnuais|fldigi|WSJT-X|dump1090|readsb|acarsdec)\b/i);
  });
});

// The navaid, distress-beacon, packet, selcall and beacon decoders are own
// code written from public standards, with no third-party code at all. Every
// file of vor/, sarsat/, elt/, packet9600/, ncdxf/, selcall/ and morse/ opens
// with the app-code line and a comment block naming what it follows; none
// names a copyleft project or licence (decoders other people wrote are never
// opened, ideas only). The notice file and THIRD_PARTY are what they were at
// before these decoders: they add no third-party code.
const OWN_CODE_DIRS = Object.freeze(['vor', 'sarsat', 'elt', 'packet9600', 'ncdxf', 'selcall', 'morse']);
const OWN_CODE_STANDARD = /ICAO|Annex 10|ETSI|EN 300|Cospas|C\/S T\.|G3RUH|TAPR|AX\.25|NCDXF|IARU|ITU-R|M\.1677|M\.257|textbook|ncdxf\.org/;
// The forbidden names ("gr-" is GNU Radio's module prefix, gr-satellites and the like).
const OWN_CODE_FORBIDDEN = /SDRangel|direwolf|multimon|dec406|\bgr-|fldigi|\bL?GPL\b/i;
// Re-recorded when the EiBi data credit was added (a data block; no code).
const NOTICES_SHA256 = 'fe42ec2be97fd710fc0f9e1f66e118a0d9ead2f684ed0825671ac7ad07292ad2';
const THIRD_PARTY_SHA256 = '0ca1ba5dc3f9874a9c0ff4733eacd6ca152f281195efdc8dc9697ef026a94830';

/** The opening block of `//` lines of a file. */
const openingBlock = text => {
  const lines = text.split('\n');
  const end = lines.findIndex(line => !line.startsWith('//'));
  return lines.slice(0, end === -1 ? lines.length : end);
};

/** Findings for one of these decoder files (`allowed` strips the allow-list comment lines before the name scan). */
function ownCodeFindings(rel, text) {
  const out = [];
  const block = openingBlock(text);
  if (block[0] !== '// App code (not a port).') out.push(`${rel}: header`);
  if (block.length < 2 || !OWN_CODE_STANDARD.test(block.join('\n'))) out.push(`${rel}: standard line`);
  const scanned = text.split('\n').filter(line => !/^\/\/ (?:Allow-list|Allow list):/i.test(line)).join('\n');
  const hit = scanned.match(OWN_CODE_FORBIDDEN);
  if (hit) out.push(`${rel}: names ${hit[0]}`);
  return out;
}

describe('Navaid, distress-beacon, packet, selcall and beacon decoder files', () => {
  const root = path.join(ROOT, 'src/sdr/decoders');

  it('every file of the seven directories opens with the app-code line and a standard, and names no copyleft project', () => {
    const findings = OWN_CODE_DIRS.flatMap(dir => {
      const files = walk(path.join(root, dir)).filter(f => /\.(js|mjs)$/.test(f));
      expect(files.length, dir).toBeGreaterThanOrEqual(1);
      return files.map(f => ownCodeFindings(path.relative(root, f), readFileSync(f, 'utf8')));
    }).flat();
    expect(findings).toEqual([]);
  });

  it('the rules fire (positive probes)', () => {
    const h = '// App code (not a port).';
    expect(ownCodeFindings('load.js', `${h}\n// The lazy module.\n`)).toEqual(['load.js: standard line']);
    expect(ownCodeFindings('load.js', `${h}\n// ICAO Annex 10: the lazy module.\n`)).toEqual([]);
    expect(ownCodeFindings('x.js', `// Some code.\n// ICAO Annex 10\n`)).toEqual(['x.js: header']);
    expect(ownCodeFindings('x.js', `${h}\n// Some notes\n`)).toEqual(['x.js: standard line']);
    expect(ownCodeFindings('x.js', `${h}\n`)).toEqual(['x.js: standard line']);
    expect(ownCodeFindings('x.js', `${h}\n// ICAO Annex 10 Vol I.\n`)).toEqual([]);
    for (const name of ['SDRangel', 'direwolf', 'multimon-ng', 'dec406', 'gr-satellites', 'fldigi', 'GPL', 'LGPL']) {
      const found = ownCodeFindings('x.js', `${h}\n// ICAO Annex 10.\n// like ${name} does\n`);
      expect(found, name).toHaveLength(1);
      expect(found[0].toLowerCase(), name).toContain('x.js: names ');
    }
    // The allow-list comment is the one place a name may stand (a pin's own list of what is forbidden).
    expect(ownCodeFindings('x.js', `${h}\n// ICAO Annex 10.\n// Allow-list: GPL\n`)).toEqual([]);
    // Words that merely contain the letters are not names.
    expect(ownCodeFindings('x.js', `${h}\n// ICAO Annex 10.\nconst program = 1; const grid = 2; const regr = 3;\n`)).toEqual([]);
  });

  it('there is no third-party code: the notice file and THIRD_PARTY are what they were before these decoders', async () => {
    const { createHash } = await import('node:crypto');
    const { THIRD_PARTY } = await import('@/content/about.js');
    const sha = data => createHash('sha256').update(data).digest('hex');
    expect(sha(readFileSync(path.join(ROOT, 'public/third-party-licenses.txt')))).toBe(NOTICES_SHA256);
    expect(sha(JSON.stringify(THIRD_PARTY))).toBe(THIRD_PARTY_SHA256);
    // Positive control: the hash moves with a byte.
    expect(sha(`${JSON.stringify(THIRD_PARTY)} `)).not.toBe(THIRD_PARTY_SHA256);
  });
});

// DMR Tier II/III signalling and SSR Mode A/C are clean-room decodings
// written from ETSI TS 102 361-1/-2/-4 and ICAO Annex 10 Vol. IV.
// Every file under dmr/ and adsb/modeac.js opens with its
// three-line clean-room header; the edited adsb files keep their ADS-B
// header and add a Mode A/C Spec line; every new fec/ and tdma/ file opens
// with the own-code line and a textbook line; the generators carry the
// same app-code headers and name the specs they read. None names a forbidden
// decoder or licence. The notice file and THIRD_PARTY are what they were
// before: these decoders add no third-party code (hashes equal the
// pins above, taken 2026-10-30).
const DMR_HEADER = Object.freeze([
  '// Clean-room implementation of DMR Tier II/III signalling decoding, written',
  '// from a specification built on ETSI TS 102 361-1/-2/-4',
  '// and textbooks. No GPL/LGPL decoder source was consulted.',
]);
const MODEAC_HEADER = Object.freeze([
  '// Clean-room implementation of SSR Mode A/C reply detection, written',
  '// from a specification built on ICAO Annex 10 Vol. IV and detection',
  '// theory textbooks. No GPL/LGPL decoder source was consulted.',
]);
const ADSB_HEADER = Object.freeze([
  '// Clean-room implementation of ADS-B / Mode S decoding, written',
  '// from a specification built on ICAO Annex 10 Vol. IV and Doc 9871',
  '// and textbooks. No GPL/LGPL decoder source was consulted.',
]);
const FEC_FILES = Object.freeze(['blockCode', 'bptc', 'crc', 'lfsr', 'puncture']);
const TDMA_FILES = Object.freeze(['syncSearch', 'slotClock']);
const TEXTBOOK_LINE = /\bLin\b|Costello|Proakis|Peterson|Golomb|Elias|Cain|Massey|textbook/i;
// The banned names, case-insensitive. Hyphenated names
// come first so the probe reports the whole name; bare words that are also
// English substrings (osmo in cosmos) carry a boundary.
const HEADER_FORBIDDEN = /osmo-tetra|\bosmo\b|\btelive\b|tetra-kit|\bdsd-fme\b|\bdsd\b|\bop25\b|\bmmdvm\w*|dump1090|readsb|sdrtrunk|gophertrunk|vgpastor|\blgpl\b|\bagpl\b|\bgpl\b/i;

/** Findings for one file: header, textbook and name scans. */
function headerFindings(rel, text, { header, textbook = false }) {
  const out = [];
  const lines = text.split('\n');
  for (const [i, want] of header.entries()) {
    if (lines[i] !== want) { out.push(`${rel}: header line ${i + 1}`); break; }
  }
  if (textbook) {
    if (lines[0] !== '// App code (not a port).') out.push(`${rel}: header`);
    const block = openingBlock(text).join('\n');
    if (!TEXTBOOK_LINE.test(block)) out.push(`${rel}: textbook line`);
  }
  // The header's own "No GPL/LGPL …" sentence is the one place those
  // letters may stand (as in the first clean-room block's probe).
  const scanned = text.replace(/No GPL\/LGPL decoder source was consulted\./g, '');
  const hit = scanned.match(HEADER_FORBIDDEN);
  if (hit) out.push(`${rel}: names ${hit[0]}`);
  return out;
}

describe('DMR signalling and Mode A/C decoder files', () => {
  const root = path.join(ROOT, 'src/sdr/decoders');

  it('every dmr/ file opens with the DMR clean-room header and names no forbidden decoder', () => {
    const files = walk(path.join(root, 'dmr')).filter(f => f.endsWith('.js'));
    expect(files.length).toBeGreaterThanOrEqual(10);
    const findings = files.map(f => headerFindings(path.relative(root, f), readFileSync(f, 'utf8'), { header: DMR_HEADER })).flat();
    expect(findings).toEqual([]);
  });

  it('adsb/modeac.js opens with the Mode A/C header; the edited adsb files keep theirs and cite the Mode A/C specification', () => {
    const modeac = readFileSync(path.join(root, 'adsb/modeac.js'), 'utf8');
    expect(headerFindings('adsb/modeac.js', modeac, { header: MODEAC_HEADER })).toEqual([]);
    for (const name of ['decoder.js', 'aircraft.js']) {
      const text = readFileSync(path.join(root, 'adsb', name), 'utf8');
      expect(headerFindings(`adsb/${name}`, text, { header: ADSB_HEADER }), name).toEqual([]);
      expect(text, `${name}: the Spec line`).toMatch(/\/\/ Spec: the Mode A\/C clean-room specification/);
    }
  });

  it('the new fec/ and tdma/ files are own generic code with a textbook line, and name no forbidden decoder', () => {
    const rels = [...FEC_FILES.map(n => `fec/${n}.js`), ...TDMA_FILES.map(n => `tdma/${n}.js`)];
    expect(rels.map(n => walk(root).some(f => f.endsWith(n))).every(Boolean)).toBe(true);
    const findings = rels.map(rel => headerFindings(rel, readFileSync(path.join(root, rel), 'utf8'), { header: ['// App code (not a port).'], textbook: true })).flat();
    expect(findings).toEqual([]);
  });

  it('the generators carry the same app-code headers and name their clean-room specifications, and name no forbidden decoder', () => {
    for (const [file, spec] of [['tests/unit/helpers/dmrGen.js', /a second reading of the[\s/]+DMR clean-room specification/], ['tests/unit/helpers/modeacGen.js', /a second reading of[\s/]+the Mode A\/C clean-room specification/]]) {
      const text = readFileSync(path.join(ROOT, file), 'utf8');
      expect(text.split('\n')[0], `${file}: the app-code line`).toMatch(/^\/\/ App code \(not a port\)\./);
      expect(text, `${file}: the specification`).toMatch(spec);
      expect(text, `${file}: imports nothing from the decoders`).toMatch(/imports[\s/]+NOTHING from src\/sdr\/decoders/);
      expect(headerFindings(file, text, { header: [] })).toEqual([]);
    }
  });

  it('the rules fire (positive probes)', () => {
    const dmr = DMR_HEADER.join('\n');
    expect(headerFindings('x.js', `${dmr}\n`, { header: DMR_HEADER })).toEqual([]);
    expect(headerFindings('x.js', `// Some code.\n${DMR_HEADER[1]}\n${DMR_HEADER[2]}\n`, { header: DMR_HEADER })).toEqual(['x.js: header line 1']);
    expect(headerFindings('x.js', `${MODEAC_HEADER.join('\n')}\n`, { header: DMR_HEADER })).toEqual(['x.js: header line 1']);
    for (const name of ['osmo-tetra', 'telive', 'tetra-kit', 'DSD', 'dsd-fme', 'OP25', 'MMDVM', 'dump1090', 'readsb', 'SDRTrunk', 'GopherTrunk', 'vgpastor', 'GPL', 'LGPL']) {
      const found = headerFindings('x.js', `${dmr}\n// like ${name} does\n`, { header: DMR_HEADER });
      expect(found, name).toHaveLength(1);
      expect(found[0], name).toBe(`x.js: names ${name}`);
    }
    // Words that merely contain the letters are not names.
    expect(headerFindings('x.js', `${dmr}\nconst cosmos = 1; const mostly = 2;\n`, { header: DMR_HEADER })).toEqual([]);
  });

  it('there is no third-party code: the notice file and THIRD_PARTY are what they were before these decoders', async () => {
    const { createHash } = await import('node:crypto');
    const { THIRD_PARTY } = await import('@/content/about.js');
    const sha = data => createHash('sha256').update(data).digest('hex');
    expect(sha(readFileSync(path.join(ROOT, 'public/third-party-licenses.txt')))).toBe(NOTICES_SHA256);
    expect(sha(JSON.stringify(THIRD_PARTY))).toBe(THIRD_PARTY_SHA256);
    // Positive control: the hash moves with a byte.
    expect(sha(`${JSON.stringify(THIRD_PARTY)} `)).not.toBe(THIRD_PARTY_SHA256);
  });
});

// TETRA V+D signalling is a clean-room decoding written from ETSI EN 300
// 392-2. Every file under tetra/ opens with its
// three-line clean-room header; the generator carries the same header
// and names the specification it reads. None names a forbidden decoder or licence.
// The notice file and THIRD_PARTY are what they were before:
// TETRA adds no third-party code (hashes equal the pins above,
// taken 2026-10-30).
const TETRA_HEADER = Object.freeze([
  '// Clean-room implementation of TETRA V+D signalling decoding, written',
  '// from a specification built on ETSI EN 300 392-2',
  '// and textbooks. No GPL/LGPL decoder source was consulted.',
]);

describe('TETRA decoder files', () => {
  const root = path.join(ROOT, 'src/sdr/decoders');

  it('every tetra/ file opens with the TETRA clean-room header and names no forbidden decoder', () => {
    const files = walk(path.join(root, 'tetra')).filter(f => f.endsWith('.js'));
    expect(files.length).toBeGreaterThanOrEqual(10);
    const findings = files.map(f => headerFindings(path.relative(root, f), readFileSync(f, 'utf8'), { header: TETRA_HEADER })).flat();
    expect(findings).toEqual([]);
  });

  it('the generator carries the TETRA header and names its clean-room specification, and names no forbidden decoder', () => {
    const file = 'tests/unit/helpers/tetraGen.js';
    const text = readFileSync(path.join(ROOT, file), 'utf8');
    expect(headerFindings(file, text, { header: TETRA_HEADER })).toEqual([]);
    expect(text, `${file}: the specification`).toMatch(/second reading of the TETRA clean-room specification/);
    expect(text, `${file}: imports nothing from the decoders`).toMatch(/imports[\s/]+NOTHING from src\/sdr\/decoders/);
  });

  it('the rules fire for the TETRA header (positive probes)', () => {
    const tetra = TETRA_HEADER.join('\n');
    expect(headerFindings('x.js', `${tetra}\n`, { header: TETRA_HEADER })).toEqual([]);
    expect(headerFindings('x.js', `// Some code.\n${TETRA_HEADER[1]}\n${TETRA_HEADER[2]}\n`, { header: TETRA_HEADER })).toEqual(['x.js: header line 1']);
    expect(headerFindings('x.js', `${DMR_HEADER.join('\n')}\n`, { header: TETRA_HEADER })).toEqual(['x.js: header line 1']);
  });

  it('there is no third-party code: the notice file and THIRD_PARTY are what they were before these decoders', async () => {
    const { createHash } = await import('node:crypto');
    const { THIRD_PARTY } = await import('@/content/about.js');
    const sha = data => createHash('sha256').update(data).digest('hex');
    expect(sha(readFileSync(path.join(ROOT, 'public/third-party-licenses.txt')))).toBe(NOTICES_SHA256);
    expect(sha(JSON.stringify(THIRD_PARTY))).toBe(THIRD_PARTY_SHA256);
  });
});

// DMR Tier I + rate-3/4 data is a clean-room DELTA on the DMR decoder, written from ETSI
// TS 102 361-1/-2 and textbooks. The new trellis.js opens with the DMR
// clean-room header; the generator names the Tier I specification with its own
// trellis tables. None names a forbidden decoder or licence. The notice file
// and THIRD_PARTY are what they were before: Tier I adds
// no third-party code (hashes equal the pins above).
describe('DMR Tier I files', () => {
  const root = path.join(ROOT, 'src/sdr/decoders');

  it('trellis.js opens with the DMR clean-room header and names no forbidden decoder', () => {
    const text = readFileSync(path.join(root, 'dmr/trellis.js'), 'utf8');
    expect(headerFindings('dmr/trellis.js', text, { header: DMR_HEADER })).toEqual([]);
  });

  it('the edited dmr/ files keep the DMR clean-room header and name no forbidden decoder', () => {
    const findings = ['burst.js', 'calls.js', 'codes.js', 'decoder.js', 'rows.js']
      .map(f => headerFindings(`dmr/${f}`, readFileSync(path.join(root, `dmr/${f}`), 'utf8'), { header: DMR_HEADER }))
      .flat();
    expect(findings).toEqual([]);
  });

  it('dmrGen names the Tier I specification with its own trellis tables, and names no forbidden decoder', () => {
    const file = 'tests/unit/helpers/dmrGen.js';
    const text = readFileSync(path.join(ROOT, file), 'utf8');
    expect(text, `${file}: the Tier I specification`).toMatch(/plus the DMR Tier I clean-room specification/);
    expect(text, `${file}: own trellis tables`).toContain('TRELLIS_FSM');
    expect(headerFindings(file, text, { header: [] })).toEqual([]);
  });

  it('the new Tier I tests carry the DMR clean-room header and name no forbidden decoder', () => {
    const findings = ['sdrDecoderDmrTier1.test.js', 'sdrDecoderDmrTier1Trellis.test.js']
      .map(f => headerFindings(`tests/${f}`, readFileSync(path.join(ROOT, 'tests/unit', f), 'utf8'), { header: DMR_HEADER }))
      .flat();
    expect(findings).toEqual([]);
  });

  it('there is no third-party code: the notice file and THIRD_PARTY are what they were before these decoders', async () => {
    const { createHash } = await import('node:crypto');
    const { THIRD_PARTY } = await import('@/content/about.js');
    const sha = data => createHash('sha256').update(data).digest('hex');
    expect(sha(readFileSync(path.join(ROOT, 'public/third-party-licenses.txt')))).toBe(NOTICES_SHA256);
    expect(sha(JSON.stringify(THIRD_PARTY))).toBe(THIRD_PARTY_SHA256);
  });
});

// dPMR signalling is a clean-room decoding written from ETSI TS 102 658
// V2.6.1 and textbooks. Every file under dpmr/ opens with the dPMR
// clean-room header; the generator carries the same header and names the
// specification it reads. None names a forbidden decoder or licence. The notice file
// and THIRD_PARTY are what they were before: dPMR adds
// no third-party code (hashes equal the pins above).
const DPMR_HEADER = Object.freeze([
  '// Clean-room implementation of dPMR signalling decoding, written',
  '// from a specification built on ETSI TS 102 658 V2.6.1',
  '// and textbooks. No GPL/LGPL decoder source was consulted.',
]);

describe('dPMR files', () => {
  const root = path.join(ROOT, 'src/sdr/decoders');

  it('every dpmr/ file opens with the dPMR clean-room header and names no forbidden decoder', () => {
    const files = walk(path.join(root, 'dpmr')).filter(f => f.endsWith('.js'));
    expect(files.length).toBeGreaterThanOrEqual(6);
    const findings = files.map(f => headerFindings(path.relative(root, f), readFileSync(f, 'utf8'), { header: DPMR_HEADER })).flat();
    expect(findings).toEqual([]);
  });

  it('dpmrGen carries the dPMR header, names its clean-room specification and has its own Hamming tables, and names no forbidden decoder', () => {
    const file = 'tests/unit/helpers/dpmrGen.js';
    const text = readFileSync(path.join(ROOT, file), 'utf8');
    expect(headerFindings(file, text, { header: DPMR_HEADER })).toEqual([]);
    expect(text, `${file}: the specification`).toMatch(/second[\s/]+reading of the dPMR clean-room specification/);
    expect(text, `${file}: own Hamming tables`).toContain('HAMMING_ROWS');
    expect(text, `${file}: imports nothing from the decoders`).toMatch(/imports[\s/]+NOTHING from src\/sdr\/decoders/);
  });

  it('the new dPMR tests carry the dPMR clean-room header and name no forbidden decoder', () => {
    const findings = ['sdrDecoderDpmr.test.js', 'sdrDecoderDpmrCodes.test.js', 'sdrDecoderDpmrSignals.test.js']
      .map(f => headerFindings(`tests/${f}`, readFileSync(path.join(ROOT, 'tests/unit', f), 'utf8'), { header: DPMR_HEADER }))
      .flat();
    expect(findings).toEqual([]);
  });

  it('there is no third-party code: the notice file and THIRD_PARTY are what they were before these decoders', async () => {
    const { createHash } = await import('node:crypto');
    const { THIRD_PARTY } = await import('@/content/about.js');
    const sha = data => createHash('sha256').update(data).digest('hex');
    expect(sha(readFileSync(path.join(ROOT, 'public/third-party-licenses.txt')))).toBe(NOTICES_SHA256);
    expect(sha(JSON.stringify(THIRD_PARTY))).toBe(THIRD_PARTY_SHA256);
  });
});

// D-STAR DV signalling is a clean-room decoding written from the JARL
// D-STAR System document and textbooks. Every file under dstar/ opens with
// the D-STAR clean-room header; the generator carries the same header
// and names the specification it reads. None names a forbidden decoder or licence. The
// notice file and THIRD_PARTY are what they were before:
// D-STAR adds no third-party code (hashes equal the pins above).
const DSTAR_HEADER = Object.freeze([
  '// Clean-room implementation of D-STAR signalling decoding, written',
  '// from a specification built on JARL D-STAR System',
  '// and textbooks. No GPL/LGPL decoder source was consulted.',
]);

describe('D-STAR files', () => {
  const root = path.join(ROOT, 'src/sdr/decoders');

  it('every dstar/ file opens with the D-STAR clean-room header and names no forbidden decoder', () => {
    const files = walk(path.join(root, 'dstar')).filter(f => f.endsWith('.js'));
    expect(files.length).toBeGreaterThanOrEqual(7);
    const findings = files.map(f => headerFindings(path.relative(root, f), readFileSync(f, 'utf8'), { header: DSTAR_HEADER })).flat();
    expect(findings).toEqual([]);
  });

  it('dstarGen carries the D-STAR header, names its clean-room specification and has its own chain tables, and names no forbidden decoder', () => {
    const file = 'tests/unit/helpers/dstarGen.js';
    const text = readFileSync(path.join(ROOT, file), 'utf8');
    expect(headerFindings(file, text, { header: DSTAR_HEADER })).toEqual([]);
    expect(text, `${file}: the specification`).toMatch(/second[\s/]+reading of the D-STAR clean-room specification/);
    expect(text, `${file}: own convolutional code`).toContain('convEncode');
    expect(text, `${file}: own sync words`).toContain('FRAME_SYNC');
    expect(text, `${file}: imports nothing from the decoders`).toMatch(/imports[\s/]+NOTHING from src\/sdr\/decoders/);
  });

  it('the new D-STAR tests carry the D-STAR clean-room header and name no forbidden decoder', () => {
    const findings = ['sdrDecoderDstar.test.js', 'sdrDecoderDstarCodes.test.js', 'sdrDecoderDstarSignals.test.js']
      .map(f => headerFindings(`tests/${f}`, readFileSync(path.join(ROOT, 'tests/unit', f), 'utf8'), { header: DSTAR_HEADER }))
      .flat();
    expect(findings).toEqual([]);
  });

  it('there is no third-party code: the notice file and THIRD_PARTY are what they were before these decoders', async () => {
    const { createHash } = await import('node:crypto');
    const { THIRD_PARTY } = await import('@/content/about.js');
    const sha = data => createHash('sha256').update(data).digest('hex');
    expect(sha(readFileSync(path.join(ROOT, 'public/third-party-licenses.txt')))).toBe(NOTICES_SHA256);
    expect(sha(JSON.stringify(THIRD_PARTY))).toBe(THIRD_PARTY_SHA256);
  });
});

// The 2026-11-08 worldwide batch: own code from broadcasters' and regulators'
// public documents (47 CFR, ICAO Annex 10, NIST, NPL, NICT, GUM). No third-party
// parser, no copyleft source. `tone/` is the batch's textbook FFT framing.
const WORLD_DIRS = Object.freeze(['tone', 'aviationSelcal', 'twoTone', 'same', 'timeSignal']);

describe('Worldwide batch decoder files', () => {
  const files = WORLD_DIRS.flatMap(dir => readdirSync(path.join(ROOT, 'src/sdr/decoders', dir))
    .filter(f => f.endsWith('.js'))
    .map(f => path.join(ROOT, 'src/sdr/decoders', dir, f)));

  it('has every folder', () => {
    expect(files.length).toBeGreaterThanOrEqual(WORLD_DIRS.length);
  });

  it.each(files.map(f => [path.relative(ROOT, f), f]))('%s opens with the own-code line and names no copyleft source', (_, file) => {
    const text = readFileSync(file, 'utf8');
    expect(text.split('\n')[0]).toBe('// App code (not a port).');
    expect(text).not.toMatch(/GNU General Public|GPL|multimon|rtl_433|rtlamr|sp5wwp\/e-Czas/i);
  });
});
