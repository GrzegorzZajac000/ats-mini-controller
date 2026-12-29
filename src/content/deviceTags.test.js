// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { gearArticleLd, guideArticleLd } from '@/functions/jsonLd';
import { DEVICE_IDS, gearItemDevices, isValidDeviceList, unionDevices } from './devices';
import * as enGear from './en/gear';
import * as enGuide from './en/guide';
import * as plGear from './pl/gear';
import * as plGuide from './pl/guide';

const LOCALES = { en: { guide: enGuide, gear: enGear }, pl: { guide: plGuide, gear: plGear } };

describe('device tags', () => {
  it('isValidDeviceList accepts only non-empty lists of known ids without repeats', () => {
    expect(isValidDeviceList(['ats-mini'])).toBe(true);
    expect(isValidDeviceList(['rtl-sdr', 'ats-mini'])).toBe(true);
    for (const bad of [undefined, null, 'ats-mini', [], ['hackrf'], ['ats-mini', 'ats-mini'], ['ATS Mini']]) {
      expect(isValidDeviceList(bad)).toBe(false);
    }
    expect(unionDevices([['rtl-sdr'], ['ats-mini', 'rtl-sdr']])).toEqual(DEVICE_IDS);
  });

  for (const [locale, { guide, gear }] of Object.entries(LOCALES)) {
    it(`[${locale}] every guide carries at least one valid device tag`, () => {
      for (const article of guide.GUIDE_ARTICLES) {
        expect(isValidDeviceList(article.devices), article.slug).toBe(true);
      }
    });

    it(`[${locale}] every gear product carries at least one valid device tag, and every page has tags`, () => {
      for (const entry of gear.GEAR_ITEMS) {
        expect(gearItemDevices(entry).length, entry.slug).toBeGreaterThan(0);
        for (const product of entry.products) {
          expect(isValidDeviceList(product.devices), `${entry.slug}/${product.productId}`).toBe(true);
        }
      }
    });

    it(`[${locale}] both devices have guides and products`, () => {
      for (const id of DEVICE_IDS) {
        expect(guide.GUIDE_ARTICLES.some(a => a.devices.includes(id)), `guide for ${id}`).toBe(true);
        expect(gear.GEAR_PRODUCTS.some(p => p.devices.includes(id)), `product for ${id}`).toBe(true);
      }
    });

    it(`[${locale}] every guide section id is known and every RTL-SDR guide sits in a section`, () => {
      const sections = new Set(guide.GUIDE_SECTIONS.map(s => s.id));
      for (const article of guide.GUIDE_ARTICLES) expect(sections.has(article.section), article.slug).toBe(true);
    });
  }

  it('Polish guides and gear carry the same slugs, product ids and tags as English', () => {
    const guides = mod => mod.GUIDE_ARTICLES.map(a => [a.slug, a.section, a.devices]);
    expect(guides(plGuide)).toEqual(guides(enGuide));
    const products = mod => mod.GEAR_ITEMS.map(e => [e.slug, e.category, e.products.map(p => [p.productId, p.sourceUrl, p.devices])]);
    expect(products(plGear)).toEqual(products(enGear));
  });

  it('product ids are unique across the catalogue, so the sync and the anchors stay unambiguous', () => {
    const ids = enGear.GEAR_PRODUCTS.map(p => p.productId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of enGear.GEAR_PRODUCTS) expect(p.sourceUrl).toBe(`https://www.aliexpress.com/item/${p.productId}.html`);
  });

  it('guides never promise what RTL-SDR mode does not do', () => {
    for (const mod of [enGuide, plGuide]) {
      for (const article of mod.GUIDE_ARTICLES.filter(a => a.devices.includes('rtl-sdr'))) {
        const text = JSON.stringify(article).toLowerCase();
        expect(text, article.slug).not.toMatch(/ats-mini-controller/);
        // rtl_tcp is only ever named as something the app does not offer or must be closed.
        for (const m of text.matchAll(/rtl_tcp/g)) {
          const around = text.slice(Math.max(0, m.index - 200), m.index + 200);
          expect(around, article.slug).toMatch(/no |nie |close|zamknij|cannot|not /);
        }
      }
    }
  });

  it('the JSON-LD `about` names every device a page is tagged with', () => {
    const t = key => key;
    const about = ld => [ld.about].flat().map(thing => thing.name);
    expect(about(guideArticleLd(enGuide.getArticle('rtl-sdr-decoders'), { locale: 'en', t }))).toEqual(['jsonLd.aboutRtlSdrName']);
    expect(about(guideArticleLd(enGuide.getArticle('rds'), { locale: 'en', t }))).toEqual(['jsonLd.aboutRadioName', 'jsonLd.aboutRtlSdrName']);
    expect(about(guideArticleLd(enGuide.getArticle('calibration-ssb'), { locale: 'en', t }))).toEqual(['jsonLd.aboutRadioName']);
    expect(about(gearArticleLd(enGear.getGearItem('rtl-sdr-antennas'), { locale: 'en', t, snapshotById: new Map() }))).toEqual(['jsonLd.aboutRtlSdrName']);
  });
});
