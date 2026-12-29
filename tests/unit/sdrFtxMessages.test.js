// App code (not a port). The FT8/FT4 message types beyond the standard one:
// type 4 (a nonstandard call in full, with the other hashed) and 0.5
// (telemetry), and hashed calls named once heard. Payloads are laid out here
// bit by bit from the protocol's field table, not from the app's packer.
import { describe, expect, it } from 'vitest';
import { callHash22, createHashBook, packMessage, unpackMessage } from '@/decoders/ft8/message.js';

const CHARS = ' 0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ/';

/** MSB-first: [value (BigInt), width] fields into 10 bytes (77 bits, three spare). */
function payload(fields) {
  let bits = '';
  for (const [value, width] of fields) bits += BigInt(value).toString(2).padStart(width, '0');
  expect(bits).toHaveLength(77);
  bits = bits.padEnd(80, '0');
  return Uint8Array.from({ length: 10 }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8), 2));
}

const c58 = call => [...call.padStart(11, ' ')].reduce((n, c) => n * 38n + BigInt(CHARS.indexOf(c)), 0n);
const type4 = ({ n12 = 0, call, iflip = 0, nrpt = 0, icq = 0 }) => payload([[n12, 12], [c58(call), 58], [iflip, 1], [nrpt, 2], [icq, 1], [4, 3]]);

describe('type 4: a nonstandard call in full', () => {
  it('CQ', () => {
    expect(unpackMessage(type4({ call: 'PJ4/K1ABC', icq: 1 }))).toEqual({ text: 'CQ PJ4/K1ABC', type: 'nonstandard' });
  });

  it('the hashed call first, then the full one and the report word', () => {
    expect(unpackMessage(type4({ call: 'PJ4/K1ABC', nrpt: 2 })).text).toBe('<...> PJ4/K1ABC RR73');
  });

  it('flipped: the full call first', () => {
    expect(unpackMessage(type4({ call: 'PJ4/K1ABC', iflip: 1, nrpt: 3 })).text).toBe('PJ4/K1ABC <...> 73');
  });

  it('a hash book names the 12-bit hash of a call it has heard', () => {
    const hashes = createHashBook();
    unpackMessage(packMessage('CQ SP5ABC KO02'), hashes);
    const n12 = callHash22('SP5ABC') >> 10;
    expect(unpackMessage(type4({ n12, call: 'PJ4/K1ABC', nrpt: 1 }), hashes).text).toBe('<SP5ABC> PJ4/K1ABC RRR');
  });
});

describe('hashed calls in a standard message', () => {
  const NTOKENS = 2063592;
  const hashedTo = call => payload([[(NTOKENS + callHash22(call)) * 2, 29], [(NTOKENS + 4194304 + 1234567) * 2, 29], [0, 1], [32400 + 1, 15], [1, 3]]);

  it('reads <...> until the call has been heard, then its name', () => {
    const hashes = createHashBook();
    expect(unpackMessage(hashedTo('PJ4/K1ABC'), hashes).text).toMatch(/^<\.\.\.> /);
    unpackMessage(type4({ call: 'PJ4/K1ABC', icq: 1 }), hashes);
    expect(unpackMessage(hashedTo('PJ4/K1ABC'), hashes).text).toMatch(/^<PJ4\/K1ABC> /);
  });

  it('the hash is the published one: 22 bits of the 64-bit product', () => {
    expect(callHash22('K1ABC')).toBe(Number(((47055833459n * c58('K1ABC'.padEnd(11, ' '))) & ((1n << 64n) - 1n)) >> 42n));
    expect(callHash22('K1ABC')).toBeLessThan(2 ** 22);
    expect(callHash22('toolongcallsign')).toBeNull();
  });
});

describe('type 0.5: telemetry', () => {
  it('reads as the 71 bits in hex', () => {
    expect(unpackMessage(payload([[0x0123456789abcdefn * 256n + 0x42n, 71], [5, 3], [0, 3]]))).toEqual({ text: '0123456789ABCDEF42', type: 'telemetry' });
  });
});

describe('types the decoder cannot read', () => {
  it('stay marked unsupported', () => {
    expect(unpackMessage(payload([[0, 71], [1, 3], [0, 3]])).type).toBe('unsupported');
    expect(unpackMessage(payload([[0, 74], [3, 3]])).type).toBe('unsupported');
  });
});
