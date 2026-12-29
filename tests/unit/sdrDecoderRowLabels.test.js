// App code (not a port).
// DMR, dPMR and D-STAR rows
// carry their text as translation keys (`labels`), and the message list
// renders them in the page's language through viewFormat.messageParts;
// the English `text` stays as the fallback. IDs are made up.
import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import { messageParts } from '@/features/sdr/SdrDecoderViews/viewFormat.js';
import { createDecoder as createDpmr } from '@/sdr/decoders/dpmr/decoder.js';
import { createDecoder as createDstar } from '@/sdr/decoders/dstar/decoder.js';
import { createRowStore as createDmrRows } from '@/sdr/decoders/dmr/rows.js';
import { createDpmrLayer2, createRowStore as createDpmrStore } from '@/sdr/decoders/dpmr/rows.js';
import * as dpmrGen from './helpers/dpmrGen.js';
import * as dstarGen from './helpers/dstarGen.js';

const LOCALES = ['en', 'pl', 'de', 'it'];
const load = async locale => {
  const base = (await import(`@/i18n/messages/${locale}/index.js`)).default;
  const sdr = (await import(`@/i18n/messages/${locale}/sdr.js`)).default;
  return createTranslator({ locale, messages: { ...base, ...sdr } });
};

function dpmrRows() {
  const item = dpmrGen.transmissionItem({ mi: dpmrGen.buildMi({ mt: 0, called: 3120101, calling: 3120202 }) });
  const dec = createDpmr({});
  dec.writeBits(item, 1000);
  return dec.snapshot().list.rows;
}
function dstarRows() {
  const frames = [{ sync: true }, { data: [1, 2, 3] }, { data: [4, 5, 6] }];
  const dec = createDstar({});
  dec.writeBits(dstarGen.voicePacket(dstarGen.buildHeader({ own1: 'SP0ABC', companion: 'CQCQCQ' }), frames), 1000);
  return dec.snapshot().list.rows;
}
/** Every dPMR row kind through the real layer-2 engine and row store. */
function dpmrAllKindRows() {
  const store = createDpmrStore();
  const l2 = createDpmrLayer2({ emit: ev => store.onEvent(ev) });
  const m = (mt, extra = {}) => ({ frame: 'message', atMs: 100, mt, called: 3120101, calling: 3120202, format: 1, mode: 0, ...extra });
  for (const mt of [0, 1, 2, 4, 5, 6, 9, 10, 11, 12, 13]) l2.onBurst(m(mt));
  l2.onBurst(m(1, { mode: 9 }));
  l2.onBurst(m(3, { miDetail: [0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 1] }));
  l2.onBurst(m(7)); l2.onBurst(m(8)); l2.onBurst(m(14)); l2.onBurst(m(15));
  l2.onBurst(m(2, { stopped: true }));
  l2.onBurst({ frame: 'beacon', atMs: 100, mt: 11, called: 1, calling: 2, format: 0 });
  l2.onBurst({ frame: 'beacon', atMs: 100, mt: 13, called: 1, calling: 2, format: 0 });
  l2.onBurst({ frame: 'packetHeader', atMs: 100, own: 3120202, called: 3120101 });
  l2.onBurst({ frame: 'end', atMs: 200, et: 1, stat: 7 });
  l2.onBurst({ frame: 'end', atMs: 300, et: 0 });
  return store.snapshot().rows;
}

function dmrSignallingRows() {
  const store = createDmrRows();
  const at = { slot: 1, cc: 3, atMs: 1000 };
  const ops = ['bsDwnAct', 'uuVReq', 'uuAnsRsp', 'nack', 'preCsbk', 'cAloha', 'cMove', 'pvGrant', 'tvGrant', 'btvGrant', 'pdGrant', 'tdGrant', 'pvGrantDx', 'pdGrantDx', 'pClear', 'pProtect', 'mystery'];
  for (const op of ops) store.onEvent({ type: 'csbk', ...at, csbk: { op, src: 3120202, dst: 3120101, pcn: 7, answer: 0x20 } });
  store.onEvent({ type: 'csbk', ...at, csbk: { op: 'uuAnsRsp', answer: 0x21, dst: 5 } });
  store.onEvent({ type: 'csbk', ...at, csbk: { op: 'uuVReq', dst: 5 } });
  store.onEvent({ type: 'csbk', ...at, csbk: { op: 'bsDwnAct' } });
  for (let a = 0; a < 9; a++) store.onEvent({ type: 'csbk', ...at, csbk: { op: 'cBcast', announcement: a } });
  for (const dpf of [0, 1, 2, 3, 13, 14, 15, 9]) store.onEvent({ type: 'dataHeader', ...at, header: { dpf, src: 3120202, dst: 3120101, gi: 1 } });
  store.onEvent({ type: 'dataHeader', ...at, header: { dpf: 2, dst: 5 } });
  store.onEvent({ type: 'dataHeader', ...at, header: { dpf: 2 } });
  for (const coding of ['rate1', 'rate34']) {
    store.onEvent({ type: 'data', ...at, data: { coding, confirmed: true, blocks: 1, octets: 12, serial: 4 } });
    store.onEvent({ type: 'data', ...at, data: { coding, confirmed: true, blocks: 3, octets: 36 } });
  }
  return store.snapshot().list.rows;
}

function dmrRows() {
  const store = createDmrRows();
  store.onEvent({ type: 'call', action: 'start', slot: 1, cc: 3, group: true, dst: 3120101, src: 3120202, atMs: 1000, emergency: true, encrypted: true, mode: 'tier1' });
  store.onEvent({ type: 'call', action: 'start', slot: 2, cc: 3, group: null, dst: null, src: null, atMs: 2000 });
  store.onEvent({ type: 'system', slot: 1, cc: 3, atMs: 3000, system: { model: 'small', net: 12, site: 3 } });
  store.onEvent({ type: 'data', slot: 1, cc: 3, atMs: 4000, data: { coding: 'rate34', confirmed: false, blocks: 3, octets: 36 } });
  return store.snapshot().list.rows;
}

describe('row labels', () => {
  it('every row that has labels names keys that exist in all four locales', async () => {
    const rows = [...dpmrRows(), ...dstarRows(), ...dmrRows()];
    const labelled = rows.filter(r => Array.isArray(r.labels));
    expect(labelled.length).toBeGreaterThanOrEqual(6);
    for (const locale of LOCALES) {
      const t = await load(locale);
      for (const r of labelled) for (const [k] of r.labels) expect(t.has(k), `${locale} ${k}`).toBe(true);
    }
  });

  it('the list shows the rows in the page language, not the English twin', async () => {
    const t = await load('pl');
    const rows = [...dpmrRows(), ...dstarRows(), ...dmrRows()].filter(r => Array.isArray(r.labels));
    for (const r of rows) {
      const { text } = messageParts(r, t);
      expect(text, r.text).not.toBe(r.text);
      expect(text).toBe(r.labels.map(([k, p]) => t(k, p)).join(' · '));
    }
    const dpmrCall = dpmrRows().find(r => r.kind === 'call');
    // IDs are never grouped like counts.
    expect(messageParts(dpmrCall, t).text).toContain('3120101');
    expect(messageParts(dpmrCall, t).text).toMatch(/^Połączenie/);
  });

  it("a dPMR call's duration uses the locale's decimal sign", async () => {
    const call = dpmrRows().find(r => r.kind === 'call');
    const ended = call.labels.find(([k]) => k === 'SdrDecoderDpmr.rows.ended');
    expect(ended).toBeTruthy();
    expect(typeof ended[1].seconds).toBe('number');
    const pl = await load('pl');
    const en = await load('en');
    const secs = ended[1].seconds;
    if (!Number.isInteger(secs)) {
      expect(messageParts(call, pl).text).toContain(String(secs).replace('.', ','));
      expect(messageParts(call, en).text).toContain(String(secs));
    }
  });

  it('D-STAR rows show the call, the latest slow-data and the end', async () => {
    const t = await load('de');
    const row = dstarRows()[0];
    const { text } = messageParts(row, t);
    expect(text).toContain('SP0ABC');
    expect(text).toContain('04 05 06');
    expect(text).not.toContain('01 02 03');
    expect(text).toContain(t('SdrDecoderDstar.rows.ended'));
  });

  it('every dPMR and DMR signalling row kind is fully labelled and renders in Polish, German and Italian', async () => {
    const rows = [...dpmrAllKindRows(), ...dmrSignallingRows()];
    expect(rows.length).toBeGreaterThan(60);
    for (const locale of ['pl', 'de', 'it']) {
      const t = await load(locale);
      for (const r of rows) {
        expect(Array.isArray(r.labels) && r.labels.length > 0, `${r.kind}: ${r.text}`).toBe(true);
        for (const [k] of r.labels) expect(t.has(k), `${locale} ${k}`).toBe(true);
        const { text } = messageParts(r, t);
        expect(text, `${locale} ${r.text}`).not.toBe(r.text);
        // No raw key, no unfilled ICU argument and IDs are never digit-grouped.
        expect(text).not.toMatch(/SdrDecoder|\{|\}/);
        expect(text).not.toMatch(/\d[ .\u00a0\u202f,]\d{3}\b/);
      }
    }
  });

  it('IDs and numbers land in the translated rows', async () => {
    const t = await load('pl');
    const find = frag => dmrSignallingRows().find(r => r.text.includes(frag));
    expect(messageParts(find('Confirmed rate-3/4 data: 1 block'), t).text).toBe('Dane Rate-3/4 z potwierdzeniem: 1 blok, 12 oktetów, numer 4');
    expect(messageParts(find('Channel grant: talkgroup voice'), t).text).toContain('3120101 od 3120202');
    const ctl = dpmrAllKindRows().find(r => r.text.startsWith('Maintenance'));
    expect(messageParts(ctl, t).text).toContain('3120202 → 3120101');
  });

  it('the dPMR note no longer claims encrypted content is flagged, and the dead key is gone', async () => {
    for (const locale of LOCALES) {
      const msgs = (await import(`@/i18n/messages/${locale}/SdrDecoderDpmr.json`)).default;
      expect(msgs.rows.encryptedContent).toBeUndefined();
      // No Encrypted column (it could only ever read "No").
      expect(msgs.columns.encrypted).toBeUndefined();
      expect(msgs.hfNote).toBeTruthy();
    }
    expect((await import('@/i18n/messages/en/SdrDecoderDpmr.json')).default.hfNote).not.toMatch(/flagged/i);
  });

  it('falls back to the English text when a key is missing', () => {
    const t = createTranslator({ locale: 'en', messages: {} });
    for (const r of [...dpmrRows(), ...dstarRows(), ...dmrRows()]) expect(messageParts(r, t).text).toBe(r.text);
  });
});
