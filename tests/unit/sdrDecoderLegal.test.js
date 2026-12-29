// App code (not a port). The legal classes: ONE class, every
// decoder exportable and storable, the first start of any decoder behind
// the one responsibility notice.
import { describe, expect, it } from 'vitest';
import { LEGAL_RULES, NOTICE_VERSION, canExport, canPersist, needsNotice } from '@/sdr/decoders/legal.js';

describe('LEGAL_RULES', () => {
  it('is frozen and has one class, L0, that may be stored and exported', () => {
    expect(Object.isFrozen(LEGAL_RULES)).toBe(true);
    expect(Object.isFrozen(LEGAL_RULES.L0)).toBe(true);
    expect(Object.keys(LEGAL_RULES)).toEqual(['L0']);
    expect(LEGAL_RULES.L0).toEqual({ persist: true, export: true, bridge: false, notice: true });
    expect(LEGAL_RULES.L1).toBeUndefined();
    expect(LEGAL_RULES.L2).toBeUndefined();
    // The notice text is a new version: the old L1 acknowledgement (1) asks again.
    expect(NOTICE_VERSION).toBeGreaterThan(1);
  });
});

describe('canExport / canPersist', () => {
  it('every registered class, for an entry or an output; anything else never', () => {
    expect(canExport({ legalClass: 'L0' })).toBe(true);
    expect(canPersist({ legalClass: 'L0' })).toBe(true);
    for (const cls of ['L1', 'L2', 'toString', undefined]) {
      expect(canExport({ legalClass: cls })).toBe(false);
      expect(canPersist({ legalClass: cls })).toBe(false);
    }
    expect(canExport(null)).toBe(false);
  });
});

describe('needsNotice', () => {
  it('every decoder until the acknowledged version reaches NOTICE_VERSION; unknown always', () => {
    expect(needsNotice({ legalClass: 'L0' }, 0)).toBe(true);
    expect(needsNotice({ legalClass: 'L0' }, undefined)).toBe(true);
    expect(needsNotice({ legalClass: 'L0' }, 1)).toBe(true);
    expect(needsNotice({ legalClass: 'L0' }, NOTICE_VERSION - 0.5)).toBe(true);
    expect(needsNotice({ legalClass: 'L0' }, NOTICE_VERSION)).toBe(false);
    expect(needsNotice({ legalClass: 'L0' }, NOTICE_VERSION + 1)).toBe(false);
    expect(needsNotice({ legalClass: 'L1' }, NOTICE_VERSION)).toBe(true);
    expect(needsNotice({ legalClass: 'L2' }, NOTICE_VERSION)).toBe(true);
  });
});
