import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// Two people with E4000 sticks hit the "tuner not recognised" card in November
// 2026 (reports #3 and #7). The card now says which tuners work and that
// E4000/FC0012/FC0013 sticks do not, in every locale.
describe('the unknown-tuner card copy', () => {
  for (const locale of ['en', 'pl', 'de', 'it']) {
    it(`${locale}: names the supported and the unsupported tuners`, () => {
      const messages = JSON.parse(readFileSync(`src/i18n/messages/${locale}/SdrConnect.json`, 'utf8'));
      const body = JSON.stringify(messages).match(/"unknownTunerBody":"((?:[^"\\]|\\.)*)"/)[1];
      for (const name of ['R820T', 'R820T2', 'R828D', 'E4000', 'FC0012', 'FC0013']) expect(body).toContain(name);
    });
  }
});
