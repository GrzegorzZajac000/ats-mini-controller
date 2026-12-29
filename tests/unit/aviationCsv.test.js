// App code (not a port).
import { describe, expect, it } from 'vitest';
import { parseCsv, parseCsvObjects } from '@/sdr/aviation/csv.js';

describe('aviation CSV parser (RFC 4180)', () => {
  it('splits plain fields and lines', () => {
    expect(parseCsv('a,b,c\n1,2,3\n')).toEqual([['a', 'b', 'c'], ['1', '2', '3']]);
  });

  it('keeps commas, quotes and line breaks inside quoted fields', () => {
    expect(parseCsv('"x, y","say ""hi""","two\nlines"\n')).toEqual([['x, y', 'say "hi"', 'two\nlines']]);
  });

  it('reads CRLF, a missing final newline and a byte-order mark', () => {
    expect(parseCsv('﻿a,b\r\n1,2\r\n3,4')).toEqual([['a', 'b'], ['1', '2'], ['3', '4']]);
  });

  it('keeps empty fields, also at the end of a line and quoted', () => {
    expect(parseCsv('a,,c,\n,"",\n')).toEqual([['a', '', 'c', ''], ['', '', '']]);
  });

  it('reads a doubled quote inside a quoted field as one quote, the comma after it inside the field', () => {
    expect(parseCsv('"a""b,c"\n')).toEqual([['a"b,c']]);
    expect(parseCsv('"""",x\n')).toEqual([['"', 'x']]);
    expect(parseCsv('"a""""b"\n')).toEqual([['a""b']]);
  });

  it('keeps a quote inside an unquoted field literal', () => {
    expect(parseCsv('a"b,c\n')).toEqual([['a"b', 'c']]);
    expect(parseCsv('a""b,"c"\n')).toEqual([['a""b', 'c']]);
    expect(parseCsv('5\'6",x\n')).toEqual([['5\'6"', 'x']]);
  });

  it('skips blank lines', () => {
    expect(parseCsv('a\n\n\nb\r\n\r\n')).toEqual([['a'], ['b']]);
  });

  it('maps rows to objects by the header, missing trailing fields as empty', () => {
    expect(parseCsvObjects('"id","name","x"\n1,"A, B"\n2,C,9\n')).toEqual([
      { id: '1', name: 'A, B', x: '' },
      { id: '2', name: 'C', x: '9' },
    ]);
  });

  it('refuses an unterminated quoted field', () => {
    expect(() => parseCsv('"open,field\n')).toThrow(/quote/i);
  });
});
