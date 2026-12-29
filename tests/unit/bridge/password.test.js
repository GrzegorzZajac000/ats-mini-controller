// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PASSWORD_ALPHABET, PASSWORD_BLOCKLIST, generatePassword, normalizePassword, validatePassword } from '@/bridge/password';
import { isRoomId, newHostToken, newRoomId } from '@/bridge/protocol';

describe('room ids and host tokens', () => {
  it('makes 22-character base64url room ids and 43-character host tokens', () => {
    const id = newRoomId();
    expect(id).toHaveLength(22);
    expect(isRoomId(id)).toBe(true);
    expect(newHostToken()).toHaveLength(43);
  });

  it('refuses anything else as a room id', () => {
    for (const bad of ['', 'short', 'x'.repeat(23), 'a'.repeat(21) + '+', null, 42]) expect(isRoomId(bad)).toBe(false);
  });
});

describe('generated passwords', () => {
  it('are 16 Crockford base32 characters and pass the policy', () => {
    for (let i = 0; i < 50; i += 1) {
      const pw = generatePassword();
      expect(pw).toMatch(/^[0-9abcdefghjkmnpqrstvwxyz]{16}$/);
      expect(validatePassword(pw)).toEqual({ ok: true, length: 16 });
    }
  });

  it('map each random byte to one alphabet letter (uniform over 32)', () => {
    const bytes = Uint8Array.from({ length: 16 }, (_, i) => i * 16 + 3);
    expect(generatePassword(() => bytes)).toBe(Array.from(bytes, b => PASSWORD_ALPHABET[b & 31]).join(''));
  });
});

describe('own passwords', () => {
  it('need 16 to 128 characters, counted after NFC as code points', () => {
    expect(validatePassword('radio-garden-24')).toEqual({ ok: false, reason: 'tooShort', length: 15 });
    expect(validatePassword('radio-garden-246').ok).toBe(true);
    expect(validatePassword('ą'.normalize('NFD').repeat(1) + 'xyzxyzxyzxyzxyz').length).toBe(16);
    expect(validatePassword('ab'.repeat(65))).toEqual({ ok: false, reason: 'tooLong', length: 130 });
  });

  it('normalises to NFC so the same word typed two ways is one password', () => {
    expect(normalizePassword('zażółć')).toBe(normalizePassword('zażółć'));
  });

  it('refuses one repeated character, simple runs and common passwords', () => {
    expect(validatePassword('aaaaaaaaaaaaaaaa').reason).toBe('repeated');
    expect(validatePassword('1234567890123456').reason).toBe('sequence');
    expect(validatePassword('ABCDEFGHIJKLMNOP').reason).toBe('sequence');
    expect(validatePassword('qwertyuiopasdfghjk').reason).toBe('sequence');
    expect(validatePassword('PasswordPassword').reason).toBe('common');
    expect(PASSWORD_BLOCKLIST.every(p => p.length >= 16)).toBe(true);
  });

  it('accepts anything else, composition rules included or not', () => {
    expect(validatePassword('correct horse battery').ok).toBe(true);
    expect(validatePassword('łódź-nocą-słucham-fal').ok).toBe(true);
  });
});
