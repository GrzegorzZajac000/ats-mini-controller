// App code (not a port).
// A DSC call in the message list carries its nature of
// distress and its position after the MMSI. The DSC
// card's filter note (SdrDecoderDsc.filterNote) is gone.
import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import en from '@/i18n/messages/en/index.js';
import enSdr from '@/i18n/messages/en/sdr.js';
import { messageParts } from '@/features/sdr/SdrDecoderViews/viewFormat.js';

const messages = { ...en, ...enSdr };
const t = createTranslator({ locale: 'en', messages });

describe('DSC rows in the list', () => {
  it('a distress alert shows the kind, the MMSI, the nature and the position', () => {
    const row = { key: 'd1', labelKey: 'SdrDecoderDsc.kinds.distressAlert', call: '211234560', nature: 101, lat: 54.5, lon: -4.25, utc: '12:34', text: 'x' };
    const parts = messageParts(row, t);
    expect(parts.text).toBe('Distress alert');
    expect(parts.meta).toBe(`211234560 · ${messages.SdrDecoderDsc.natures.flooding} · 54°30′N 004°15′W 12:34 UTC`);
  });

  it('a call without nature or position shows the kind and MMSI only', () => {
    const parts = messageParts({ key: 'd2', labelKey: 'SdrDecoderDsc.kinds.safety', call: '002111240', text: 'x' }, t);
    expect(parts.meta).toBe('002111240');
  });

  it('no locale has the filter note any more (the DSC namespace itself stays)', async () => {
    for (const locale of ['en', 'pl', 'de', 'it']) {
      const m = (await import(`@/i18n/messages/${locale}/sdr.js`)).default;
      expect(m.SdrDecoderDsc, locale).toBeTruthy();
      expect(m.SdrDecoderDsc, locale).not.toHaveProperty('filterNote');
    }
  });
});
