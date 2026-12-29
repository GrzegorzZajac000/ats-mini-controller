// The guide and gear page slugs, and nothing else, for the sitemap.
// sitemap.js is a route handler: it gets its own chunking context, so
// importing @/content/guide or @/content/gear there put a second copy of every
// guide and gear text, English and Polish, into the Worker (~150 KiB gzip,
// measured 2026-11-04). Slugs are identical across locales.
// Pinned to both content modules by src/content/slugs.test.js: a new guide or
// gear page fails that test until it is listed here.

export const GUIDE_SLUGS = Object.freeze([
  'connecting-usb-bluetooth',
  'ats-mini-bluetooth-setup',
  'reading-the-status-panel',
  'bands-and-band-plan',
  'tuning-frequency-steps',
  'reception-modes',
  'calibration-ssb',
  'bandwidth-selectivity',
  'gain-agc-attenuator',
  'audio-streaming',
  'seek-stations',
  'spectrum-scanner',
  'memory-channels',
  'eibi-schedule-browser',
  'display-themes',
  'rds',
  'screenshots-and-gallery',
  'power-battery-sleep',
  'propagation-weather',
  'keyboard-shortcuts-terminal',
  'firmware-versions',
  'alternative-firmware',
  'installing-firmware',
  'firmware-backup-recovery',
  'installing-monster-firmware',
  'installing-berndt-firmware',
  'best-antenna-for-ats-mini',
  'ats-mini-starter-kit',
  'ats-mini-versions-compared',
  'rtl-sdr-getting-started',
  'rtl-sdr-status-strip',
  'rtl-sdr-keyboard-shortcuts',
  'switching-ats-mini-rtl-sdr',
  'rtl-sdr-workspace-spectrum-vfos',
  'rtl-sdr-hf-reception',
  'rtl-sdr-recording-iq-files',
  'rtl-sdr-decoders',
  'rtl-sdr-scanner-bookmarks',
  'rtl-sdr-troubleshooting',
  'rtl-sdr-choosing-stick-antennas',
]);

export const GEAR_SLUGS = Object.freeze([
  'ats-mini-radio',
  'antennas',
  'adapters',
  'accessories',
  'rtl-sdr-receivers',
  'rtl-sdr-antennas',
]);
