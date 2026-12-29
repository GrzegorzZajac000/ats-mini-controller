'use client';

import { useSyncExternalStore } from 'react';
import { readSponsorCardDismissed, subscribeSponsorCard } from './sponsorCardStore';

/** Whether this visitor hid the sponsor card (sponsorCardStore.js). */
export default function useSponsorCardDismissed() {
  return useSyncExternalStore(subscribeSponsorCard, readSponsorCardDismissed, () => false);
}
