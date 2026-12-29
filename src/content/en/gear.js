// Hand-curated gear catalogue for the /gear pages.
//
// IMPORTANT: products are ALWAYS chosen by hand, by exact AliExpress
// `productId` (the number in an item URL: aliexpress.com/item/<productId>.html).
// Never populate this from keyword search: its relevance for niche terms is poor.
// The cron sync (src/functions/aliexpressSync.js) reads this list, fetches live
// price/image/affiliate-link per productId, and writes a snapshot to KV that the
// /gear pages read; the editorial `label`/`description`/`note` below stay static.
//
// Item (page) shape:
//   { slug, title, description, category, note?, products: [...] }
// Product shape:
//   { productId, sourceUrl, label, description }
// `sourceUrl` is the canonical item URL passed to link.generate.

import { isValidDeviceList } from '../devices.js';

export const GEAR_CATEGORIES = {
  radio: 'Receiver',
  antenna: 'Antenna',
  adapter: 'Adapter / connector',
  accessory: 'Accessory',
};

const item = (id) => `https://www.aliexpress.com/item/${id}.html`;

/** @type {Array<{slug:string,title:string,description:string,category:keyof typeof GEAR_CATEGORIES,note?:string,body:Array<object>,products:Array<{productId:string,sourceUrl:string,label:string,description:string}>}>} */
// Each entry also carries an editorial `body: [...]` (guide-style blocks; see
// src/content/guide.js for block types) rendered by GearBody on /gear/<slug>.
// A `{ type:'products', ids:[productId,...] }` block places ProductCards; the ids
// must exist in that entry's `products` array. Prices/images/links come from the
// KV snapshot at render time — the body text stays static.
export const GEAR_ITEMS = [
  {
    slug: 'ats-mini-radio',
    title: 'ATS Mini V4, V4b or V3S: which one to buy',
    description:
      'How the AMNVOLT ATS Mini hardware revisions differ (V3, V3S, V4 and V4b), which one to buy, and what to check so you get a genuine, flashable unit.',
    category: 'radio',
    body: [
      {
        type: 'p',
        text: 'The ATS Mini is barely a product. It is a firmware project, esp32-si4732/ats-mini on GitHub, that happens to ship inside a small, nicely made case sold under the AMNVOLT name. The hardware is a Silicon Labs SI4732 DSP receiver paired with an ESP32-S3, covering FM, MW, LW and shortwave plus SSB. That the firmware is open and flashable is the whole reason this site can drive the radio over USB or Bluetooth at all.',
      },
      { type: 'h2', text: 'The version history, minus the marketing' },
      {
        type: 'p',
        text: 'The line runs V1, V2, V3, V3S, then V4 (with internal V4a and V4b boards). V1 is discontinued; what sells now is the V4 and the older V3S. Each step changed something real: V3 added a high-impedance JFET input stage, V3S fixed a battery bug in it, and V4 brought a sturdier case plus a small wiring change that lets the radio decode CW and RTTY on its own. For the differences at a glance, see the [version comparison table](/guides/ats-mini-versions-compared).',
      },
      {
        type: 'p',
        text: 'What did not change is worth knowing too. The 1.9-inch colour screen is identical on every revision, and so is the core SI4732 reception. Most of the version numbers are about the headphone amp, the case and decoding, not about hearing more stations. If a listing sells a newer board on its "better display," that is marketing; the panel is the same one.',
      },
      {
        type: 'note',
        text: 'If you buy a "v3," get a V3S specifically. Early plain V3 boards wired the JFET input stage to the unregulated battery, so it drew a few milliamps even with the radio switched off. V3S moved it to the regulated rail and stopped the drain.',
      },
      { type: 'h2', text: 'What V4 and "V4b" actually add' },
      {
        type: 'p',
        text: 'V4 is the current top revision and the sensible choice when you are starting fresh. Its gains over a V3S are mechanical and audio: a tougher case and the headphone amplifier. The V4a and V4b boards add one more thing. The SI4732 audio output is wired to the ESP32 at the factory, so the radio decodes CW and RTTY without you soldering a jumper. That decoding is a firmware feature you can run on older boards too after a one-wire mod; V4b just saves you the iron. None of it changes how well the radio hears.',
      },
      { type: 'products', ids: ['1005010439215966', '1005010779433985'] },
      { type: 'h2', text: 'What to check before you buy' },
      { type: 'p', text: 'A few things matter more than the version badge:' },
      {
        type: 'ul',
        items: [
          'On the plastic units, the AMNVOLT name printed on the case is the maker’s own genuineness marker. Counterfeiters reportedly drop V1-class boards into unbranded metal cases, so do not go hunting for a "metal V4": the one official metal version ships deliberately unbranded, and an unmarked metal shell is a flag to check rather than a feature to want.',
          'There is no V5. The team considers V4 finished, and any listing selling a "V5" should be treated as fake.',
          'You want a data-capable USB-C cable, not a charge-only one, and firmware you can flash to 2.34 or newer.',
          'The antenna jack is SMA female, so any antenna or adapter that screws on needs an SMA male end. Read the [adapters guide](/gear/adapters) before you buy one.',
        ],
      },
      {
        type: 'p',
        text: 'That firmware version is the concrete reason to care at purchase time. Bluetooth control, the fast direct-tune `F` command and the USB remote this site is built on all arrived in firmware 2.34, and the USB remote is off by default until you switch it on (Settings, USB Port, Ad hoc). Because the firmware is open and flashable, an older V3S is not stranded on old features; it runs the same 2.34 controls as a V4, minus hardware-only tricks like the factory decode tap. For the longer story, see [firmware versions](/guides/firmware-versions) and [connecting over USB or Bluetooth](/guides/connecting-usb-bluetooth).',
      },
    ],
    products: [
      {
        productId: '1005010439215966',
        sourceUrl: item('1005010439215966'),
        devices: ['ats-mini'],
        label: 'ATS Mini Amnvolt V4B',
        description:
          'The current ATS Mini revision and the one to buy fresh. The real gains over earlier boards are the case, the headphone amp and (on V4a/V4b) a factory audio link for on-device CW/RTTY decoding — not the display or raw reception, which are the same across versions. Confirm the listing ships a genuine AMNVOLT board.',
      },
      {
        productId: '1005010779433985',
        sourceUrl: item('1005010779433985'),
        devices: ['ats-mini'],
        label: 'ATS Mini v3',
        description:
          'An earlier revision on the same SI4732/ESP32-S3 platform, fully supported here and a cheaper option. Prefer a V3S, the corrected board — early plain V3 units drained current even when switched off.',
      },
    ],
  },
  {
    slug: 'antennas',
    title: 'Antennas',
    description:
      'Antenna upgrades over the stock whip: a longer telescopic, a counterpoise wire, compact loops, active antennas and a longwire — and which one suits your situation.',
    category: 'antenna',
    body: [
      {
        type: 'p',
        text: 'The stock whip is fine for FM and a strong local AM station. On shortwave it is fighting physics: a quarter wavelength at 6 MHz is about twelve metres, so a 60 cm whip is a tiny capacitive stub. The radio is built around exactly that. Its antenna input is deliberately high-impedance, not a 50-ohm port, and tuned for a short whip rather than a coax feed. Almost everything useful about upgrading the antenna follows from those two facts.',
      },
      {
        type: 'note',
        text: 'The cheapest shortwave upgrade costs almost nothing: a counterpoise wire. The whip borrows your hand and body as a ground reference, which is why the radio often sounds worse in a stand than held in your hand. Clip a few metres of wire to the radio’s ground and the signal and SNR on the low bands climb further than extra whip length will take them.',
      },
      { type: 'h2', text: 'Start cheap: a longer whip and a ground wire' },
      {
        type: 'p',
        text: 'A longer telescopic whip is a real win for FM and strong MW, where it can approach a resonant quarter-wave near 100 MHz. On shortwave the counterpoise does more than the extra length, and the clip-on ground lead below is the highest-value upgrade on this whole page. For a quick boost in the field you can also clip a reel extender onto the whip — use its alligator clip, not the 3.5 mm plug, because that jack on the ATS Mini is audio out, not an antenna input. Get a whip with an SMA male base so it screws straight in.',
      },
      {
        type: 'p',
        text: 'Where to clip the ground wire: the radio’s ground is the outer metal of the SMA socket the whip screws into, and the knurled nut at the base of the whip that screws onto it. Clip there, not onto the whip’s rod or its hinge — wire on the rod only makes the antenna longer, which is the reel-antenna trick, not a counterpoise. Any insulated wire works, 2 to 5 metres of it: a double-ended crocodile lead on the radio end, the rest trailing loose on the floor away from chargers and power supplies. Connect the far end to nothing, least of all a mains earth, which usually brings more noise than it removes. Then compare SNR on a weak station with and without the wire, and try a different length or direction; it costs nothing.',
      },
      { type: 'products', ids: ['1005012017197051', '1005012053026120', '32808085878'] },
      { type: 'h2', text: 'Compact loops' },
      {
        type: 'p',
        text: 'A small loop is quiet and directional, which helps indoors: rotate it to null out local noise. The cheap printed-circuit "donut" is pocketable but inconsistent, and some have a measured coil flaw that leaves them working at only a handful of sharp frequencies. The passive YouLoop is the one to trust: balun-coupled, no power, and it cannot overload the radio. Its output is low, so it rewards a quiet location more than a crowded daytime band.',
      },
      { type: 'products', ids: ['1005008507275141', '1005007841833372'] },
      { type: 'h2', text: 'Active antennas: more signal, more noise' },
      {
        type: 'p',
        text: 'An active antenna puts an amplifier right behind a small probe, so it can lift weak shortwave out of a tight space. The Mini Whip is the classic E-field plate; a broadband active whip covers the whole HF range; the MLA-30+ is an active loop that trades a whip’s noise pickup for a loop’s quieter, directional reception on a balcony. All three need DC power fed up the coax, usually a bias-tee, often over USB. All three can overload the SI4732’s modest front end and throw ghost signals across the bands, and all feed 50-ohm coax into the radio’s high-impedance jack, so a small inline attenuator or a matching transformer can tidy things up. When strong signals start swamping everything, the radio’s own [attenuator and AGC](/guides/gain-agc-attenuator) are the first thing to reach for.',
      },
      { type: 'products', ids: ['1005008634150165', '1005009820373409', '1005002061156302'] },
      {
        type: 'p',
        text: 'Powering one is where the cheap traps are. The DC has to travel up the same coax that carries the signal, which is what a bias-tee does: the MLA-30+ ships with one, a bare Mini Whip does not. Read the frequency span rather than the price. The common ten-dollar modules start at 10 MHz, so they quietly delete longwave, mediumwave and everything below the 31 metre band — exactly the range you bought an active antenna for. A unit that starts in the kilohertz costs more and is the one that matches this radio.',
      },
      { type: 'products', ids: ['1005006254531161'] },
      { type: 'h2', text: 'Going bigger: a longwire' },
      {
        type: 'p',
        text: 'When you can string out a few metres of wire outdoors, an end-fed random wire through a 9:1 matching transformer is the cheap classic, quieter and stronger than any whip. One caution is specific to this radio: it overloads easily on long wires, so keep the wire modest, add a counterpoise, and lean on the attenuator if images start to appear.',
      },
      {
        type: 'p',
        text: 'Two cheap parts make the experiment painless. A pigtail with an SMA plug on one end and crocodile clips on the other gets bare wire onto the radio without soldering a connector first, and a 1:1 balun at the feedpoint stops the outside of the coax braid picking up the flat’s electrical noise and delivering it straight to the receiver.',
      },
      { type: 'products', ids: ['1005006546131583', '1005003328151003', '1005010190654657'] },
      { type: 'h2', text: 'The 27 MHz CB antenna' },
      {
        type: 'p',
        text: 'This one is sold for citizens band, and it is a resonant 27 MHz element, not a broadband shortwave antenna. On receive the radio is forgiving of mismatch, so it works as a longer outdoor element that hears other shortwave bands better than the stock whip. Think of it as a bigger whip that happens to be tuned for 11 metres, not a catch-all.',
      },
      { type: 'products', ids: ['1005007392717883'] },
      { type: 'h2', text: 'Which one for your situation' },
      {
        type: 'p',
        text: 'A rough guide. If you only want better FM, a longer whip is enough. If you listen indoors in a noisy flat, the YouLoop and a ground wire beat anything amplified. If you have a balcony or a garden and want maximum shortwave, the MLA-30+ or a longwire with the 9:1 transformer is the way up. Whatever you hang on it, the jack is SMA female, so the antenna end has to be SMA male. For a fuller situation-by-situation matrix, see [best antenna for the ATS Mini](/guides/best-antenna-for-ats-mini).',
      },
      { type: 'h2', text: 'On an RTL-SDR stick' },
      {
        type: 'p',
        text: 'Products tagged RTL-SDR on this page also suit a stick, mostly for shortwave on a Blog V4 or by direct sampling (see [HF on an RTL-SDR](/guides/rtl-sdr-hf-reception)). A stick’s SMA input is 50 ohms, so the coax-fed antennas here (the loops, the active antennas, the longwire through its 9:1 unun) match it better than they match the ATS Mini. The stick’s own bias-T supplies 4.5 V: check that an active antenna runs on that before you rely on it, and never switch it on with a passive loop. For VHF and UHF, see [RTL-SDR antennas and filters](/gear/rtl-sdr-antennas).',
      },
      {
        type: 'note',
        text: 'Unplug an external antenna in a storm and when you are not listening. A static discharge through the jack can quietly deafen a portable’s front end, and clipping a lead straight onto an active antenna’s amplifier can kill it.',
      },
    ],
    products: [
      {
        productId: '1005012017197051',
        sourceUrl: item('1005012017197051'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Telescopic whip antenna',
        description:
          'A longer telescopic whip — a cheap upgrade for FM and strong MW. On shortwave a counterpoise wire helps more than length. Pick one with an SMA male base so it screws straight in.',
      },
      {
        productId: '1005012053026120',
        sourceUrl: item('1005012053026120'),
        devices: ['ats-mini'],
        label: 'Crocodile-clip leads for a counterpoise',
        description:
          'Double-ended crocodile leads, the parts for the cheapest upgrade on this page. Clip one to the outer metal of the antenna socket and chain a few, or clip on any length of wire, for a few metres of counterpoise. Shortwave signal and SNR climb noticeably, most of all on a stand, where the whip has no body to lean on.',
      },
      {
        productId: '32808085878',
        sourceUrl: item('32808085878'),
        devices: ['ats-mini'],
        label: 'XHDATA AN-80 reel antenna',
        description:
          'A retractable wire that clips onto the extended whip for a quick field boost. Use the alligator clip, not the 3.5 mm plug — that jack on the ATS Mini is audio out, not an antenna input. Gains are modest and depend on location, and the thin wire needs care.',
      },
      {
        productId: '1005008507275141',
        sourceUrl: item('1005008507275141'),
        devices: ['ats-mini'],
        label: 'Mini loop ("donut") antenna',
        description:
          'A compact passive loop for portable listening where a long wire is impractical. Cheap printed-circuit loops vary a lot in quality, so read the guide before relying on one — the YouLoop is the safer compact loop.',
      },
      {
        productId: '1005007841833372',
        sourceUrl: item('1005007841833372'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'YouLoop passive magnetic loop',
        description:
          'A passive magnetic loop (the YouLoop design). No power, very low noise, and it cannot overload the radio — a far more trustworthy compact loop than a cheap donut. Best indoors on the low bands; its output is low, so it rewards a quiet spot. Get the SMA version to mate with an SMA male end.',
      },
      {
        productId: '1005008634150165',
        sourceUrl: item('1005008634150165'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Mini Whip active antenna',
        description:
          'A small active (powered) E-field antenna that punches above its size on LW/MW/SW in tight spaces. It needs DC power up the coax (a bias-tee) and is happiest away from household electrical noise.',
      },
      {
        productId: '1005009820373409',
        sourceUrl: item('1005009820373409'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Active whip antenna 100 kHz – 30 MHz',
        description:
          'A broadband active whip: a short telescopic element on an amplifier module covering 100 kHz–30 MHz. Strong for its size, with the usual caveats — it wants 9–15 V of its own and can overload near strong signals.',
      },
      {
        productId: '1005002061156302',
        sourceUrl: item('1005002061156302'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'MLA-30+ active loop antenna',
        description:
          'An affordable active receive loop for a balcony or rooftop, powered over USB through its bias-tee. It cuts urban electrical noise the way loops do, but it is receive-only, can overload near strong transmitters, and really wants outdoor mounting to shine.',
      },
      {
        productId: '1005006546131583',
        sourceUrl: item('1005006546131583'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: '9:1 unun + longwire kit',
        description:
          'A 9:1 matching transformer for an end-fed random wire — the classic cheap outdoor HF upgrade, quieter and stronger than the stock whip. Keep the wire modest and use the radio’s attenuator, since long wires overload the front end.',
      },
      {
        productId: '1005007392717883',
        sourceUrl: item('1005007392717883'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: '27 MHz CB antenna',
        description:
          'A resonant 27 MHz (11 m) antenna. It is not broadband, but as a longer outdoor element it hears other shortwave bands better than the stock whip.',
      },
      {
        productId: '1005006254531161',
        sourceUrl: item('1005006254531161'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Bias-tee, 50 kHz – 500 MHz',
        description:
          'Feeds DC up the coax to power a Mini Whip or an active whip while a blocking capacitor keeps that voltage out of the radio. The span is the whole point of this one: most cheap bias-tees start at 10 MHz and silently cut off longwave, mediumwave and the lower shortwave bands.',
      },
      {
        productId: '1005003328151003',
        sourceUrl: item('1005003328151003'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'SMA-to-crocodile-clip lead',
        description:
          'A short RG316 pigtail, SMA male at one end and two crocodile clips at the other. It puts a random wire and a counterpoise on the radio’s jack with no soldering and no stack of adapters — the quickest way to try a longwire before you commit to connectors.',
      },
      {
        productId: '1005010190654657',
        sourceUrl: item('1005010190654657'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: '1:1 balun / common-mode choke',
        description:
          'A 1:1 transformer that stops the outside of the coax braid working as an antenna of its own. That braid pickup is usually why an outdoor antenna sounds noisier indoors than it should. You are receiving only, so ignore the power ratings in the listing.',
      },
    ],
  },
  {
    slug: 'adapters',
    title: 'Antenna adapters & connectors',
    description:
      'How to fit a bigger or different antenna to the ATS Mini without buying the wrong connector — the SMA-male rule, the RP-SMA trap, and which adapter does what.',
    category: 'adapter',
    // Surfaced prominently on the page — the single most common buying mistake.
    note:
      'For every adapter here, the end that screws into the ATS Mini must be SMA male — the one with the small centre pin (the radio’s jack is SMA female). Watch out for RP-SMA, which looks identical but has the pin and socket reversed and will not mate.',
    body: [
      {
        type: 'p',
        text: 'One rule saves most of the money and frustration here. The ATS Mini’s jack is SMA female, so anything you screw onto it has to end in an SMA male: the connector with the small gold pin in the centre and a knurled nut that turns. Forget the threads. The radio’s own jack is the part with the visible outer threads, so look at the centre contact instead. A pin means male, which is what you want.',
      },
      {
        type: 'note',
        text: 'Watch for RP-SMA. It looks identical to ordinary SMA, but the pin and socket are swapped, so it will not mate, and cheap marketplace listings sometimes ship it when you asked for "SMA." The tell is the centre contact: a standard SMA male has a pin; an RP-SMA male has a hole. Check the photo before you buy.',
      },
      { type: 'h2', text: 'Which adapter for what' },
      {
        type: 'p',
        text: 'Pick the adapter by what is on the other end, your antenna’s connector. A coaxial-fed outdoor antenna wants an SMA-male-to-coax adapter (check which coax connector your feedline actually uses). An old TV or FM aerial with a Belling-Lee or PAL plug needs the SMA-male-to-TV adapter. A ham or CB antenna almost always ends in a PL-259 plug, so the SMA-male-to-SO-239 adapter is your bridge to a real outdoor HF wire. For BNC gear, such as scanners and test leads, a single SMA-male-to-BNC-female piece is cleaner than guessing a gender from a grab-bag.',
      },
      { type: 'products', ids: ['1005005250962100', '33024824163', '1005007489549903', '1005012211442602'] },
      { type: 'h2', text: 'Strain relief and a rescue part' },
      {
        type: 'p',
        text: 'A right-angle adapter lets the feedline exit sideways instead of straight up, taking strain off the radio’s jack when it is handheld or sitting in a stand. It adds one more joint, so a sliver of signal, but it protects the connector. And if you have already received an RP-SMA antenna or pigtail — common with parts derived from Wi-Fi gear — and it will not screw on, an RP-SMA-to-SMA adapter rescues it. Check the centre contacts in the listing photo, because RP-SMA gender is back to front.',
      },
      { type: 'products', ids: ['1005008505883427', '1005011550954308'] },
      { type: 'h2', text: 'Mixed adapter kits' },
      {
        type: 'p',
        text: 'The grab-bag kits are handy when you are not sure which combination you need, but a kit is also where the gender mistake creeps back in, so find the one piece you actually want, confirm the centre pin, and ignore the rest. One kit is plenty; you do not need three. If you have started making up your own leads, a bag of RG316 pigtails and crimp connectors is the version of that for cable rather than adapters.',
      },
      { type: 'products', ids: ['1005005548457079', '1005004025178430', '1005006123157228', '1005008594146017', '1005004025232679'] },
      { type: 'h2', text: 'Taming a 50-ohm feed' },
      {
        type: 'p',
        text: 'The radio’s input is high-impedance and coax antennas are 50 ohms, so the two never quite agree, and the mismatch shows up as signals appearing where they should not. A 50-ohm load is the cheapest thing you can throw at that: hang one off a T-piece to present a sane impedance to the feedline, or screw it straight onto the radio to hear what its own noise floor sounds like with no antenna attached. That second trick answers the question people spend weeks on — whether the hash is arriving down the coax or being made inside the radio.',
      },
      { type: 'products', ids: ['1005009195250750'] },
      {
        type: 'note',
        text: 'Every adapter in the chain costs a little signal and adds a joint that can work loose, so buy an antenna with a native SMA-male plug when you can and reach for adapters only to bridge gear you already own. One more wrinkle: because the radio’s input is high-impedance rather than 50 ohms, feeding it a real 50-ohm coax antenna can add mismatch and interference. A 50-ohm terminator or a small (around 3 dB) attenuator inline often helps more than it costs.',
      },
      {
        type: 'p',
        text: 'The same rule holds for an RTL-SDR stick: the RTL-SDR Blog V3 and V4 have an SMA female socket too, so everything here that ends in SMA male fits them. On a stick the input is a normal 50-ohm port, so coax antennas match it without the terminator trick. Cheap unbranded sticks often use a small MCX socket instead and need an MCX-to-SMA pigtail.',
      },
      {
        type: 'p',
        text: 'If you have not chosen an antenna yet, start with the [antenna guide](/gear/antennas).',
      },
    ],
    products: [
      {
        productId: '1005005250962100',
        sourceUrl: item('1005005250962100'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'SMA-M to coaxial adapter',
        description:
          'Connects a coaxial-fed (outdoor or larger) antenna to the radio. Choose the SMA male variant — the end with the centre pin — to fit the jack.',
      },
      {
        productId: '33024824163',
        sourceUrl: item('33024824163'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'SMA-M to TV-antenna adapter',
        description:
          'Feeds a TV or FM aerial (Belling-Lee/IEC) into the ATS Mini. SMA male, with the centre pin, toward the radio.',
      },
      {
        productId: '1005007489549903',
        sourceUrl: item('1005007489549903'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'SMA-M to SO-239 (UHF) adapter',
        description:
          'SMA male to SO-239 (UHF female) — the bridge to ham and CB antennas, which almost always end in a PL-259 plug. Screws onto the radio and takes a PL-259 feedline; the standard step up to a real outdoor HF wire. The listing sells several combinations, so pick the SMA-male-to-SO-239-female piece.',
      },
      {
        productId: '1005012211442602',
        sourceUrl: item('1005012211442602'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'SMA-M to BNC-female adapter',
        description:
          'SMA male to BNC female — a single, unambiguous piece for BNC-terminated antennas and cables (scanners, test leads). 50-ohm, centre pin toward the radio. Cleaner than guessing a gender from a grab-bag.',
      },
      {
        productId: '1005008505883427',
        sourceUrl: item('1005008505883427'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Right-angle SMA adapter',
        description:
          'A right-angle SMA male-to-female adapter. Lets the feedline exit sideways instead of straight up, taking strain off the radio’s jack. It adds one joint, so a little loss, but it protects the connector.',
      },
      {
        productId: '1005011550954308',
        sourceUrl: item('1005011550954308'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'RP-SMA to SMA adapter',
        description:
          'For rescuing a wrong-polarity antenna you already own — RP-SMA is common on Wi-Fi-derived parts and will not mate with the radio. Check the photo’s centre contacts, since RP-SMA gender is reversed. Buying the right antenna is cleaner, but this saves a mismatched one.',
      },
      {
        productId: '1005005548457079',
        sourceUrl: item('1005005548457079'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Assorted BNC adapters',
        description:
          'For BNC-terminated antennas and cables. Pick the piece with an SMA male end (centre pin) toward the radio — the single SMA-male-to-BNC-female piece above is usually the cleaner choice.',
      },
      {
        productId: '1005004025178430',
        sourceUrl: item('1005004025178430'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Assorted SMA adapters (set 1)',
        description:
          'A mixed SMA adapter kit. Use the piece whose radio end is SMA male (centre pin); one kit is usually enough.',
      },
      {
        productId: '1005006123157228',
        sourceUrl: item('1005006123157228'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Assorted SMA adapters (set 2)',
        description:
          'Another mixed SMA adapter listing. Same rule: SMA male, with the centre pin, toward the radio.',
      },
      {
        productId: '1005008594146017',
        sourceUrl: item('1005008594146017'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Assorted SMA adapters (set 3)',
        description:
          'A third SMA adapter option. Choose the variant that presents an SMA male end to the radio.',
      },
      {
        productId: '1005004025232679',
        sourceUrl: item('1005004025232679'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'RG316 pigtail & connector kit',
        description:
          'RG316 pigtails and SMA/RP-SMA crimp connectors for making up your own short leads. Worth it once you are building antennas rather than plugging in finished ones — and the RP-SMA warning above applies to every piece in the bag.',
      },
      {
        productId: '1005009195250750',
        sourceUrl: item('1005009195250750'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: '50-ohm terminator (2 pcs)',
        description:
          'A pair of SMA male 50-ohm dummy loads. Use one on a T-piece to give a coax feedline something sane to see, or screw it onto the radio to listen to its own noise floor with no antenna — the quickest way to tell whether the hash is coming down the coax or out of the radio. On an RTL-SDR it stands in for the antenna when you measure the tuner filter (bias-T off).',
      },
    ],
  },
  {
    slug: 'accessories',
    title: 'Accessories & tools',
    description:
      'The extras that make the ATS Mini and an RTL-SDR stick nicer to live with — a stand, an antenna mount, the right cables, good earphones, a coax lead and a DC block for the stick, and an antenna-tuning tool.',
    category: 'accessory',
    body: [
      {
        type: 'p',
        text: 'Out of the box the ATS Mini is good. A handful of cheap additions make it genuinely nicer to carry and listen with, and one of the most useful is not a gadget at all. It is the right cable. Assembling everything from scratch? The [starter kit checklist](/guides/ats-mini-starter-kit) lists the whole kit in one place. An RTL-SDR stick needs a few cables of its own, further down the page.',
      },
      { type: 'h2', text: 'A stand and a mount' },
      {
        type: 'p',
        text: 'A 3D-printed stand props the radio at a readable angle on a desk. Printed parts vary between sellers, and the V3 and V4 cases differ slightly in size, so check the listing is cut for your revision. A small magnetic base lets you stick a whip to a steel rail, a radiator or a car roof and aim it. It is a mechanical mount, though. On shortwave the whip is a capacitive probe, not a tuned monopole, so do not expect the metal to act as a proper ground plane. Where there is no steel to stick to, a spring clamp with a ball head does the same job on a balcony rail, a curtain pole or a branch, and it is the usual way people hang a Mini Whip or a loop outdoors.',
      },
      { type: 'products', ids: ['1005009996057718', '1005006202979809', '1005006389520462'] },
      { type: 'h2', text: 'The cable that is not a gadget' },
      {
        type: 'p',
        text: 'The ATS Mini charges and flashes firmware over the same USB-C port, and plenty of cheap cables only carry power. If a firmware update or this site’s USB remote will not connect, a charge-only cable is the usual culprit before the radio is. A known-good short data cable takes the guesswork out of it. See [connecting over USB or Bluetooth](/guides/connecting-usb-bluetooth).',
      },
      { type: 'products', ids: ['1005008686189196'] },
      { type: 'h2', text: 'Earphones and the headphone amp' },
      {
        type: 'p',
        text: 'The ATS Mini has a 3.5 mm jack driven by a built-in headphone amplifier, so decent earphones earn their keep. Shortwave and SSB live down in the noise, and a half-decent set lets you hear into it instead of past it. The KZ Castor is a cheap tunable dual-driver set, around sixteen dollars, with little switches that let you tame hissy shortwave; there is a pricier Pro version if you want it. If your phone has dropped its headphone jack, a USB-C DAC dongle such as the JCally JM12 lets the same earphones plug into it; the radio itself does not need one, since it has its own 3.5 mm out. The JM12 has a second use, covered in the next section: it also takes a headset microphone, which makes it a way to get the radio’s audio into a computer.',
      },
      { type: 'products', ids: ['1005006995780652', '1005008878873162'] },
      { type: 'h2', id: 'audio-capture', text: 'Getting the radio’s audio into a computer' },
      {
        type: 'p',
        text: 'To record what you hear, or to run the in-browser digital decoders, the computer needs the radio’s audio as an input. How you get there depends on the sockets you have. A desktop PC with a separate microphone jack (usually pink) is easy: run a 3.5 mm cable from the radio’s headphone out straight into it, and it shows up as an input you can pick. It is a microphone input, though, so keep the radio’s volume low or the level overloads and distorts.',
      },
      {
        type: 'p',
        text: 'A laptop or a Mac is the awkward case. Modern machines have one 3.5 mm combo jack, and the moment you plug a cable in it switches to output — so the radio never appears as an input at all. The honest fix is a USB audio adapter that gives the browser its own selectable input device. A little USB sound card with a 3.5 mm mic input does the job for a couple of dollars; that input is mic-level, so keep the radio quiet and the level behaves. If you care about recording or decoding, look instead for an adapter with a real line input — it takes the radio’s output at its own level with no fiddling.',
      },
      { type: 'products', ids: ['1005006519284690'] },
      {
        type: 'p',
        text: 'The JCally JM12 from the earphones section does the same job, because it also takes a headset microphone on a 4-pole (TRRS) plug. Plug a TRS-to-TRRS microphone adapter into the dongle and run an ordinary 3.5 mm male-to-male cable from the radio’s headphone out into the adapter’s socket. The computer then sees the JM12 as a USB input you can pick in the browser. This is the chain radio sharing on this site was tested with, at the volume sharing locks the radio to (47 of 63), and it did not distort. The signal is mono and mic-level, which is enough for listening and for sharing the radio. Get the direction right: the adapter needs a 3-pole socket on one end and a 4-pole plug on the other. The reverse kind, a 3-pole plug to a 4-pole socket, is for plugging a headset into an old jack and will not work here.',
      },
      { type: 'products', ids: ['1005006815821304', '32775787805'] },
      {
        type: 'p',
        text: 'One symptom is worth naming, because it looks like a broken adapter and is not. If the recording carries a steady mains hum, or the noise floor rises the moment the laptop goes on charge, that is a ground loop: the radio and the computer are tied together through both the audio cable and the mains, and current flows in the shield. A USB isolator between the computer and the audio adapter breaks that path. Buy it for that symptom, not as a default.',
      },
      { type: 'products', ids: ['1005007724533703'] },
      {
        type: 'note',
        text: 'The TRS-to-TRRS adapter is not a way around the USB dongle. Plugged straight into a MacBook’s combo jack it does not work, so a Mac still needs a USB adapter: the sound card or the JM12 above.',
      },
      { type: 'h2', id: 'rtl-sdr-usb', text: 'Cables for an RTL-SDR stick' },
      {
        type: 'p',
        text: 'A computer is a strong source of radio noise, and an RTL-SDR stick plugged straight into it hears all of it. A one or two metre USB extension lets you put the stick by a window, nearer the antenna, and stops it levering on the port. A clip-on ferrite on the USB lead, close to the stick, cuts the noise that travels along the cable; another on the coax helps too, and the same ferrites work on a USB lead to the ATS Mini. Keep the ADuM3160 isolator from the audio section out of this path: it is full-speed only and cannot carry the stick’s sample stream.',
      },
      { type: 'products', ids: ['4000693349847', '1005008285063310'] },
      {
        type: 'p',
        text: 'Chrome on Android opens the stick through a USB OTG adapter: USB-C on the phone side, a USB-A socket for the stick. If the stick keeps dropping out, the phone cannot supply enough current; put a powered USB hub between them. See [getting started with an RTL-SDR](/guides/rtl-sdr-getting-started) for the driver step on each system.',
      },
      { type: 'products', ids: ['1005007261005244'] },
      { type: 'h2', text: 'Coax and a DC block for the stick' },
      {
        type: 'p',
        text: 'Most stick antennas come with a short, thin lead. To get the antenna up and out of the room, a coax extension with an SMA plug on one end and an SMA socket on the other goes between the antenna lead and the stick. RG58 is fine on VHF; it loses noticeably more on UHF and at 1090 MHz, so keep those runs short, or put an [LNA](/gear/rtl-sdr-antennas) at the antenna end of a long one. The adapters for other connectors are on the [adapters page](/gear/adapters).',
      },
      {
        type: 'p',
        text: 'A DC block passes the signal and stops direct current. Between the stick and an antenna that shorts DC, such as a loop, a folded dipole or a grounded vertical, it means a bias-T switched on by mistake cannot push current into it. It also stops the bias-T from powering an LNA or an active antenna, so leave it out of that path.',
      },
      { type: 'products', ids: ['1005002652419828', '1005001768725445'] },
      { type: 'h2', text: 'The NanoVNA, and what it is really for' },
      {
        type: 'p',
        text: 'Here is the part most blog posts get wrong. The ATS Mini’s antenna input is high-impedance by design, not 50 ohms, so a NanoVNA, which is a 50-ohm instrument, cannot meaningfully measure the radio itself or a short whip. What it is good for is the antennas you build: tuning a loop or a dipole to resonance, and checking whether a mystery adapter or a length of coax is lossy. If you like making antennas it is a great tool. If you just want to listen, it is happily skippable.',
      },
      { type: 'products', ids: ['1005006860799924'] },
      { type: 'h2', text: 'The last few dollars' },
      {
        type: 'p',
        text: 'Two small things finish the kit. A hard case keeps the radio and a spare whip from rattling around a bag, which is mostly how whips get bent. A sheet of protector film cut down to the 1.9-inch panel costs about as much as a coffee — nobody sells one pre-trimmed for this screen, so buy a sheet and cut it. If you run an active antenna, it needs a [bias-tee](/gear/antennas) to power it, which lives with the antennas.',
      },
      { type: 'products', ids: ['1005012488537023', '1005011898326705'] },
    ],
    products: [
      {
        productId: '1005009996057718',
        sourceUrl: item('1005009996057718'),
        devices: ['ats-mini'],
        label: '3D-printed ATS Mini stand',
        description:
          '3D-printed desktop stand that props the ATS Mini at a comfortable viewing angle. Check it is cut for your case revision (V3 and V4 differ slightly).',
      },
      {
        productId: '1005006202979809',
        sourceUrl: item('1005006202979809'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Small magnetic antenna base',
        description:
          'Compact magnetic base for sticking a whip to any steel surface — a balcony rail, a car roof, a radiator. A mechanical mount to aim a whip, not an RF ground plane.',
      },
      {
        productId: '1005008686189196',
        sourceUrl: item('1005008686189196'),
        devices: ['ats-mini'],
        label: 'Short USB-C data cable',
        description:
          'A short, data-capable USB-C cable — the unglamorous fix for the most common ATS Mini snag. The radio flashes firmware and runs the USB remote over this port, and many cheap cables only carry power. Keep a known-good data one in the bag.',
      },
      {
        productId: '1005006995780652',
        sourceUrl: item('1005006995780652'),
        devices: ['ats-mini'],
        label: 'KZ Castor in-ear earphones',
        description:
          'KZ Castor IEMs — a cheap tunable dual-driver set that sounds well above its price on the radio, and doubles as wired earphones for a phone.',
      },
      {
        productId: '1005008878873162',
        sourceUrl: item('1005008878873162'),
        devices: ['ats-mini'],
        label: 'JCally JM12 USB-C DAC',
        description:
          'A USB-C DAC dongle that also takes a headset microphone on a 4-pole plug. On a phone without a headphone jack it drives your earphones; with the TRS-to-TRRS adapter it brings the radio’s audio into a computer as a USB input. Radio sharing on this site was tested with it.',
      },
      {
        productId: '1005006519284690',
        sourceUrl: item('1005006519284690'),
        devices: ['ats-mini'],
        label: 'USB sound card (mic input)',
        description:
          'A small USB audio dongle with a 3.5 mm microphone input — the fix when your computer has no line-in, or a laptop/Mac combo jack that only does output. It gives the browser a selectable USB input to capture the radio. The input is mic-level, so keep the radio’s volume low to avoid overload.',
      },
      {
        productId: '1005006815821304',
        sourceUrl: item('1005006815821304'),
        devices: ['ats-mini'],
        label: 'TRS-to-TRRS microphone adapter',
        description:
          'A short lead from a 3.5 mm 3-pole socket to a right-angle 4-pole plug. The plug goes into the JCally JM12, and a plain 3.5 mm male-to-male cable runs from the radio into the socket. Check the direction in the listing: a 3-pole plug to a 4-pole socket is the reverse and will not work. On its own, in a Mac’s combo jack, it does not work either.',
      },
      {
        productId: '32775787805',
        sourceUrl: item('32775787805'),
        devices: ['ats-mini'],
        label: 'Vention 3.5 mm audio cable',
        description:
          'A plain 3.5 mm male-to-male cable, one plug straight and one right-angle. It runs from the radio’s headphone out into the TRS-to-TRRS adapter, or straight into a desktop’s microphone jack. The listing comes in several lengths; a short one is plenty on a desk.',
      },
      {
        productId: '1005006389520462',
        sourceUrl: item('1005006389520462'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Clamp mount with ball head',
        description:
          'A spring clamp with a 360° ball head — the usual way to hang a Mini Whip, a loop or a whip off a balcony rail, a curtain pole or a branch. Purely mechanical: it aims the antenna and holds it still, and does nothing for the RF side.',
      },
      {
        productId: '1005007724533703',
        sourceUrl: item('1005007724533703'),
        devices: ['ats-mini'],
        label: 'USB audio isolator (ADUM3160)',
        description:
          'Galvanic isolation between the computer and a USB audio adapter, which kills the mains hum and charger hash a shared ground drags into a recording. Full-speed USB only (12 Mbps): fine for an audio dongle, but do not put it in the path when you flash firmware.',
      },
      {
        productId: '1005012488537023',
        sourceUrl: item('1005012488537023'),
        devices: ['ats-mini'],
        label: 'EVA hard carry case',
        description:
          'A zipped shockproof shell sized for the radio, a spare whip and a cable. Nothing clever about it; it just stops a whip snapping in a bag.',
      },
      {
        productId: '1005011898326705',
        sourceUrl: item('1005011898326705'),
        devices: ['ats-mini'],
        label: 'Universal screen protector film',
        description:
          'Cut-to-size protector film. Nothing is sold pre-trimmed for the 1.9-inch panel, so buy a sheet and cut your own: mark the display area, cut a hair inside the line, and clean the screen before it goes on.',
      },
      {
        productId: '4000693349847',
        sourceUrl: item('4000693349847'),
        devices: ['rtl-sdr'],
        label: 'UGREEN USB extension cable (A male to A female)',
        description:
          'A shielded USB-A extension in several lengths. Pick 1 to 2 m: enough to move the stick away from the computer, short enough for the high-speed USB the stream needs.',
      },
      {
        productId: '1005008285063310',
        sourceUrl: item('1005008285063310'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Clip-on ferrite cores (20 pcs, 3.5–13 mm)',
        description:
          'Snap-on ferrite cores in five sizes. Clip one on the USB lead next to the stick and one on the coax to cut noise that rides along the cables; they work the same on a USB lead to the ATS Mini.',
      },
      {
        productId: '1005007261005244',
        sourceUrl: item('1005007261005244'),
        devices: ['rtl-sdr'],
        label: 'UGREEN USB-C to USB-A OTG adapter',
        description:
          'A small USB-C plug to USB-A socket adapter for plugging an RTL-SDR stick into an Android phone or a USB-C laptop.',
      },
      {
        productId: '1005002652419828',
        sourceUrl: item('1005002652419828'),
        devices: ['rtl-sdr'],
        label: 'RG58 SMA extension cable (BEVOTOP)',
        description:
          'A 50-ohm RG58 lead from BEVOTOP’s official store, from 20 cm to 20 m. Choose the “SMA M to SMA F” variant: the listing also sells RP-SMA versions, which do not fit a stick or its antennas.',
      },
      {
        productId: '1005001768725445',
        sourceUrl: item('1005001768725445'),
        devices: ['rtl-sdr'],
        label: 'SMA DC block (BEVOTOP)',
        description:
          'An SMA plug-to-socket DC block, listed for DC to 6 GHz at 50 ohms. It keeps the bias-T’s 4.5 V off an antenna that shorts DC. The listing gives no lower frequency limit, so check it on shortwave before you leave it in the line there.',
      },
      {
        productId: '1005006860799924',
        sourceUrl: item('1005006860799924'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'NanoVNA',
        description:
          'NanoVNA vector network analyzer — for building and tuning resonant antennas (a loop, a dipole) and checking coax and adapters. A 50-ohm tool, so it cannot measure the radio’s own high-impedance input. An enthusiast tool, not a must-have.',
      },
    ],
  },
  {
    slug: 'rtl-sdr-receivers',
    title: 'RTL-SDR receiver versions',
    description:
      'Which RTL-SDR stick to buy for the browser: the RTL-SDR Blog V3 kit, the dongle alone or the USB-C V3C, the new V4L (Lite), and what happened to the V4.',
    category: 'radio',
    body: [
      {
        type: 'p',
        text: 'An RTL-SDR is a USB stick that turns a slice of the radio spectrum into samples for the computer to demodulate. In this app it runs straight in Chrome, Edge or Opera over WebUSB, with nothing to install beyond a driver step on Windows or Linux (see [getting started](/guides/rtl-sdr-getting-started)). The stick matters less than you might think. What counts for the app is the tuner chip: an R820T, R820T2 or R828D gets full support, the R828S in the new V4L basic support, older tuners only a basic mode.',
      },
      { type: 'h2', text: 'RTL-SDR Blog V3' },
      {
        type: 'p',
        text: 'The V3 is the stick to buy today. It has an R820T2 tuner the app fully supports, a TCXO so frequencies are right without calibration, a 4.5 V bias-T for an LNA or active antenna, an SMA socket and a metal case. Shortwave below 24 MHz works by direct sampling, which is usable but noisier than an upconverter. Buy the kit if you have no antenna yet: its telescopic dipole covers most of VHF and UHF. The **V3C** is the same receiver with a USB-C socket.',
      },
      { type: 'products', ids: ['32936334224', '32939551915', '1005009176860935'] },
      { type: 'h2', text: 'RTL-SDR Blog V4L (Lite)' },
      {
        type: 'p',
        text: 'The V4L is RTL-SDR Blog’s newest stick, released in 2026 after the V4 ran out. It uses the Rafael R828S tuner, a version of the V4’s R828D with one RF input fewer. The maker keeps the V4’s built-in HF upconverter, PCB layout, 1 PPM TCXO, 4.5 V bias-T with its LED and the improved power supply. The input is split two ways, HF and VHF/UHF, where the V4 split it three ways, so there is less filtering against strong signals and slightly better sensitivity. There is no notch filter. The maker calls it a limited edition: the R828S is out of production too, and its stock of chips should last about a year.',
      },
      {
        type: 'p',
        text: 'In this app the V4L works at a basic level for now. The app recognises it as **Blog V4L · R828S** and tunes it from 24 MHz up like any supported stick, but it does not switch the V4L’s upconverter yet, so shortwave below 24 MHz is not available on it. Full support waits for reports from owners. If shortwave in this app is what you are after today, the V3 by direct sampling is the stick that does it. Other SDR programs need an updated driver for the V4L; this app has its own and needs only the usual driver step.',
      },
      { type: 'products', ids: ['1005005952682051'] },
      { type: 'h2', text: 'What happened to the V4' },
      {
        type: 'p',
        text: 'RTL-SDR Blog has ended the V4. Rafael no longer makes its R828D tuner, the last stock of chips is gone, and the maker says no more V4s can be built. Some resellers may still have a few. Marketplaces are full of fake V4 listings, mostly a copied V4 case with a V3-clone board inside, so buy a "V4" today only from a seller you trust. If you already own a genuine V4, the app fully supports it and switches its upconverter for shortwave on its own.',
      },
      {
        type: 'p',
        text: 'Whichever stick you pick, it works better a metre or two away from the computer. The USB extension, the OTG adapter for a phone and the ferrites are on the [accessories page](/gear/accessories#rtl-sdr-usb), and the antennas and filters have [their own page](/gear/rtl-sdr-antennas).',
      },
    ],
    products: [
      {
        productId: '32936334224',
        sourceUrl: item('32936334224'),
        devices: ['rtl-sdr'],
        label: 'RTL-SDR Blog V3 with dipole kit',
        description:
          'The official RTL-SDR Blog V3 (R820T2 tuner, 1 ppm TCXO, SMA, bias-T) with the multipurpose dipole antenna kit. Everything you need to start on VHF and UHF in one box.',
      },
      {
        productId: '32939551915',
        sourceUrl: item('32939551915'),
        devices: ['rtl-sdr'],
        label: 'RTL-SDR Blog V3 (dongle only)',
        description:
          'The same V3 receiver without antennas, for when you already have an antenna with an SMA plug or an adapter to one.',
      },
      {
        productId: '1005009176860935',
        sourceUrl: item('1005009176860935'),
        devices: ['rtl-sdr'],
        label: 'RTL-SDR Blog V3C (USB-C, dongle only)',
        description:
          'The V3 with a USB-C socket instead of USB-A. Handy with a USB-C laptop or phone; you still need a USB-C data cable.',
      },
      {
        productId: '1005005952682051',
        sourceUrl: item('1005005952682051'),
        devices: ['rtl-sdr'],
        label: 'RTL-SDR Blog V4L (Lite, R828S, dongle only)',
        description:
          'The newest RTL-SDR Blog stick: R828S tuner, HF upconverter, 1 PPM TCXO, 4.5 V bias-T, SMA, aluminium case, no antennas. The maker links this listing from its own announcement. In this app it tunes from 24 MHz; shortwave on it is not supported yet.',
      },
    ],
  },
  {
    slug: 'rtl-sdr-antennas',
    title: 'RTL-SDR antennas and filters',
    description:
      'Antennas for an RTL-SDR stick beyond the kit dipole: the dipole set, a discone for wideband listening, a 1090 MHz antenna for aircraft, plus an FM broadcast stop filter and an LNA.',
    category: 'antenna',
    body: [
      {
        type: 'p',
        text: 'An RTL-SDR stick has a 50-ohm SMA input, unlike the ATS Mini’s high-impedance whip input, so it wants proper antennas fed with coax. One antenna cannot do everything from shortwave to 1.7 GHz well. Pick for what you want to hear, and put the antenna as high and as far from the house wiring as you can: a mediocre antenna outside beats a good one next to a monitor. For shortwave, the longwire, loops and active antennas on the [antennas page](/gear/antennas) also suit a stick (look for the RTL-SDR tag), and the [HF guide](/guides/rtl-sdr-hf-reception) explains how the stick reaches HF.',
      },
      { type: 'h2', text: 'Start with the dipole kit' },
      {
        type: 'p',
        text: 'The RTL-SDR Blog dipole kit is a set of telescopic and short elements on a small mount, with a coax lead and a suction-cup holder. Extend each arm to about a quarter wavelength (in centimetres, roughly 7100 divided by the frequency in MHz) and it covers FM broadcast, airband, ham VHF and UHF, and PMR. Opened to a V and laid flat, it is a decent antenna for weather satellites around 137 MHz. It comes with the V3 kit; buy it on its own if you got the dongle alone.',
      },
      { type: 'products', ids: ['4000312002656'] },
      { type: 'h2', text: 'A discone for everything above 25 MHz' },
      {
        type: 'p',
        text: 'A discone hears a very wide range without retuning, which is what you want for a scanner or for browsing many bands. It is not better than a dipole on any one frequency, but it is never far off. Mount it outdoors and high, and check the connector in the listing: discones usually end in an N or SO-239 socket, so you need a coax lead and an adapter to SMA male.',
      },
      { type: 'products', ids: ['1005006140614746'] },
      { type: 'h2', text: 'A 1090 MHz antenna for aircraft' },
      {
        type: 'p',
        text: 'ADS-B replies from aircraft sit on 1090 MHz, where the kit dipole needs arms only about 7 cm long. A small antenna made for 1090 MHz on a magnetic base, by a window or outside with a clear view of the sky, adds a lot of range to the ADS-B decoder.',
      },
      { type: 'products', ids: ['1005008959800162'] },
      { type: 'h2', text: 'Filters and an LNA' },
      {
        type: 'p',
        text: 'Strong FM broadcast stations can overload the stick and smear across the spectrum while you listen somewhere else; the app shows this as an **Overload** badge. A broadcast-band stop filter between the antenna and the stick takes 88–108 MHz out and leaves the rest. The V4 has notch filters built in, so it needs one less often than a V3.',
      },
      {
        type: 'p',
        text: 'An LNA (low-noise amplifier) helps only when a long coax run loses signal before it reaches the stick. Put it at the antenna end and power it with the stick’s 4.5 V bias-T, which the app switches on under Source after asking. Near strong transmitters an LNA makes overload worse, so try without one first.',
      },
      { type: 'products', ids: ['4000312091059', '33011424874'] },
      {
        type: 'note',
        text: 'Never switch the bias-T on with an antenna that shorts DC, such as a passive loop, a folded dipole or a DC-grounded vertical: it can damage the stick.',
      },
    ],
    products: [
      {
        productId: '4000312002656',
        sourceUrl: item('4000312002656'),
        devices: ['rtl-sdr'],
        label: 'RTL-SDR Blog multipurpose dipole antenna kit',
        description:
          'The official RTL-SDR Blog dipole set: telescopic and short elements, a mount and a coax lead. Adjustable for FM, airband, ham VHF/UHF and, as a V-dipole, weather satellites.',
      },
      {
        productId: '1005006140614746',
        sourceUrl: item('1005006140614746'),
        devices: ['rtl-sdr'],
        label: 'SignalPlus D3000 discone antenna',
        description:
          'A wideband discone listed for reception from 25 to 3000 MHz, sold with or without a cable. Check the connector on the listing and plan an adapter to SMA male for the stick.',
      },
      {
        productId: '1005008959800162',
        sourceUrl: item('1005008959800162'),
        devices: ['rtl-sdr'],
        label: '1090 MHz ADS-B antenna (SMA male, magnetic base)',
        description:
          'A small antenna tuned for 1090 MHz with an SMA plug and a magnetic base, for the ADS-B aircraft decoder.',
      },
      {
        productId: '4000312091059',
        sourceUrl: item('4000312091059'),
        devices: ['rtl-sdr'],
        label: 'RTL-SDR Blog FM broadcast stop filter (88–108 MHz)',
        description:
          'Removes the FM broadcast band in front of the stick so strong FM stations stop overloading it. Fit it between the antenna lead and the stick.',
      },
      {
        productId: '33011424874',
        sourceUrl: item('33011424874'),
        devices: ['rtl-sdr'],
        label: 'RTL-SDR Blog wideband LNA (V2)',
        description:
          'A wideband low-noise amplifier powered over the coax by a bias-T, such as the one in the RTL-SDR Blog sticks. Worth it at the end of a long coax run, not next to a strong transmitter.',
      },
    ],
  },
];

// Fail the build if a { type:'products', ids:[...] } block references a
// productId that isn't in that entry's `products` array. GearBody silently skips
// unknown ids, so a typo in a 13+-digit id would otherwise vanish without a
// trace; this surfaces it in `yarn build` instead.
for (const entry of GEAR_ITEMS) {
  const known = new Set(entry.products.map((p) => p.productId));
  for (const block of entry.body) {
    if (block.type !== 'products') continue;
    for (const id of block.ids) {
      if (!known.has(id)) {
        throw new Error(
          `gear.js: entry "${entry.slug}" references unknown productId "${id}" in a products block`
        );
      }
    }
  }
}

// Every product says which receiver it is for (`devices`, see
// src/content/devices.js): the cards and the page show those tags, and a page's
// tags are the union of its products' (gearItemDevices).
for (const entry of GEAR_ITEMS) {
  for (const product of entry.products) {
    if (!isValidDeviceList(product.devices)) {
      throw new Error(
        `gear.js: product "${product.productId}" in entry "${entry.slug}" needs a valid devices list`
      );
    }
  }
}

/** Flattened product list (each carries its parent slug) for the sync job. */
export const GEAR_PRODUCTS = GEAR_ITEMS.flatMap((entry) =>
  entry.products.map((product) => ({ ...product, slug: entry.slug }))
);

/** Look up a gear item by its page slug. */
export function getGearItem(slug) {
  return GEAR_ITEMS.find((entry) => entry.slug === slug) || null;
}
