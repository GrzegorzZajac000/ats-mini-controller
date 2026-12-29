// App code (not a port).
// TETRA list rows carry
// their text as translation keys (`labels`, [key, params] pairs under
// SdrDecoderTetra.rows), rendered in the page's language by
// viewFormat.messageParts; the English `text` stays as the twin. IDs are
// made up and go in as strings, so they are never grouped like a count.
import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import { messageParts } from '@/features/sdr/SdrDecoderViews/viewFormat.js';
import { createRowStore } from '@/sdr/decoders/tetra/rows.js';
import { createCellStore } from '@/sdr/decoders/tetra/cells.js';
import en from '@/i18n/messages/en/SdrDecoderTetra.json';

const LOCALES = ['en', 'pl', 'de', 'it'];
const load = async locale => {
  const base = (await import(`@/i18n/messages/${locale}/index.js`)).default;
  const sdr = (await import(`@/i18n/messages/${locale}/sdr.js`)).default;
  return createTranslator({ locale, messages: { ...base, ...sdr } });
};

function layerRows() {
  const store = createRowStore();
  const call = (callId, calling, called, atMs) => store.onEvent({ type: 'call', action: 'start', callId, calling, called, encrypted: false, atMs });
  call(7, 2000001, 9010001, 1000);
  call(8, 2000002, null, 1100);
  call(9, null, 9010003, 1200);
  call(10, null, null, 1300);
  for (const [callId, cause, atMs] of [[7, 1, 1000], [8, 0b10100, 1100], [9, 13, 1200], [10, null, 1300]]) {
    store.onEvent({ type: 'call', action: 'end', callId, calling: null, called: null, encrypted: false, atMs, endAtMs: atMs + 5000, ...(cause === null ? {} : { cause }) });
  }
  // Open calls keep their start rows: every start shape once.
  call(11, 2000005, 9010005, 1400);
  call(12, 2000006, null, 1500);
  call(13, null, 9010007, 1600);
  call(14, null, null, 1700);
  store.onEvent({ type: 'neighbour', neighbour: { main: 3661, la: 6700 }, freqHz: null, atMs: 2000 });
  store.onEvent({ type: 'neighbour', neighbour: { main: 3662, la: null }, freqHz: null, atMs: 2100 });
  store.onEvent({ type: 'control', subtype: 'mmAccept', la: 6699, atMs: 3000 });
  store.onEvent({ type: 'control', subtype: 'mmAccept', la: null, atMs: 3100 });
  store.onEvent({ type: 'encrypted', atMs: 4000 });
  return store.snapshot().rows;
}
function cellRows() {
  const cells = createCellStore();
  cells.onCell({ mcc: 1012, mnc: 1, la: 6699, carrier: { main: 3660, band: 3, offset: 0, duplex: 0, reverse: 0 }, encClass: 'none' }, 500);
  return cells.snapshot().list.rows;
}
const allRows = () => [...cellRows(), ...layerRows()];

describe('TETRA row labels', () => {
  it('every clear row has labels whose keys exist in all four locales', async () => {
    const rows = allRows().filter(r => !r.encrypted);
    expect(rows.length).toBeGreaterThanOrEqual(10);
    for (const r of rows) expect(Array.isArray(r.labels) && r.labels.length > 0, r.text).toBe(true);
    for (const locale of LOCALES) {
      const t = await load(locale);
      for (const r of rows) for (const [k] of r.labels) expect(t.has(k), `${locale} ${k}`).toBe(true);
    }
  });

  it('English renders exactly the English twin; Polish does not', async () => {
    const tEn = await load('en');
    const tPl = await load('pl');
    for (const r of allRows().filter(x => !x.encrypted)) {
      expect(messageParts(r, tEn).text).toBe(r.text);
      expect(messageParts(r, tPl).text, r.text).not.toBe(r.text);
    }
  });

  it('IDs are never grouped like a count in any locale', async () => {
    for (const locale of LOCALES) {
      const t = await load(locale);
      const text = allRows().filter(r => !r.encrypted).map(r => messageParts(r, t).text).join('\n');
      for (const id of ['2000005', '9010005', '2000006', '9010007', '6699', '6700', '3661', '1012']) expect(text, `${locale} ${id}`).toContain(id);
    }
  });

  it('every SdrDecoderTetra.rows key is used by some row (no dead keys)', () => {
    const used = new Set(allRows().flatMap(r => (r.labels ?? []).map(([k]) => k)));
    for (const k of Object.keys(en.rows)) expect(used.has(`SdrDecoderTetra.rows.${k}`), k).toBe(true);
  });

  it('the encrypted row keeps no labels and no identity', () => {
    const enc = layerRows().find(r => r.encrypted);
    expect(enc).toMatchObject({ kind: 'call', ssi: null, gssi: null });
    expect(enc.labels).toBeUndefined();
  });
});
