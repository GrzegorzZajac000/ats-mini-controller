// App code (not a port).
// PskFeed's connection badge names every status usePskLive reports
// ('idle' | 'connecting' | 'live' | 'error'): the keys `spots.psk_<status>`
// were pruned with the dead keys on 2026-09-28 (a grep cannot see a template
// key), and the badge showed a raw key. tests/utils/render.js
// fails any test on a next-intl MISSING_MESSAGE.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithIntl } from '../../../../tests/utils/render';
import PskFeed from './PskFeed';

const STATUSES = ['idle', 'connecting', 'live', 'error'];
const EN = { idle: 'Idle', connecting: 'Connecting…', live: 'Live', error: 'Connection failed' };

const sources = status => ({
  geo: { loading: false, error: null, detectLocation: () => {} },
  grid4: 'JO91',
  psk: { status, spots: [] },
  pskSpots: [],
  pskBands: [],
  retryPsk: () => {},
  favOnly: false,
  setFavOnly: () => {},
  favoriteKeys: new Set(),
  toggleFavorite: () => {},
});

describe('PskFeed: the connection badge', () => {
  for (const status of STATUSES) {
    it(`says "${EN[status]}" for '${status}', with no missing message`, () => {
      renderWithIntl(<PskFeed sources={sources(status)} canTune canSave={false} onTune={() => {}} />);
      expect(screen.getByText(EN[status])).toBeInTheDocument();
      expect(screen.queryByText(/spots\.psk_/)).not.toBeInTheDocument();
    });
  }

  it('every locale has a word for every status', () => {
    for (const locale of ['en', 'pl', 'de', 'it']) {
      const file = path.resolve(process.cwd(), `src/i18n/messages/${locale}/MemorySidebar.json`);
      const spots = JSON.parse(readFileSync(file, 'utf8')).spots;
      for (const status of STATUSES) {
        expect(typeof spots[`psk_${status}`], `${locale} spots.psk_${status}`).toBe('string');
        expect(spots[`psk_${status}`].length, `${locale} spots.psk_${status}`).toBeGreaterThan(0);
      }
    }
  });
});
