// Registry of third-party vendors that need consent. Adding or changing a
// vendor or purpose: bump CONSENT_VERSION and set the entry's `since` to it,
// so people with analytics on see the update banner once. Rewording the
// consent text alone does not bump it.
//
// KNOWN GAP, fix before adding a second vendor: saveChoice sets `vendors` to
// the whole registry, so pressing Save in the settings re-grants a vendor the
// person dismissed in the update banner.
export const CONSENT_VERSION = 1;
export const GA_VENDOR_ID = 'ga4';

export const VENDORS = [
  {
    id: GA_VENDOR_ID,
    purpose: 'analytics',
    since: 1,
    company: 'Google Ireland Limited',
    cookies: [
      { name: '_ga', purposeKey: 'gaVisitorPurpose', retentionKey: 'gaVisitorRetention' },
      { name: '_ga_<id>', purposeKey: 'gaSessionPurpose', retentionKey: 'gaSessionRetention' },
    ],
    transferKey: 'transferUS',
  },
];

// Without a measurement ID there is no vendor to ask about.
export const analyticsAvailable = () => Boolean(process.env.NEXT_PUBLIC_GA_ID);
