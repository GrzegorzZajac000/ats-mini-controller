// App code (not a port).
// Follows: ISO/IEC 13239 (HDLC flags, bit stuffing, abort, the 16-bit FCS),
// TAPR AX.25 v2.2 (§3.6 flags, §3.8 FCS, §4.4 NRZI, octets LSB first).
// The HDLC core's own tests.
// The bits are built here from the standard's rules, never with the module
// under test: a textbook bitwise CRC (the X.25 polynomial x^16 + x^12 + x^5 + 1,
// reflected, preset to ones, complemented), the flag, stuffing and NRZI.
import { describe, expect, it } from 'vitest';
import { createHdlcReceiver, fcs16, nrziDecoder } from '@/sdr/decoders/hdlc/hdlc.js';

// The bitwise definition, one bit at a time (no table).
function crcBitwise(bytes) {
  let crc = 0xffff;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
  }
  return (crc ^ 0xffff) & 0xffff;
}

const FLAG = [0, 1, 1, 1, 1, 1, 1, 0];
const ascii = s => [...s].map(c => c.charCodeAt(0));

function lsbBits(bytes) {
  const out = [];
  for (const b of bytes) for (let i = 0; i < 8; i++) out.push((b >> i) & 1);
  return out;
}
function stuff(bits) {
  const out = [];
  let ones = 0;
  for (const bit of bits) {
    out.push(bit);
    ones = bit ? ones + 1 : 0;
    if (ones === 5) { out.push(0); ones = 0; }
  }
  return out;
}
// A frame on the line: flags, the octets and their FCS (low octet first), flags.
function frameBits(payload, { fcs = crcBitwise(payload), flags = 2 } = {}) {
  const body = [...payload, fcs & 0xff, fcs >>> 8];
  const bits = [];
  for (let i = 0; i < flags; i++) bits.push(...FLAG);
  bits.push(...stuff(lsbBits(body)));
  for (let i = 0; i < flags; i++) bits.push(...FLAG);
  return bits;
}
// NRZI as AX.25 §4.4 states it: a 0 is a change of level, a 1 is none.
function nrziEncode(bits, start = 1) {
  let level = start;
  return bits.map(bit => { if (bit === 0) level ^= 1; return level; });
}

function collect(options = {}) {
  const frames = [];
  const rx = createHdlcReceiver({ onFrame: (bytes, ok) => frames.push({ bytes: [...bytes], ok }), ...options });
  return { rx, frames, push: bits => bits.forEach(b => rx.pushBit(b)) };
}

describe('fcs16', () => {
  it('gives the X.25 check value 0x906E for "123456789"', () => {
    expect(fcs16(Uint8Array.from(ascii('123456789')))).toBe(0x906e);
    expect(crcBitwise(ascii('123456789'))).toBe(0x906e);
  });
  it('matches the bitwise definition on AX.25 octets and honours len', () => {
    // An AX.25 UI frame's address, control and PID octets (callsigns shifted left one bit, §3.12).
    const frame = [0x82, 0xa0, 0xa4, 0xa6, 0x40, 0x40, 0x60, 0xa6, 0xa0, 0x60, 0x82, 0xa8, 0xa6, 0x61, 0x03, 0xf0, ...ascii('>test')];
    expect(fcs16(Uint8Array.from(frame))).toBe(crcBitwise(frame));
    const padded = Uint8Array.from([...frame, 1, 2, 3]);
    expect(fcs16(padded, frame.length)).toBe(crcBitwise(frame));
  });
  it('leaves the good-frame residue 0xF0B8 over a frame and its FCS (ISO/IEC 13239)', () => {
    const data = ascii('AX.25');
    const f = crcBitwise(data);
    // Run the register (not complemented) over data plus FCS low octet first.
    let crc = 0xffff;
    for (const b of [...data, f & 0xff, f >>> 8]) {
      crc ^= b;
      for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
    }
    expect(crc).toBe(0xf0b8);
  });
});

describe('nrziDecoder', () => {
  it('round-trips any bit string (a 0 is a change)', () => {
    const bits = [];
    let x = 12345;
    for (let i = 0; i < 500; i++) { x = (x * 1103515245 + 12345) >>> 0; bits.push((x >>> 16) & 1); }
    for (const start of [0, 1]) {
      const levels = nrziEncode(bits, start);
      const decode = nrziDecoder(start);
      expect(levels.map(decode)).toEqual(bits);
    }
  });
});

describe('createHdlcReceiver', () => {
  const PAYLOAD = ascii('hello, frame');

  it('delivers a frame without its FCS, flagged good', () => {
    const { frames, push } = collect({ nrzi: false, minBytes: 1 });
    push(frameBits(PAYLOAD));
    expect(frames).toEqual([{ bytes: PAYLOAD, ok: true }]);
  });

  it('flags a bad FCS and still delivers the octets (the caller counts them)', () => {
    const { frames, push } = collect({ nrzi: false, minBytes: 1 });
    push(frameBits(PAYLOAD, { fcs: crcBitwise(PAYLOAD) ^ 1 }));
    expect(frames).toEqual([{ bytes: PAYLOAD, ok: false }]);
  });

  it('removes the stuffed 0 after five 1s, at every boundary', () => {
    // 0xFF (eight 1s), 0x1F (five 1s ending a byte), 0xF8 / 0x3E / 0x7C straddle bytes.
    for (const payload of [[0xff], [0x1f, 0x00], [0xf8, 0x1f], [0x3e, 0x7c, 0xff, 0xff], [0x7e, 0x7e]]) {
      const { frames, push } = collect({ nrzi: false, minBytes: 1 });
      const bits = frameBits(payload);
      push(bits);
      expect(frames).toEqual([{ bytes: payload, ok: true }]);
    }
  });

  it('treats seven 1s as an abort: the frame is dropped and the next one is found', () => {
    const { frames, push } = collect({ nrzi: false, minBytes: 1 });
    const good = frameBits(PAYLOAD);
    const aborted = frameBits(ascii('cut short'));
    // Cut the second frame in its middle with seven 1s, then a fresh frame.
    const cut = aborted.slice(0, 40).concat([1, 1, 1, 1, 1, 1, 1, 1]);
    push(cut);
    push(good);
    expect(frames).toEqual([{ bytes: PAYLOAD, ok: true }]);
  });

  it('decodes NRZI levels itself by default, and shares flags between frames', () => {
    const { frames, push } = collect({ minBytes: 1 });
    const a = ascii('first');
    const b = ascii('second');
    const bits = [...frameBits(a, { flags: 3 }), ...frameBits(b, { flags: 1 }).slice(8)];
    push(nrziEncode(bits, 0));
    expect(frames).toEqual([{ bytes: a, ok: true }, { bytes: b, ok: true }]);
  });

  it('ignores runs of flags, frames that are not whole octets, and frames outside the length window', () => {
    const { frames, push } = collect({ nrzi: false, minBytes: 4, maxBytes: 8 });
    push([...FLAG, ...FLAG, ...FLAG]);
    // Not whole octets: three bits between flags.
    push([...FLAG, 1, 0, 1, ...FLAG]);
    push(frameBits([1, 2, 3])); // too short
    push(frameBits([1, 2, 3, 4, 5, 6, 7, 8, 9])); // too long
    // Far too long: abandoned until the next flag, never cut to a shorter frame.
    push(frameBits(Array.from({ length: 14 }, (_, i) => i + 1)));
    push(frameBits([1, 2, 3, 4]));
    expect(frames).toEqual([{ bytes: [1, 2, 3, 4], ok: true }]);
  });

  it('reset() forgets a frame in progress', () => {
    const { frames, rx, push } = collect({ nrzi: false, minBytes: 1 });
    const bits = frameBits(PAYLOAD);
    push(bits.slice(0, 60));
    rx.reset();
    push(bits.slice(60));
    expect(frames).toEqual([]);
    push(frameBits(PAYLOAD));
    expect(frames).toEqual([{ bytes: PAYLOAD, ok: true }]);
  });

  it('survives seeded random bits without throwing, delivering only well-formed frames', () => {
    const { frames, push } = collect({ minBytes: 2, maxBytes: 64 });
    let x = 7;
    const bits = [];
    for (let i = 0; i < 200_000; i++) { x = (x * 1664525 + 1013904223) >>> 0; bits.push(x >>> 31); }
    expect(() => push(bits)).not.toThrow();
    for (const f of frames) {
      expect(f.bytes.length).toBeGreaterThanOrEqual(2);
      expect(f.bytes.length).toBeLessThanOrEqual(64);
    }
  });
});
