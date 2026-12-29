import { describe, expect, it } from 'vitest';
import { getArticle } from '../en/guide.js';
import { getGearItem } from '../en/gear.js';
import { getLocalizedArticle } from '../guide.js';
import { getLocalizedGearItem } from '../gear.js';
import { GUIDE_TRANSLATIONS } from './guide.js';
import { GEAR_TRANSLATIONS } from './gear.js';

const links = blocks => JSON.stringify(blocks).match(/\]\(\/[^)]+\)/g)?.sort() ?? [];
const shape = blocks => blocks.map(block => [block.type, block.items?.length, block.columns?.length, block.rows?.map(row => row.length), block.ids]);

describe('German translations', () => {
  it.each(Object.keys(GUIDE_TRANSLATIONS))('guide %s matches its English original', slug => {
    const en = getArticle(slug);
    const de = GUIDE_TRANSLATIONS[slug];
    expect(shape(de.body)).toEqual(shape(en.body));
    expect(links(de.body)).toEqual(links(en.body));
    expect(de.faqs?.length).toBe(en.faqs?.length);
  });

  it.each(Object.keys(GEAR_TRANSLATIONS))('gear page %s matches its English original', slug => {
    const en = getGearItem(slug);
    const de = GEAR_TRANSLATIONS[slug];
    expect(shape(de.body)).toEqual(shape(en.body));
    expect(links(de.body)).toEqual(links(en.body));
    expect(Object.keys(de.productDescriptions).sort()).toEqual(en.products.map(p => p.productId).sort());
  });

  it('applies only on /de, and only to the translated pages', () => {
    expect(getLocalizedArticle('de', 'firmware-versions').contentLocale).toBe('de');
    expect(getLocalizedArticle('de', 'firmware-versions').devices).toEqual(getArticle('firmware-versions').devices);
    expect(getLocalizedArticle('de', 'rds').contentLocale).toBeUndefined();
    expect(getLocalizedArticle('it', 'firmware-versions').contentLocale).toBeUndefined();
    expect(getLocalizedArticle('de', 'no-such-guide')).toBeNull();
    const gear = getLocalizedGearItem('de', 'ats-mini-radio');
    expect(gear.products.map(p => p.sourceUrl)).toEqual(getGearItem('ats-mini-radio').products.map(p => p.sourceUrl));
    expect(gear.products[0].description).toBe(GEAR_TRANSLATIONS['ats-mini-radio'].productDescriptions[gear.products[0].productId]);
  });
});
