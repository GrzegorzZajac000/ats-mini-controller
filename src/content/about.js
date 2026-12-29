// Data behind the About page (src/features/content/views/AboutView.js and the
// route's metadata and FAQPage structured data).
// Single source for the FAQ ids: rendered as the <dl> below AND emitted as
// FAQPage structured data, so the two can never drift apart.
export const FAQ_IDS = ['free', 'firmware', 'browser', 'transport', 'transmit', 'rtlsdr'];

// Third-party code the firmware installer (/firmware) is built on. This is
// the FULL-form credit: it names the copyright holders and makes the actual
// licence text reachable, not just the licence name. /firmware's own
// attribution section (src/app/[locale]/firmware/page.js) is the short form
// shown above the wizard itself — keep the two in sync, never contradicting.
// esptool-js ships no NOTICE file (verified against the installed package
// under node_modules/esptool-js), so linking the licence text shipped at the
// exact pinned tag, alongside the copyright notice in the prose below,
// discharges the Apache-2.0 obligation; nothing more elaborate is required.
export const ESPTOOL_URL = 'https://github.com/espressif/esptool-js';
export const ESPTOOL_LICENCE_URL = 'https://github.com/espressif/esptool-js/blob/v0.6.1/LICENSE';
export const FIRMWARE_LICENCE_URL = 'https://github.com/esp32-si4732/ats-mini/blob/main/LICENSE';
// LGPL-3.0: the exact version shipped, unmodified, with its source (the npm
// package holds the unminified dist/lamejs.js). Keep in step with package.json.
export const LAMEJS_SOURCE_URL = 'https://www.npmjs.com/package/@breezystack/lamejs/v/1.2.7?activeTab=code';

// Open-source code that reaches the visitor's browser (runtime libraries,
// lazily loaded modules, self-hosted fonts). Holder lines are copied from each
// package's own licence file in node_modules; where that file carries no
// copyright line (atob-lite, @swc/helpers, lamejs) the package.json author is
// used instead, and ft8_lib and the Geist fonts — not npm packages here — use
// their upstream licence. That keeps the notices those licences ask for on the
// page.
// Terms of service §12 points readers here for this list: when a runtime
// dependency is added, removed or relicensed, update this array.
// `note` names a key under AboutPage.licences.notes (rendered below with a
// literal key each, so scripts/test-messages.mjs can check their tags).
export const THIRD_PARTY = [
  { name: 'Next.js', url: 'https://github.com/vercel/next.js', holder: '© 2025 Vercel, Inc.', licence: 'MIT', licenceUrl: 'https://github.com/vercel/next.js/blob/canary/license.md' },
  { name: 'React, React DOM', url: 'https://github.com/facebook/react', holder: '© Meta Platforms, Inc. and affiliates', licence: 'MIT', licenceUrl: 'https://github.com/facebook/react/blob/main/LICENSE' },
  { name: 'next-intl, use-intl', url: 'https://github.com/amannn/next-intl', holder: '© 2024 Jan Amann', licence: 'MIT', licenceUrl: 'https://github.com/amannn/next-intl/blob/main/LICENSE' },
  { name: 'intl-messageformat (FormatJS)', url: 'https://github.com/formatjs/formatjs', holder: '© 2023, Oath Inc.', licence: 'BSD-3-Clause', licenceUrl: 'https://github.com/formatjs/formatjs/blob/main/packages/intl-messageformat/LICENSE.md' },
  { name: '@swc/helpers', url: 'https://github.com/swc-project/swc', holder: '© 강동윤 and SWC contributors', licence: 'Apache-2.0', licenceUrl: 'https://github.com/swc-project/swc/blob/main/LICENSE' },
  { name: 'Lucide (lucide-react)', url: 'https://lucide.dev', holder: '© 2026 Lucide Icons and Contributors', licence: 'ISC', licenceUrl: 'https://github.com/lucide-icons/lucide/blob/main/LICENSE', note: 'lucide' },
  { name: 'Geist, Geist Mono', url: 'https://vercel.com/font', holder: '© 2024 The Geist Project Authors', licence: 'SIL Open Font License 1.1', licenceUrl: 'https://github.com/vercel/geist-font/blob/main/OFL.txt' },
  { name: 'u8-mqtt', url: 'https://github.com/shanewholloway/js-u8-mqtt', holder: '© 2020, Shane Holloway', licence: 'BSD-2-Clause', licenceUrl: 'https://github.com/shanewholloway/js-u8-mqtt/blob/master/LICENSE' },
  { name: 'lamejs (@breezystack/lamejs)', url: LAMEJS_SOURCE_URL, holder: '© Alex Zhukov (lamejs) and the LAME authors', licence: 'LGPL-3.0', licenceUrl: 'https://www.gnu.org/licenses/lgpl-3.0.html', note: 'lame' },
  // ft8_lib: the port in src/decoders/ft8/, run by the ATS decoder panel and by the RTL-SDR FT8 decoder (src/sdr/decoders/ft8/decoder.js),
  // and its FT4 parts in src/sdr/decoders/ft4/{constants,decode}.js (the FT8 CRC, LDPC and message modules reused).
  { name: 'ft8_lib', url: 'https://github.com/kgoba/ft8_lib', holder: '© 2018 Kārlis Goba', licence: 'MIT', licenceUrl: 'https://github.com/kgoba/ft8_lib/blob/master/LICENSE', note: 'ft8' },
  // DAB-Radio: the port in src/sdr/decoders/dab/{prs,mapper,ofdm,fic,fig,tables,msc,superframe,pad,dls}.js
  // (the RTL-SDR DAB+ decoder); its Viterbi, Reed-Solomon, FFT and
  // audio code are not ported (own code or the browser's).
  { name: 'DAB-Radio', url: 'https://github.com/williamyang98/DAB-Radio', holder: '© 2022 William Yang', licence: 'MIT', licenceUrl: 'https://github.com/williamyang98/DAB-Radio/blob/master/LICENSE.txt' },
  // meteor_demod and meteor_decode: the ports in src/sdr/decoders/meteor/
  // (the RTL-SDR Meteor-M LRPT decoder); meteor_decode's Viterbi and
  // Reed-Solomon decoders are not ported (the app's own fec/ replaces them).
  { name: 'meteor_demod', url: 'https://github.com/dbdexter-dev/meteor_demod', holder: '© 2021 dbdexter-dev', licence: 'MIT', licenceUrl: 'https://github.com/dbdexter-dev/meteor_demod/blob/master/LICENSE' },
  { name: 'meteor_decode', url: 'https://github.com/dbdexter-dev/meteor_decode', holder: '© 2021 dbdexter-dev', licence: 'MIT', licenceUrl: 'https://github.com/dbdexter-dev/meteor_decode/blob/master/LICENSE' },
  // satellite.js: the near-earth SGP4 port in src/sdr/sat/ (pass
  // prediction in the Meteor-M decoder's Worker). It derives from Brandon
  // Rhodes' python-sgp4 (MIT), whose line is kept with it.
  { name: 'satellite.js', url: 'https://github.com/shashwatak/satellite-js', holder: '© 2013 Shashwat Kandadai, UCSC Jack Baskin School of Engineering; © 2012–2016 Brandon Rhodes', licence: 'MIT', licenceUrl: 'https://github.com/shashwatak/satellite-js/blob/master/LICENSE.md' },
  // The RTL-SDR mode's USB, demodulator-chip and tuner layer (src/sdr/{usb,
  // device,tuner}/, errors.js), its low-pass FIR design (dsp/filters.js)
  // and its AM carrier tracker (demod/am-demodulator.js). These ship no
  // copyright line in their LICENSE files, so the holders are copied from
  // the upstream source headers; public/third-party-licenses.txt carries
  // those lines verbatim and the Apache text, linked below the list
  // (THIRD_PARTY_NOTICES_URL).
  { name: 'rtlsdrjs', url: 'https://github.com/sandeepmistry/rtlsdrjs', holder: '© 2013 Google Inc., © 2018 Sandeep Mistry', licence: 'Apache-2.0', licenceUrl: 'https://github.com/sandeepmistry/rtlsdrjs/blob/master/LICENSE', note: 'rtlsdr' },
  { name: 'Radio Receiver (radioreceiver)', url: 'https://github.com/google/radioreceiver', holder: '© 2013 Google Inc.', licence: 'Apache-2.0', licenceUrl: 'https://github.com/google/radioreceiver/blob/master/LICENSE', note: 'radioreceiver' },
  { name: 'webrtlsdr', url: 'https://github.com/jtarrio/webrtlsdr', holder: '© 2024 Jacobo Tarrio Barreiro, © 2013 Google Inc.', licence: 'Apache-2.0', licenceUrl: 'https://github.com/jtarrio/webrtlsdr/blob/main/LICENSE', note: 'rtlsdr' },
  { name: 'jtarrio/signals', url: 'https://github.com/jtarrio/signals', holder: '© 2024 Jacobo Tarrio Barreiro, © 2013 Google Inc.', licence: 'Apache-2.0', licenceUrl: 'https://github.com/jtarrio/signals/blob/main/LICENSE', note: 'signals' },
  { name: 'pako', url: 'https://github.com/nodeca/pako', holder: '© 2014-2017 Vitaly Puzrin and Andrei Tuputcyn', licence: 'MIT, Zlib', licenceUrl: 'https://github.com/nodeca/pako/blob/master/LICENSE', note: 'esptoolDeps' },
  { name: 'atob-lite', url: 'https://github.com/hughsk/atob-lite', holder: '© Hugh Kennedy', licence: 'MIT', licenceUrl: 'https://github.com/hughsk/atob-lite/blob/master/LICENSE.md', note: 'esptoolDeps' },
  { name: 'tslib', url: 'https://github.com/microsoft/tslib', holder: '© Microsoft Corporation', licence: '0BSD', licenceUrl: 'https://github.com/microsoft/tslib/blob/main/LICENSE.txt', note: 'esptoolDeps' },
  // Data, not code: the airports, frequencies and navaids of the RTL-SDR
  // Stations tab's Aviation source (public/data/aviation/v1/, built by
  // scripts/build-aviation-data.mjs). Public domain, so no attribution is
  // owed; credited all the same.
  { name: 'OurAirports', url: 'https://ourairports.com/data/', holder: 'Airport, frequency and navaid data by OurAirports and its contributors', licence: 'Unlicense (public domain)', licenceUrl: 'https://unlicense.org/' },
  // Data, not code: the land, coastlines and borders of the RTL-SDR
  // decoders' map (public/data/map/v1/ne50m.json, built by
  // scripts/build-map-data.mjs from Natural Earth 1:50m, release 5.1.2).
  // Public domain; credited all the same.
  { name: 'Natural Earth', url: 'https://www.naturalearthdata.com/', holder: 'Map data made with Natural Earth', licence: 'Public domain', licenceUrl: 'https://www.naturalearthdata.com/about/terms-of-use/' },
];
// The full licence texts and the verbatim upstream copyright lines, served
// from public/ at the site root. A plain <a>, never the locale-aware Link:
// that one would turn it into /en/third-party-licenses.txt, a 404.
export const THIRD_PARTY_NOTICES_URL = '/third-party-licenses.txt';
// The app's own licence (see LICENSE and NOTICE.md in the repository).
export const APP_LICENCE_URL = 'https://www.gnu.org/licenses/agpl-3.0.html';
export const LAME_URL = 'https://lame.sourceforge.io/';
export const GPL_URL = 'https://www.gnu.org/licenses/gpl-3.0.html';
