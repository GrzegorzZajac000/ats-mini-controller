// The bands with a page of their own (/on-air/<slug>), in kHz. `from`/`to` is
// the allocated broadcast band, shown to the reader; `listFrom`/`listTo` is
// what the list covers, because broadcasters also use the edges just outside.
// Longwave, 120 m and 11 m have no page: the schedule holds none to a handful
// of broadcasts there (2026-12-22), and an empty page helps nobody. They are
// still on /on-air. Imported by the sitemap: keep it free of other imports.
export const ON_AIR_BANDS = Object.freeze([
  { slug: 'mw', from: 526.5, to: 1705, listFrom: 520, listTo: 1710 },
  { slug: '90m', from: 3200, to: 3400, listFrom: 3200, listTo: 3400 },
  { slug: '75m', from: 3900, to: 4000, listFrom: 3900, listTo: 4000 },
  { slug: '60m', from: 4750, to: 5060, listFrom: 4750, listTo: 5065 },
  { slug: '49m', from: 5900, to: 6200, listFrom: 5800, listTo: 6300 },
  { slug: '41m', from: 7200, to: 7450, listFrom: 7200, listTo: 7600 },
  { slug: '31m', from: 9400, to: 9900, listFrom: 9300, listTo: 9995 },
  { slug: '25m', from: 11600, to: 12100, listFrom: 11500, listTo: 12200 },
  { slug: '22m', from: 13570, to: 13870, listFrom: 13550, listTo: 13900 },
  { slug: '19m', from: 15100, to: 15830, listFrom: 15000, listTo: 15900 },
  { slug: '16m', from: 17480, to: 17900, listFrom: 17450, listTo: 17950 },
  { slug: '15m', from: 18900, to: 19020, listFrom: 18890, listTo: 19030 },
  { slug: '13m', from: 21450, to: 21850, listFrom: 21440, listTo: 21860 },
].map(Object.freeze));
