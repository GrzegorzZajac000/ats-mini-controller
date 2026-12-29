// Two pure helpers the trackers and the reporters share. A leaf on purpose: the
// error reporter and the report dialog are layout roots of their own and must
// not import a tracker just to name an error (tests/unit/reporting/importBoundary.test.js).

// A hyphen is allowed for the RTL-SDR connect codes ('no-usb', 'linux-busy').
const NAME = /^[A-Za-z][A-Za-z0-9-]{0,39}$/;

/** The class of an error: its `name`, or "Error". Never the message, which can carry device text. */
export function classifyError(err) {
  const name = err && typeof err === 'object' ? err.name : null;
  return typeof name === 'string' && NAME.test(name) ? name : 'Error';
}

const BUCKETS = [[1000, 'lt1s'], [3000, '1to3s'], [10000, '3to10s'], [30000, '10to30s']];

/** A coarse duration, so the report shows "slow" without exact timings. */
export function durationBucket(ms) {
  if (!Number.isFinite(ms) || ms < 0) return 'unknown';
  for (const [limit, label] of BUCKETS) if (ms < limit) return label;
  return 'gt30s';
}
