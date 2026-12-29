// Curated external resources for the /resources page.
//
// Server-rendered as plain data (no implementation jargon in blurbs; these are
// written for listeners, not developers). Link checks (live/dead, http-only,
// embedding/scraping restrictions) were verified when this list was assembled.
//
// A few entries are intentionally http:// (the upstream site has no working
// HTTPS). Anchor links from this HTTPS page to an http:// page are fine, since
// mixed content only applies to embedded sub-resources, and we never embed these.

export const RESOURCE_SECTIONS = [
  {
    id: 'schedules',
    title: 'Broadcast schedules & frequency databases',
    intro:
      'Find out who is broadcasting where. These lists tell you which station to expect on a given frequency and time.',
    links: [
      {
        title: 'EiBi Shortwave Schedules',
        url: 'http://www.eibispace.de/',
        cost: 'free',
        blurb:
          'The fullest free shortwave broadcast schedule there is. You don’t have to download it by hand: the same station list is built into the app, in the EiBi tab.',
      },
      {
        title: 'HFCC / IBB Global Broadcast Database',
        url: 'https://new.hfcc.org/data/',
        cost: 'free',
        blurb:
          'The official coordinated international shortwave schedules, submitted by the broadcasters themselves. It is the primary source most other lists are built from.',
      },
      {
        title: 'Aoki / Nagoya DX Circle list',
        url: 'https://www1.s2.starcat.ne.jp/ndxc/',
        cost: 'free',
        blurb:
          'A broadcast-only schedule that is excellent for pinning down exactly which station is on a given frequency at a given time.',
      },
      {
        title: 'short-wave.info',
        url: 'https://www.short-wave.info/',
        cost: 'free',
        blurb:
          'A fast graphical lookup: type a frequency and instantly see what is likely on it right now, by language, broadcaster and target area.',
      },
      {
        title: 'Shortwave DB',
        url: 'https://shortwavedb.org/',
        cost: 'free',
        blurb:
          'Searches four databases (EiBi, Aoki, HFCC and ITU) at once with a forgiving plus/minus 2.5 kHz match, handy when a signal drifts off the exact channel.',
      },
      {
        title: 'MWLIST (longwave & mediumwave)',
        url: 'https://www.mwlist.org/mwlist_quick_and_easy.php',
        cost: 'freemium',
        blurb:
          'A worldwide longwave and mediumwave station database, the AM-band coverage the shortwave lists lack. Worth having for identifying nighttime MW catches.',
      },
      {
        title: 'FMLIST (FM / DAB / TV)',
        url: 'https://www.fmlist.org/',
        cost: 'freemium',
        blurb:
          'The worldwide FM, DAB and TV transmitter database. Identify an FM catch by its frequency, RDS code, power and location.',
      },
    ],
  },
  {
    id: 'utility',
    title: 'Time signals, utility, marine, aero & beacons',
    intro:
      'There is far more on the bands than broadcasters. These cover the time stations, beacons and utility signals between them.',
    links: [
      {
        title: 'NIST WWV / WWVH time stations',
        url: 'https://tf.nist.gov/stations/iform.html',
        cost: 'free',
        blurb:
          'The US standard time stations on 2.5, 5, 10, 15 and 20 MHz (WWV also 25). The easiest signals to find, and a handy reference for checking your dial and judging band conditions.',
      },
      {
        title: 'NRC CHU time station (Canada)',
        url: 'https://nrc.canada.ca/en/certifications-evaluations-standards/canadas-official-time/nrc-shortwave-station-broadcasts-chu',
        cost: 'free',
        blurb:
          'Canada’s shortwave time station on 3330, 7850 and 14670 kHz. Note: its shortwave transmitter is being shut down on 22 June 2026, so catch it while you can.',
      },
      {
        title: 'Time signal stations (Wikipedia)',
        url: 'https://en.wikipedia.org/wiki/Category:Time_signal_radio_stations',
        cost: 'free',
        blurb:
          'A directory of the world’s time and standard-frequency stations: which are reachable on your ATS Mini (RWM, BPM on HF) and which are low-frequency (DCF77, MSF, WWVB).',
      },
      {
        title: 'HF VOLMET schedule (DX Info Centre)',
        url: 'https://www.dxinfocentre.com/volmet.htm',
        cost: 'free',
        blurb:
          'Continuous automated aviation weather, in USB on fixed HF channels. It is one of the most satisfying things to catch, and the table gives the frequency and time slot for each station.',
      },
      {
        title: 'NDB beacon database (classaxe)',
        url: 'https://rxx.classaxe.com/en/rww/signals',
        cost: 'free',
        blurb:
          'Identify the slow-Morse beacons on longwave (about 190 to 530 kHz), plus NAVTEX and DGPS, cross-referenced against thousands of listeners’ logs.',
      },
      {
        title: 'NDB List community',
        url: 'https://www.ndblist.info/',
        cost: 'free',
        blurb:
          'The community and downloadable handbooks behind longwave-beacon hunting, including the monthly coordinated listening events that give you a target list.',
      },
      {
        title: 'NAVTEX stations (Wikipedia)',
        url: 'https://en.wikipedia.org/wiki/List_of_Navtex_stations',
        cost: 'free',
        blurb:
          'Which maritime-safety station transmits in your time slot on 518 kHz. It is a scheduled, decodable LF/MF data broadcast of weather and navigation warnings.',
      },
      {
        title: 'Priyom.org (numbers stations)',
        url: 'https://priyom.org/',
        cost: 'free',
        blurb:
          'The reference for numbers stations and military HF signals (including the Russian "Buzzer"), with a live UTC schedule so you can tune in at the right minute.',
      },
      {
        title: 'UDXF — Utility DXers Forum',
        url: 'https://www.udxf.nl/',
        cost: 'free',
        blurb:
          'The hub for HF utility monitoring: the maritime, aeronautical and military signals that fill the spectrum between the broadcast bands.',
      },
    ],
  },
  {
    id: 'propagation',
    title: 'Propagation & space weather',
    intro:
      'The app’s built-in Propagation panel already summarises solar conditions; these go deeper into which bands are open and why.',
    links: [
      {
        title: 'NOAA SWPC — Space Weather Enthusiasts Dashboard',
        url: 'https://www.swpc.noaa.gov/communities/space-weather-enthusiasts-dashboard',
        cost: 'free',
        blurb:
          'The authoritative space-weather hub. See at a glance whether a radio blackout or geomagnetic storm is hurting the bands before you blame the radio.',
      },
      {
        title: 'NOAA SWPC — Radio Communications (D-RAP)',
        url: 'https://www.swpc.noaa.gov/communities/radio-communications',
        cost: 'free',
        blurb:
          'An HF-focused map of where signals are being absorbed right now. It explains sudden daytime fade-outs during a solar flare.',
      },
      {
        title: 'prop.kc2g.com — real-time MUF maps',
        url: 'https://prop.kc2g.com/',
        cost: 'free',
        blurb:
          'Real-time maps of the maximum usable frequency, built from actual ionosonde measurements. It is arguably the single most useful "which band is open?" map.',
      },
      {
        title: 'VOACAP Online',
        url: 'https://www.voacap.com/',
        cost: 'free',
        blurb:
          'Predict, for a specific broadcaster and your own location, which hours and bands give the best chance of reception. The SWL edition is made for listeners.',
      },
      {
        title: 'DXMAPS',
        url: 'https://www.dxmaps.com/',
        cost: 'free',
        blurb:
          'Live maps of what is actually being heard right now, including Sporadic-E and greyline openings worth chasing.',
      },
      {
        title: 'NOAA WWV text bulletin',
        url: 'https://www.swpc.noaa.gov/products/geophysical-alert-wwv-text',
        cost: 'free',
        blurb:
          'The compact solar-flux and A/K-index numbers, updated every three hours. It is a five-second sanity check on band expectations: high flux plus low K means good shortwave.',
      },
      {
        title: 'SpaceWeatherLive',
        url: 'https://www.spaceweatherlive.com/',
        cost: 'freemium',
        blurb:
          'Advanced: a polished real-time dashboard with flare and storm push-alerts, so you are warned the moment HF conditions are threatened.',
      },
      {
        title: 'SWS / BOM Australia — ionospheric map',
        url: 'https://www.sws.bom.gov.au/HF_Systems/6/5',
        cost: 'free',
        blurb:
          'Advanced: an independent, government-grade ionospheric map with strong southern-hemisphere and Pacific coverage the US and European tools cover less well.',
      },
      {
        title: 'HamDXMap (F5UII)',
        url: 'https://dxmap.f5uii.net/',
        cost: 'free',
        blurb:
          'Advanced: one screen combining MUF, greyline, aurora, solar indices and live spots, with links straight to online receivers.',
      },
      {
        title: 'DR2W — HF coverage maps',
        url: 'https://dr2w.de/',
        cost: 'free',
        blurb:
          'Advanced: high-resolution maps of expected signal quality by band and hour, going beyond a simple open-or-closed reading.',
      },
    ],
  },
  {
    id: 'sdr',
    title: 'Online SDRs & DX communities',
    intro:
      'Compare your ATS Mini against remote receivers, identify mystery signals, and find your way into the hobby’s communities.',
    links: [
      {
        title: 'WebSDR.org',
        url: 'http://websdr.org/',
        cost: 'free',
        blurb:
          'The directory of public, browser-tunable receivers worldwide. Compare your ATS Mini against a high-end remote antenna, or reach bands and regions your location cannot.',
      },
      {
        title: 'KiwiSDR public receiver list',
        url: 'http://kiwisdr.com/public/',
        cost: 'free',
        blurb:
          'A large global network of wideband HF receivers you can tune in your browser. Great for scouting conditions before tuning, or confirming a faint signal.',
      },
      {
        title: 'SDR receiver map (linkfanel)',
        url: 'http://rx.linkfanel.net/',
        cost: 'free',
        blurb:
          'An interactive map of KiwiSDR receivers, with a signal-to-noise ranking so you can pick the best-performing site near a target broadcaster.',
      },
      {
        title: 'Map of SDR receivers (rx-tx.info)',
        url: 'https://rx-tx.info/map-sdr-points',
        cost: 'free',
        blurb:
          'A combined map of WebSDR, KiwiSDR and OpenWebRX receivers in one place, useful for finding one covering a specific niche band.',
      },
      {
        title: 'Signal Identification Wiki (SigID)',
        url: 'https://www.sigidwiki.com/wiki/Signal_Identification_Guide',
        cost: 'free',
        blurb:
          'The "what is that signal?" reference. Match an odd buzz, warble or data burst by its sound and waterfall to find out exactly what it is.',
      },
      {
        title: 'DXHeat DX cluster',
        url: 'https://dxheat.com/dxc/',
        cost: 'free',
        blurb:
          'A live DX cluster showing which stations are on the air and where, with band filters and an activity heatmap. Tune straight to active SSB/CW signals.',
      },
      {
        title: 'DX Summit',
        url: 'http://www.dxsummit.fi/',
        cost: 'free',
        blurb:
          'One of the longest-running web DX clusters, a reliable cross-check for real-time band openings.',
      },
      {
        title: 'The SWLing Post',
        url: 'https://swling.com/blog/',
        cost: 'free',
        blurb:
          'A leading shortwave-listening blog: receiver reviews, antenna tips, DX news and "what to listen to" guides for the exact audience that buys an ATS Mini.',
      },
      {
        title: 'RTL-SDR Blog',
        url: 'https://www.rtl-sdr.com/',
        cost: 'free',
        blurb:
          'SDR news and decoding tutorials, a good way to learn to identify and decode the digital and utility signals you find on the bands.',
      },
      {
        title: 'ATS Mini firmware — Discussions',
        url: 'https://github.com/esp32-si4732/ats-mini/discussions',
        cost: 'free',
        blurb:
          'The most directly relevant community: firmware updates, hardware mods and troubleshooting, straight from the people who write the firmware your radio runs.',
      },
      {
        title: 'Awesome ATS Mini (project list)',
        url: 'https://github.com/esp32-si4732/awesome-ats-mini',
        cost: 'free',
        blurb:
          'The firmware project’s own list of forks and other ATS Mini projects, with a short note on what each one adds and which hardware it needs. A good place to start if you are thinking about a different firmware.',
      },
      {
        title: 'r/ATSminiRadio (Reddit)',
        url: 'https://www.reddit.com/r/ATSminiRadio/',
        cost: 'free',
        blurb:
          'The ATS Mini owners’ subreddit: questions, builds, firmware news and what people hear on the radio you own.',
      },
      {
        title: 'r/shortwave (Reddit)',
        url: 'https://www.reddit.com/r/shortwave/',
        cost: 'free',
        blurb:
          'A large, beginner-friendly community for reception reports, "help me ID this" threads, and antenna and listening tips.',
      },
    ],
  },
  {
    id: 'rtl-sdr',
    title: 'RTL-SDR: setup, user guides and file formats',
    intro:
      'For the RTL-SDR mode: the maker’s own guides to the sticks, the Windows driver tool, and the format the app records IQ in.',
    links: [
      {
        title: 'RTL-SDR Blog quick start guide',
        url: 'https://www.rtl-sdr.com/rtl-sdr-quick-start-guide/',
        cost: 'free',
        blurb:
          'The maker’s step-by-step start with an RTL-SDR stick: antennas to try, the first signal and setting the gain. Its software steps are for desktop programs such as SDR#; in this app the stick works in the browser instead.',
      },
      {
        title: 'RTL-SDR Blog V4 user guide',
        url: 'https://www.rtl-sdr.com/V4/',
        cost: 'free',
        blurb:
          'How the V4 receives shortwave without direct sampling, what its bias-T can power, and the drivers it needs in other programs. The V4 is no longer made, but plenty are in use.',
      },
      {
        title: 'RTL-SDR Blog V4L (Lite) user guide',
        url: 'https://www.rtl-sdr.com/v4l/',
        cost: 'free',
        blurb:
          'The maker’s guide to the V4L with its R828S tuner, including the updated drivers other programs need. In this app the V4L has basic support for now.',
      },
      {
        title: 'Zadig (Windows USB driver tool)',
        url: 'https://zadig.akeo.ie/',
        cost: 'free',
        blurb:
          'The tool that swaps the stick’s TV-tuner driver for WinUSB on Windows, the one step the browser needs before it can open the stick.',
      },
      {
        title: 'SigMF specification',
        url: 'https://sigmf.org/',
        cost: 'free',
        blurb:
          'The open format for recorded radio signals: the IQ samples plus a small file that says how they were captured. The app can record IQ as SigMF and open SigMF files from other programs.',
      },
    ],
  },
  {
    id: 'learning',
    title: 'Band plans, modes & learning',
    intro:
      'Know which mode to expect where, decode what you hear, and go deeper into the theory.',
    links: [
      {
        title: 'IARU Region 1 band plans',
        url: 'https://www.iaru-r1.org/on-the-air/band-plans/',
        cost: 'free',
        blurb:
          'Which mode to expect at any frequency across HF and VHF. It is the right reference for Europe, Africa and the Middle East.',
      },
      {
        title: 'ARRL band plan & charts (US)',
        url: 'https://www.arrl.org/graphical-frequency-allocations',
        cost: 'free',
        blurb:
          'The US and Region 2 equivalent: clean, printable charts of band allocations and sub-bands.',
      },
      {
        title: 'Getting started in shortwave listening',
        url: 'https://swling.com/FindingStations.htm',
        cost: 'free',
        blurb:
          'A clear beginner’s guide: kHz versus MHz, UTC time, and how to find stations and schedules. Good to read before the technical references.',
      },
      {
        title: 'fldigi (W1HKJ)',
        url: 'https://www.w1hkj.org/',
        cost: 'free',
        blurb:
          'Free software that turns the radio’s audio into decoded text (RTTY, PSK, CW and more), with a reference of what each digital mode looks and sounds like.',
      },
      {
        title: 'WSJT-X (FT8, WSPR)',
        url: 'https://wsjt.sourceforge.io/wsjtx.html',
        cost: 'free',
        blurb:
          'Decode weak-signal modes like FT8 and WSPR. WSPR in particular is an excellent objective way to see which bands are open from a small receiver.',
      },
      {
        title: 'multimon-ng',
        url: 'https://github.com/EliasOenal/multimon-ng',
        cost: 'free',
        blurb:
          'A lightweight command-line decoder for pager (POCSAG/FLEX), AFSK and Morse signals taken from the radio’s audio output.',
      },
      {
        title: 'Digital Radio Mondiale (DRM)',
        url: 'https://www.drm.org/',
        cost: 'free',
        blurb:
          'Explains the digital shortwave broadcasts you will hear as a characteristic "hiss". The stock ATS Mini cannot decode DRM, but knowing the signal helps you identify it.',
      },
      {
        title: 'Ham Radio School',
        url: 'https://www.hamradioschool.com/',
        cost: 'freemium',
        blurb:
          'Structured theory on modes, propagation and antennas, with free quizzes, for when you want to go deeper or eventually get licensed to transmit.',
      },
    ],
  },
];
