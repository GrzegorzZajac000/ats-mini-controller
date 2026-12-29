// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { equalBytes, fromBase64url, fromHex, leb128, lvCat, prependLen, toBase64url, toHex, utf8 } from '@/bridge/bytes';

describe('bridge bytes', () => {
  it('encodes LEB128 like the CPace appendix', () => {
    expect(toHex(leb128(0))).toBe('00');
    expect(toHex(leb128(127))).toBe('7f');
    expect(toHex(leb128(128))).toBe('8001');
    expect(toHex(leb128(300))).toBe('ac02');
  });

  it('prepends lengths and concatenates length-value pairs (CPace A.1 vectors)', () => {
    expect(toHex(prependLen(utf8('1234')))).toBe('0431323334');
    expect(toHex(prependLen(new Uint8Array(0)))).toBe('00');
    expect(toHex(lvCat(utf8('1234'), utf8('5'), new Uint8Array(0), utf8('678')))).toBe('043132333401350003363738');
  });

  it('round-trips base64url without padding', () => {
    const bytes = Uint8Array.from([0, 1, 250, 251, 252, 253, 254, 255]);
    const text = toBase64url(bytes);
    expect(text).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Array.from(fromBase64url(text))).toEqual(Array.from(bytes));
    expect(toBase64url(new Uint8Array(16))).toHaveLength(22);
  });

  it('rejects text that is not base64url or hex', () => {
    expect(() => fromBase64url('ab+c')).toThrow(TypeError);
    expect(() => fromBase64url('ab=')).toThrow(TypeError);
    expect(() => fromHex('abc')).toThrow(TypeError);
    expect(() => fromHex('zz')).toThrow(TypeError);
  });

  it('compares bytes', () => {
    expect(equalBytes(utf8('abc'), utf8('abc'))).toBe(true);
    expect(equalBytes(utf8('abc'), utf8('abd'))).toBe(false);
    expect(equalBytes(utf8('abc'), utf8('ab'))).toBe(false);
  });
});
