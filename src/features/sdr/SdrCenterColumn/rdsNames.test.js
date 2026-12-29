/* Contract: the RDS tab (and the VFO bar's RDS line) name what the decoder
 * reports as codes: the PTY by its region's table (IEC 62106 Annex F for
 * RDS, NRSC-4-B Table F.2 for RBDS), the ECC country by Intl.DisplayNames. */
import { describe, expect, it } from 'vitest';
import en from '@/i18n/messages/en/SdrOutput.json';
import pl from '@/i18n/messages/pl/SdrOutput.json';
import de from '@/i18n/messages/de/SdrOutput.json';
import it_ from '@/i18n/messages/it/SdrOutput.json';
import { eccCountry, ptyLabel } from './rdsNames';

const echo = key => key;
const CODES = Array.from({ length: 32 }, (_, i) => String(i));

describe('ptyLabel', () => {
  it('reads the RDS table in Europe and the RBDS table in the Americas', () => {
    expect(ptyLabel(echo, { ptyCode: 10, region: 'europe' })).toBe('rds.ptyNames.rds.10');
    expect(ptyLabel(echo, { ptyCode: 10, region: 'americas' })).toBe('rds.ptyNames.rbds.10');
    expect(ptyLabel(echo, { ptyCode: 0, region: 'europe' })).toBe('rds.ptyNames.rds.0');
    expect(ptyLabel(echo, { ptyCode: 31 })).toBe('rds.ptyNames.rds.31');
  });

  it('is null without a code, or for one outside 0–31', () => {
    for (const ptyCode of [null, undefined, -1, 32, 2.5, '10']) {
      expect(ptyLabel(echo, { ptyCode, region: 'europe' })).toBeNull();
    }
    expect(ptyLabel(echo, null)).toBeNull();
  });
});

describe('eccCountry', () => {
  it('names the country in the page language', () => {
    expect(eccCountry('en', 'PL')).toBe('Poland');
    expect(eccCountry('pl', 'PL')).toBe('Polska');
    expect(eccCountry('de', 'DE')).toBe('Deutschland');
    expect(eccCountry('it', 'XK')).toBe('Kosovo');
  });

  it('is null for no code or one Intl cannot name', () => {
    expect(eccCountry('en', null)).toBeNull();
    expect(eccCountry('en', '')).toBeNull();
    expect(eccCountry('en', 'P1')).toBeNull();
  });
});

describe('the PTY tables in the four locales', () => {
  it.each([['en', en], ['pl', pl], ['de', de], ['it', it_]])('%s has 32 names in each table', (_, messages) => {
    for (const table of ['rds', 'rbds']) {
      expect(Object.keys(messages.rds.ptyNames[table]).sort((a, b) => a - b)).toEqual(CODES);
      for (const code of CODES) expect(messages.rds.ptyNames[table][code].trim()).not.toBe('');
    }
  });

  it('English follows the two standards where they differ', () => {
    const { rds, rbds } = en.rds.ptyNames;
    expect([rds[10], rbds[10]]).toEqual(['Pop Music', 'Country']);
    expect([rds[2], rbds[2]]).toEqual(['Current Affairs', 'Information']);
    expect([rds[16], rbds[16]]).toEqual(['Weather', 'Rhythm and Blues']);
    expect([rds[26], rbds[26]]).toEqual(['National Music', 'Hip-Hop']);
    expect([rds[29], rbds[29]]).toEqual(['Documentary', 'Weather']);
    expect([rds[31], rbds[31]]).toEqual(['Alarm', 'Emergency']);
  });
});
