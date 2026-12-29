// App code (not a port).
// Follows: TAPR AX.25 v2.2 (§3.12, UI frames) and APRS Protocol Reference
// 1.0.1 (APRS101), using the spec's own printed examples where it has them.
// The AX.25 and APRS101 parsers. Frames come from the test builder (tests/unit/helpers/aprsTestSignal.js).
import { describe, expect, it } from 'vitest';
import { parseAx25 } from '@/sdr/decoders/aprs/ax25.js';
import { parseAprs, parseMicE } from '@/sdr/decoders/aprs/aprs.js';
import { ax25UiBytes } from './helpers/aprsTestSignal.js';

const close = (a, b, eps = 1e-4) => Math.abs(a - b) < eps;
const noFcs = b => Uint8Array.from(b.slice(0, -2));

describe('parseAx25', () => {
  it('reads addresses, SSIDs, the path with its H bits, and the info field', () => {
    const f = parseAx25(noFcs(ax25UiBytes({ src: 'SP0ATS-9', dst: 'APRS', path: ['SR5WA*', 'WIDE2-1'], info: '>hello' })));
    expect(f).toMatchObject({
      src: 'SP0ATS-9', dst: 'APRS', info: '>hello',
      path: [{ call: 'SR5WA', repeated: true }, { call: 'WIDE2-1', repeated: false }],
      text: 'SP0ATS-9>APRS,SR5WA*,WIDE2-1:>hello',
    });
  });
  it('stars only the last repeated digipeater', () => {
    const f = parseAx25(noFcs(ax25UiBytes({ src: 'N0CALL', dst: 'APRS', path: ['A1*', 'B2*', 'C3'], info: 'x' })));
    expect(f.header).toBe('N0CALL>APRS,A1,B2*,C3');
  });
  it('refuses frames that are not UI with PID F0, and broken address fields', () => {
    const ok = noFcs(ax25UiBytes({ src: 'N0CALL', dst: 'APRS', info: '>x' }));
    const notUi = Uint8Array.from(ok); notUi[14] = 0x00;
    const otherPid = Uint8Array.from(ok); otherPid[15] = 0xcf;
    const extEarly = Uint8Array.from(ok); extEarly[6] |= 1; // destination marked last
    const lowerCase = Uint8Array.from(ok); lowerCase[0] = 'a'.charCodeAt(0) << 1;
    for (const bad of [notUi, otherPid, extEarly, lowerCase, ok.slice(0, 10)]) expect(parseAx25(bad)).toBeNull();
    // P/F set on the UI control field is still UI.
    const pf = Uint8Array.from(ok); pf[14] = 0x13;
    expect(parseAx25(pf)).not.toBeNull();
  });
});

describe('APRS101 positions', () => {
  it('ch. 8: "!4903.50N/07201.75W-Test 001234"', () => {
    const p = parseAprs('!4903.50N/07201.75W-Test 001234');
    expect(p).toMatchObject({ type: 'position', symbol: '/-', comment: 'Test 001234', messaging: false });
    expect(close(p.lat, 49 + 3.5 / 60)).toBe(true);
    expect(close(p.lon, -(72 + 1.75 / 60))).toBe(true);
  });
  it('a timestamp, messaging, course/speed and altitude', () => {
    const p = parseAprs('@092345z4903.50N/07201.75W>088/036/A=001234 moving');
    expect(p).toMatchObject({ type: 'position', messaging: true, timestamp: '092345z', symbol: '/>', course: 88, speed: 36, altitudeFt: 1234 });
  });
  it('position ambiguity (spaces) reads as zeros', () => {
    const p = parseAprs('!4903.  N/07201.  W-');
    expect(close(p.lat, 49 + 3 / 60)).toBe(true);
  });
  it('ch. 9 compressed: "=/5L!!<*e7>7P[" is 49°30\'N 72°45\'W, course 88°, 36.2 kn', () => {
    const p = parseAprs('=/5L!!<*e7>7P[');
    expect(p).toMatchObject({ type: 'position', symbol: '/>', course: 88, speed: 36.2, compressed: true });
    expect(close(p.lat, 49.5)).toBe(true);
    expect(close(p.lon, -72.75)).toBe(true);
  });
  it('a "!" up to the 40th character after beacon text', () => {
    const p = parseAprs('TheNet X1J4 (BFLD)!4903.50N/07201.75Wn');
    expect(p.type).toBe('position');
    expect(p.symbol).toBe('/n');
  });
  it('broken positions become raw rows, never throw', () => {
    for (const s of ['!49x3.50N/07201.75W-', '!9903.50N/07201.75W-', '!4903.50N/19201.75W-', '', '!', '=/5L', 'Z']) {
      expect(() => parseAprs(s)).not.toThrow();
    }
    expect(parseAprs('!9903.50N/07201.75W-').type).toBe('raw');
  });
});

describe('APRS101 Mic-E (ch. 10)', () => {
  it('the destination "S32U6T" is 33°25.64\'N, message bits 1 0 0 (Returning), no offset, West', () => {
    // Info built from the ch. 10 rules: 112°07.74'W needs the +100 offset,
    // so a destination with "V" (6, offset) in place of "6" is used for the
    // longitude half; the latitude half is the spec's example as printed.
    const lat = parseMicE('S32U6T', '`(#fn"O>/');
    expect(close(lat.lat, 33 + 25.64 / 60)).toBe(true);
    expect(lat.message).toBe('returning');
    expect(lat.lon < 0).toBe(true);
  });
  it('longitude, speed and course from the info bytes: 112°07.74\'W, 20 kn, 251°', () => {
    const p = parseAprs('`(#fn"O>/comment', 'S32UVT-1');
    expect(p).toMatchObject({ type: 'mice', symbol: '/>', speed: 20, course: 251, comment: 'comment' });
    expect(close(p.lat, 33 + 25.64 / 60)).toBe(true);
    expect(close(p.lon, -(112 + 7.74 / 60))).toBe(true);
  });
  it('the 0–9° and 100–109° longitude encodings, South and East', () => {
    // 5°: offset on, d+28 = 5+90+28; 105°: offset on, d+28 = 105-100+80+28... per ch. 10's table.
    const five = parseMicE('3210VT'.replace('T', '0'), `\`${String.fromCharCode(5 + 90 + 28)}#f"(O>/`);
    expect(close(five.lon, 5 + 7.74 / 60)).toBe(true);
    expect(five.lat < 0).toBe(true);
    const oneOhFive = parseMicE('321PV0', `\`${String.fromCharCode(105 - 100 + 80 + 28)}#f"(O>/`);
    expect(close(oneOhFive.lon, 105 + 7.74 / 60)).toBe(true);
  });
  it('the Mic-E altitude "xxx}" (metres above −10 km, base 91)', () => {
    // 10 000 + 100 m = 10 100 = 1·91² + 19·91 + 90 → "\"4{"
    const p = parseAprs('`(#fn"O>/"4{}hi', 'S32UVT');
    expect(p.altitudeFt).toBe(Math.round(100 * 3.28084));
    expect(p.comment).toBe('hi');
  });
  it('a broken destination is refused', () => {
    expect(parseMicE('S3', '`(#fn"O>/')).toBeNull();
    expect(parseAprs('`(#fn"O>/', 'abcdef').type).toBe('raw');
  });
});

describe('APRS101 other types', () => {
  it('ch. 14 messages: addressee, text, id, acks', () => {
    expect(parseAprs(':WU2Z     :Testing{003')).toEqual({ type: 'message', addressee: 'WU2Z', text: 'Testing', msgId: '003' });
    expect(parseAprs(':KB2ICI-14:ack003')).toMatchObject({ type: 'message', addressee: 'KB2ICI-14', ack: 'ack', msgId: '003' });
  });
  it('ch. 16 status, with and without a timestamp', () => {
    expect(parseAprs('>Net Control Center')).toEqual({ type: 'status', text: 'Net Control Center' });
    expect(parseAprs('>092345zNet Control Center')).toEqual({ type: 'status', text: 'Net Control Center' });
  });
  it('ch. 11 objects and items, live and killed', () => {
    const o = parseAprs(';LEADER   *092345z4903.50N/07201.75W>088/036');
    expect(o).toMatchObject({ type: 'object', name: 'LEADER', killed: false, course: 88, speed: 36, symbol: '/>' });
    expect(parseAprs(';LEADER   _092345z4903.50N/07201.75W>').killed).toBe(true);
    const i = parseAprs(')AID #2!4903.50N/07201.75WA');
    expect(i).toMatchObject({ type: 'item', name: 'AID #2', killed: false, symbol: '/A' });
  });
  it('ch. 12 weather: a position report and a positionless one', () => {
    const w = parseAprs('!4903.50N/07201.75W_220/004g005t077r000p000P000h50b09900wRSW');
    expect(w).toMatchObject({ type: 'weather', symbol: '/_' });
    expect(w.weather).toMatchObject({ windDirDeg: 220, windMph: 4, gustMph: 5, tempF: 77, rain1hIn100: 0, humidityPct: 50, pressureHpa10: 9900 });
    const p = parseAprs('_10090556c220s004g005t077r000p000P000h50b09900wRSW');
    expect(p).toMatchObject({ type: 'weather', timestamp: '10090556' });
    expect(p.weather).toMatchObject({ windDirDeg: 220, windMph: 4, tempF: 77 });
    expect(parseAprs('_10090556c...s...t-05').weather).toMatchObject({ windDirDeg: null, tempF: -5 });
  });
  it('UTF-8 text (APRS 1.2) and control characters', () => {
    const utf8 = String.fromCharCode(...new TextEncoder().encode('Zażółć'));
    expect(parseAprs(`>${utf8}`).text).toBe('Zażółć');
    expect(parseAprs('>a\x01b').text).toBe('a·b');
  });
  it('anything else is a raw row', () => {
    expect(parseAprs('T#005,199,000,255,073,123,01101001')).toEqual({ type: 'raw', text: 'T#005,199,000,255,073,123,01101001' });
  });
  it('seeded fuzz never throws', () => {
    let x = 31337;
    const rnd = () => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return x >>> 8; };
    const seeds = ['!4903.50N/07201.75W-', '=/5L!!<*e7>7P[', '`(#fn"O>/', ':WU2Z     :hi{1', ';LEADER   *092345z4903.50N/07201.75W>', '_10090556c220s004'];
    for (let n = 0; n < 5000; n++) {
      const chars = [...seeds[n % seeds.length]];
      const flips = 1 + (rnd() % 4);
      for (let k = 0; k < flips; k++) chars[rnd() % chars.length] = String.fromCharCode(rnd() % 256);
      const s = chars.slice(0, rnd() % (chars.length + 1)).join('');
      expect(() => parseAprs(s, 'S32UVT')).not.toThrow();
    }
  });
});
