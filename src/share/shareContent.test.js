import { describe, expect, it } from 'vitest';
import { parseConfigQuery } from '@/functions/shareConfig';
import { shareFileName, shareLink, tuningText, utcText } from './shareContent';

const utc = Date.UTC(2026, 11, 22, 14, 32, 9);

describe('a shared reception in words', () => {
  it('names the tuning, the time and the file', () => {
    expect(tuningText({ freqHz: 9420000, mode: 'AM' })).toMatch(/^9\s?420.* · AM$/);
    expect(tuningText({})).toBe('');
    expect(utcText(utc)).toBe('2026-12-22 14:32 UTC');
    expect(shareFileName({ freqHz: 9420000, mode: 'AM', utc })).toBe('ats-mini-9420kHz-AM-20261222-1432Z.png');
    expect(shareFileName({ utc })).toBe('ats-mini-20261222-1432Z.png');
  });

  it('links to the frequency and mode, and to nothing else about the reception', () => {
    const link = shareLink({ freqHz: 9420000, mode: 'AM', volume: 40, agcIdx: 3, notes: 'at home', grid6: 'KO02md', utc });
    expect([...new URL(link).searchParams.keys()]).toEqual(['f', 'mode']);
    expect(parseConfigQuery(new URL(link).search)).toMatchObject({ freqHz: 9420000, mode: 'AM' });
    expect(parseConfigQuery(new URL(shareLink({ freqHz: 7074500, mode: 'USB' })).search).freqHz).toBe(7074500);
  });

  it('an RTL-SDR reception the ATS Mini cannot tune links to the site; WFM is its FM', () => {
    expect(new URL(shareLink({ freqHz: 1090e6, mode: 'RAW' })).search).toBe('');
    expect(new URL(shareLink({ freqHz: 145.5e6, mode: 'NFM' })).search).toBe('');
    expect(new URL(shareLink({})).search).toBe('');
    expect(new URL(shareLink({ freqHz: 98.8e6, mode: 'WFM' })).searchParams.get('mode')).toBe('FM');
  });
});
