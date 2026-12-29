import { describe, expect, it } from 'vitest';
import { getRtlSdrPage } from './rtlSdrPage';

const shape = page => page.body.map(block => [block.type, block.items?.length]);
const links = page => JSON.stringify(page.body).match(/\]\(\/[^)]*\)/g).sort();
const en = getRtlSdrPage('en');

describe('the /rtl-sdr page', () => {
  it.each(['pl', 'it', 'de'])('%s has the same fields, blocks and links as English', locale => {
    const page = getRtlSdrPage(locale);
    expect(Object.keys(page).sort()).toEqual(Object.keys(en).sort());
    expect(shape(page)).toEqual(shape(en));
    expect(links(page)).toEqual(links(en));
    expect(page.faqs.length).toBe(en.faqs.length);
  });
});
