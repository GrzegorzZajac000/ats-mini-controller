// App code (not a port).
// The TETRA cell table reaches the table view. The decoder keeps
// its pinned snapshot (string columns, flat rows); decoderTables.js maps
// it to the view's shape, and the copy keys it names exist in every locale.
import { describe, expect, it } from 'vitest';
import { tableViewOf, TETRA_TABLE_COLUMNS } from './decoderTables';
import en from '@/i18n/messages/en/SdrDecoderTetra.json';
import pl from '@/i18n/messages/pl/SdrDecoderTetra.json';
import de from '@/i18n/messages/de/SdrDecoderTetra.json';
import it_ from '@/i18n/messages/it/SdrDecoderTetra.json';

// The raw carrier elements gave way to the computed downlink and
// uplink (TS 100 392-15 tables).
const SNAPSHOT = Object.freeze({
  columns: Object.freeze(['mcc', 'mnc', 'la', 'downlink', 'uplink', 'encClass', 'lastAtMs', 'count']),
  rows: Object.freeze([
    Object.freeze({
      key: '144/1/6699/3660.3.0.0.0', atMs: 4051, mcc: 144, mnc: 1, la: 6699,
      downlink: 391_500_000, uplink: 381_500_000, encClass: 'none', lastAtMs: 4051, count: 11, encrypted: false,
    }),
  ]),
});

describe('the TETRA table view', () => {
  it('maps the pinned snapshot to view columns and cell rows', () => {
    const view = tableViewOf('tetra', SNAPSHOT);
    expect(view.columns).toBe(TETRA_TABLE_COLUMNS);
    expect(view.columns.map(c => c.key)).toEqual(['mcc', 'mnc', 'la', 'downlink', 'uplink', 'encClass', 'lastAtMs', 'count']);
    expect(view.columns.map(c => c.labelKey)).toEqual([
      'SdrDecoderTetra.columns.mcc', 'SdrDecoderTetra.columns.mnc', 'SdrDecoderTetra.columns.la',
      'SdrDecoderTetra.columns.downlink', 'SdrDecoderTetra.columns.uplink', 'SdrDecoderTetra.columns.encClass',
      'SdrDecoderTetra.columns.lastAtMs', 'SdrDecoderTetra.columns.count',
    ]);
    expect(view.columns.find(c => c.key === 'encClass')).toMatchObject({ kind: 'text', valuesKey: 'SdrDecoderTetra.encClasses' });
    expect(view.columns.find(c => c.key === 'lastAtMs')).toMatchObject({ kind: 'time' });
    expect(view.columns.find(c => c.key === 'downlink')).toMatchObject({ kind: 'hz' });
    expect(view.columns.find(c => c.key === 'uplink')).toMatchObject({ kind: 'hz' });
    expect(view.rows).toHaveLength(1);
    expect(view.rows[0]).toEqual({
      key: '144/1/6699/3660.3.0.0.0',
      cells: { mcc: 144, mnc: 1, la: 6699, downlink: 391_500_000, uplink: 381_500_000, encClass: 'none', lastAtMs: 4051, count: 11 },
    });
    expect(Object.isFrozen(view) && Object.isFrozen(view.rows) && Object.isFrozen(view.rows[0])).toBe(true);
  });

  it('passes anything else through: other decoders, object columns, bad input', () => {
    const dmr = { columns: [{ key: 'slot' }], rows: [{ key: 'a', cells: {} }] };
    expect(tableViewOf('dmr', dmr)).toBe(dmr);
    const objects = { columns: [{ key: 'mcc' }], rows: [] };
    expect(tableViewOf('tetra', objects)).toBe(objects);
    expect(tableViewOf('tetra', null)).toBe(null);
    expect(tableViewOf('tetra', { columns: ['mcc'], rows: null })).toEqual({ columns: ['mcc'], rows: null });
  });

  it('every column labelKey and encClass value exists in all four locales', () => {
    for (const [locale, messages] of [['en', en], ['pl', pl], ['de', de], ['it', it_]]) {
      for (const col of TETRA_TABLE_COLUMNS) {
        const key = col.labelKey.replace('SdrDecoderTetra.', '');
        const value = key.split('.').reduce((o, k) => o?.[k], messages);
        expect(typeof value, `${locale}: ${col.labelKey}`).toBe('string');
        expect(value.length, `${locale}: ${col.labelKey}`).toBeGreaterThan(0);
      }
      for (const v of ['none', 'available', 'unknown']) {
        expect(typeof messages.encClasses?.[v], `${locale}: encClasses.${v}`).toBe('string');
      }
    }
  });
});
