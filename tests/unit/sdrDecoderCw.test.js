// App code (not a port). The CW decoder adapter: keyed 700 Hz Morse at 48 kHz in VFO-loop blocks decodes to one
// MessageList row per line; a row closes after 2 s of stream silence or at
// 80 characters; rows carry the stream time and the VFO; the pitch setting
// moves the decoder; reset clears the rows but not the count. The text
// rows' rules are pinned on textRows.js directly.
import { describe, expect, it } from 'vitest';
import { createDecoder } from '@/sdr/decoders/cw/decoder.js';
import { createTextRows, TEXT_MAX_ROWS, TEXT_ROW_MAX_CHARS, TEXT_ROW_SILENCE_MS } from '@/sdr/decoders/textRows.js';
import { AUDIO_RATE, STREAM_START, cut, cwAudio, feed } from './helpers/decoderAudio.js';

const make = (settings = {}) => createDecoder({ rateHz: AUDIO_RATE, settings: { freqHz: 14_060_000, ...settings }, now: () => 1 });

describe('the CW adapter', () => {
  it('decodes 20 wpm Morse into one row, stamped with the stream time and the VFO, closed after the silence', () => {
    const d = make();
    feed(d, cut(cwAudio('CQ TEST DE SP0ATS')));
    const rows = d.snapshot().list.rows;
    expect(rows.map(r => r.text)).toEqual(['CQ TEST DE SP0ATS']);
    expect(rows[0]).toMatchObject({ key: 'cw1', freqHz: 14_060_000 });
    expect(rows[0].atMs).toBeGreaterThan(STREAM_START);
    expect(rows[0].atMs).toBeLessThan(STREAM_START + 10_000);
    expect(d.stats().messages).toBe(1);
  });

  it('decodes at 10 dB SNR', () => {
    const d = make();
    feed(d, cut(cwAudio('CQ CQ DE SP5XYZ K', { snrDb: 10 })));
    expect(d.snapshot().list.rows.map(r => r.text)).toEqual(['CQ CQ DE SP5XYZ K']);
  });

  it('follows the pitch setting (600 Hz Morse with pitchHz 600, set at start or later)', () => {
    const audio = cut(cwAudio('TEST 599', { pitch: 600 }));
    const atStart = make({ pitchHz: 600 });
    feed(atStart, audio);
    expect(atStart.snapshot().list.rows.map(r => r.text)).toEqual(['TEST 599']);
    const later = make();
    later.setSettings({ pitchHz: 600 });
    feed(later, audio);
    expect(later.snapshot().list.rows.map(r => r.text)).toEqual(['TEST 599']);
  });

  it('a new frequency goes on the next rows; reset clears rows and keeps the count', () => {
    const d = make();
    let at = feed(d, cut(cwAudio('CQ')));
    d.setSettings({ freqHz: 7_030_000 });
    feed(d, cut(cwAudio('DE SP0ATS')), at);
    const rows = d.snapshot().list.rows;
    expect(rows.map(r => [r.text, r.freqHz])).toEqual([['CQ', 14_060_000], ['DE SP0ATS', 7_030_000]]);
    const before = d.snapshot();
    d.reset();
    expect(d.snapshot()).not.toBe(before);
    expect(d.snapshot().list.rows).toEqual([]);
    expect(d.stats().messages).toBe(2);
  });
});

describe('textRows', () => {
  it('a row is a line: closes after the silence, at 80 characters, or on a newline; no leading space', () => {
    const r = createTextRows({ prefix: 't', freqHz: 1 });
    expect(r.view()).toBeNull();
    r.append('AB', 0);
    const v1 = r.view();
    expect(r.view()).toBe(v1);
    r.append('C', 100);
    const v2 = r.view();
    expect(v2).not.toBe(v1);
    expect(v2.list.rows[0]).not.toBe(v1.list.rows[0]);
    r.tick(100 + TEXT_ROW_SILENCE_MS - 1);
    expect(r.messages).toBe(0);
    r.tick(100 + TEXT_ROW_SILENCE_MS);
    expect(r.messages).toBe(1);
    r.append(' X'.padEnd(TEXT_ROW_MAX_CHARS + 6, 'Y'), 5000);
    const texts = r.view().list.rows.map(row => row.text);
    expect(texts[1]).toHaveLength(TEXT_ROW_MAX_CHARS);
    expect(texts[1][0]).toBe('X');
    expect(r.messages).toBe(2);
    r.append('\nZ', 6000);
    expect(r.view().list.rows.map(row => row.text).at(-1)).toBe('Z');
    expect(r.messages).toBe(3);
  });

  it('keeps at most 500 rows and counts the dropped ones', () => {
    const r = createTextRows({ prefix: 't' });
    for (let i = 0; i < TEXT_MAX_ROWS + 3; i++) r.append(`L${i}\n`, i);
    const list = r.view().list;
    expect(list.rows).toHaveLength(TEXT_MAX_ROWS);
    expect(list.dropped).toBe(3);
    expect(list.rows[0].text).toBe('L3');
    expect(Object.isFrozen(list.rows[0])).toBe(true);
  });
});
