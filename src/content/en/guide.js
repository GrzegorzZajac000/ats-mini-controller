// Content-as-data for the /guides section. Each article is a plain data object
// rendered by the Prose component (src/features/content/Prose). Article bodies
// avoid implementation details (no IndexedDB, HEX/BMP, RGB565, proxy routes,
// etc.) and keep the radio/operating specifics that genuinely help (frequency
// ranges, step tables, BFO/calibration ranges).
//
// Inline markup supported inside block text/items/cells (rendered by Prose):
//   **bold**, `code`, and [label](/internal-link)
//
// Block types: { type: 'p' | 'h2' | 'note', text }
//              { type: 'ul' | 'ol', items: [...] }
//              { type: 'table', columns: [...], rows: [[...], ...] }
//              { type: 'dl', items: [{ term, desc }] }
//
// Optional per-article `gear: [{ gearSlug, productId, blurb }]` powers the
// "Recommended gear" appendix under the article body (src/components/
// RecommendedGear). One entry = one card = one product: `gearSlug` is a
// src/content/gear.js entry slug and `productId` one of that entry's products,
// so the card can deep-link to `/gear/<slug>#product-<productId>` instead of
// dropping the reader at the top of a long page. The card's name is the
// product's own label; `blurb` says why it matters for THIS article. No prices
// and no KV reads, so guide pages stay fully static. List several products when
// several genuinely help; omit the field for guides with no sensible match.
//
// Every article carries `devices: ['ats-mini'] | ['rtl-sdr'] | both` (ids in
// src/content/devices.js): the tags on its card and page, and the hub's device
// filter. The RTL-SDR articles live in ./rtlSdrGuides.js.
//
// An article may also carry an optional `faqs: [{ q, a }]` list. It is rendered
// as an FAQ section after the body AND emitted as FAQPage JSON-LD, so keep the
// answers plain text (no **bold**/[links]) — the visible text and the
// structured data must match exactly.

import { isValidDeviceList } from '../devices.js';
import { GEAR_ITEMS } from './gear.js';
import { RTL_SDR_ARTICLES } from './rtlSdrGuides.js';

// Source badge shown on each article + hub card.
export const SOURCE_LABELS = {
  radio: 'Radio function',
  app: 'App feature',
  both: 'Radio + app',
  menu: 'Device menu',
  reference: 'Reference',
  buying: 'Buying guide',
};

// Ordered sections for the hub. Only sections with at least one published
// article are rendered, so adding more articles later "fills in" the page.
export const GUIDE_SECTIONS = [
  { id: 'connection', title: 'Connection & basics' },
  { id: 'tuning', title: 'Tuning' },
  { id: 'signal', title: 'Signal & audio' },
  { id: 'finding', title: 'Finding stations' },
  { id: 'memory', title: 'Memory & schedules' },
  { id: 'display', title: 'Display & personalisation' },
  { id: 'capture', title: 'Capture & power' },
  { id: 'advanced', title: 'Advanced & conditions' },
  { id: 'sdr-start', title: 'RTL-SDR: getting started' },
  { id: 'sdr-use', title: 'RTL-SDR: listening, recording & decoding' },
  { id: 'buying', title: 'Choosing & buying' },
  { id: 'firmware', title: 'Firmware & recovery' },
  { id: 'reference', title: 'Reference' },
];

export const GUIDE_ARTICLES = [
  {
    slug: 'connecting-usb-bluetooth',
    title: 'Connecting your ATS Mini: USB vs Bluetooth',
    description:
      'Connect the ATS Mini to your browser over USB or Bluetooth LE: the one-time Ad hoc setting, which browsers work, and how to choose between the two.',
    section: 'connection',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'USB or Bluetooth LE, the one-time Ad hoc setting, supported browsers, and which connection to choose.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005008686189196',
        blurb:
          'Web Serial needs a data-capable USB-C cable — a charge-only lead powers the radio but never shows it to the browser.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'ATS Mini Controller talks to your radio in two ways: over a USB cable (Web Serial) or wirelessly over Bluetooth LE (Web Bluetooth). Both give you the same remote control. They differ in speed and audio quality. This guide covers the one-time setup on the radio, which browsers work, and how to choose.',
      },
      { type: 'h2', text: 'Before you connect: enable Ad hoc on the radio' },
      {
        type: 'p',
        text: 'On the radio, open the on-screen menu and set the port you want to **Ad hoc** mode: **USB Port → Ad hoc** for a cable, or **Bluetooth → Ad hoc** for wireless. From firmware 2.34 the USB remote interface is **off by default**, so this step is required. Without it the radio simply ignores the app. Firmware 2.47 and newer also offer **CAT TS-2000** and **FM-DX** in the same menus: those are for other programs, and the radio ignores the app in them too.',
      },
      {
        type: 'p',
        text: 'Leave the serial speed at its default **115200 baud**. The wrong baud rate does not break anything; it just fills the screen with garbage characters. So if you see nonsense after connecting, check the baud first.',
      },
      { type: 'h2', text: 'Connecting over USB' },
      {
        type: 'ol',
        items: [
          'Plug the radio into your computer with a USB-C cable. It must be a [data-capable cable](/gear/accessories), not a charge-only one — charge-only leads are the most common reason a radio never shows up.',
          'In the app, choose the **USB** transport and click **Connect**.',
          'Pick your radio in the browser’s device chooser and confirm.',
        ],
      },
      {
        type: 'p',
        text: 'Once connected, the app reads the radio’s status and you are in control.',
      },
      { type: 'h2', id: 'radio-not-in-the-list', text: 'If the radio is not in the list' },
      {
        type: 'ul',
        items: [
          '**The radio is off.** A radio that is switched off, also by its **Off Timer**, has no USB port for the browser to list. Switch it on and press **Connect** again.',
          '**The cable carries no data.** A charge-only cable powers the radio, but the list stays empty. Use a [data-capable cable](/gear/accessories).',
          '**You are looking for the wrong name.** The radio rarely shows up as “ATS Mini”. Look for **USB JTAG/serial debug unit** (the name of the chip’s USB port), or for a COM port on Windows, a **ttyACM** port on Linux or a **cu.usbmodem** port on macOS.',
          '**The browser cannot list USB serial ports.** On a computer, use Chrome, Edge, Opera, or Firefox 151 or newer. On Android, USB needs Chrome 148 or newer (see **Supported browsers** below).',
        ],
      },
      {
        type: 'p',
        text: 'If the radio is in the list but the app says its port would not open, that is a different problem: see the next section.',
      },
      { type: 'h2', id: 'port-will-not-open', text: 'If the port will not open' },
      {
        type: 'p',
        text: 'A serial port has one user at a time. When something else holds it, the browser lists the radio but cannot open it. Check these, in this order:',
      },
      {
        type: 'ul',
        items: [
          '**This app in another tab or window.** When it is connected to the radio there, the app says so. Disconnect there or close that tab.',
          '**The [firmware installer](/firmware) in another tab.** It keeps the port while it works. Finish or close it there.',
          '**This app in another browser.** The app cannot see other browsers, so it only says that another program has the port. Close the other browser’s tab.',
          '**Another program:** a CAT, logging or FM-DX program, Arduino IDE or a serial monitor. Firmware 2.47 and newer have **CAT TS-2000** and **FM-DX** modes for such programs. Close the program, then try again.',
          '**On Linux, a missing permission.** Your user needs access to serial ports: add it to the **dialout** group (**uucp** on Arch), then log out and back in. A browser installed as a Snap or Flatpak may also need the serial port permission of its package.',
        ],
      },
      {
        type: 'p',
        text: 'If none of these helps, unplug the radio and plug it back in. In Chrome or Edge, the page **chrome://device-log** (type it into the address bar) names the error the operating system gave.',
      },
      { type: 'h2', text: 'Connecting over Bluetooth' },
      {
        type: 'p',
        text: 'Bluetooth LE needs **firmware 2.34 or newer**. Set **Bluetooth → Ad hoc** on the radio, choose the **Bluetooth** transport in the app, click **Connect**, and select the radio in the chooser. The same human gesture is required as with USB. If your radio has older firmware or you want every step, see [How to enable Bluetooth on the ATS Mini](/guides/ats-mini-bluetooth-setup).',
      },
      { type: 'h2', text: 'Which should I choose?' },
      {
        type: 'table',
        columns: ['', 'USB', 'Bluetooth LE'],
        rows: [
          ['Screenshots', 'Fast (a second or two)', 'Slow (about 30 seconds)'],
          ['Audio', 'USB power can add noise to the radio’s audio output', 'Clean, since the radio runs on battery'],
          ['Best for', 'Screenshots, theme editing, desktop use', 'Clean audio from the 3.5 mm output, cable-free or phone use'],
          ['Firmware', 'Works on older firmware too', 'Requires 2.34+'],
        ],
      },
      {
        type: 'p',
        text: 'A simple rule: use **USB** when you want quick screenshots or are editing themes, and **Bluetooth** when you want to listen to clean audio on battery.',
      },
      { type: 'h2', text: 'Supported browsers' },
      {
        type: 'p',
        text: 'The app needs the Web Serial or Web Bluetooth APIs, so it works in **Chrome, Edge or Opera** on desktop (USB and Bluetooth), in **Firefox 151** (May 2026) or newer on desktop (USB only), and in **Chrome on Android**. The first time, Firefox asks you to allow the site to use serial ports. On Android, Bluetooth works; USB needs Chrome 148 or newer and a USB OTG connection, and has not been tested with the radio yet. Safari supports neither API, and the app shows a banner when your browser cannot connect. You also need a secure page (HTTPS), which this site already provides.',
      },
      {
        type: 'note',
        text: 'You cannot switch transports while connected. Disconnect first, then pick the other one.',
      },
      { type: 'h2', text: 'The radio’s own web page: ats-mini.local' },
      {
        type: 'p',
        text: 'Separately from this app, the official firmware can serve its own small web interface over Wi-Fi. Set **Settings → Wi-Fi** to an access-point or connect mode (the radio uses 2.4 GHz only), then open **http://ats-mini.local** in a browser on the same network, or **http://10.1.1.1** when you have joined the radio’s own **ATS-Mini** network. Firmware 2.46 and older answer at **http://atsmini.local** instead. From 2.47 you can rename the receiver under **Config → Connectivity** on that web page; the new name is used for its Wi-Fi network, for Bluetooth and for the address (lower case, spaces become hyphens). The web interface exists from firmware 2.27 and leads to the status, Memory, Wi-Fi, Config, Patches and Update pages. In the **Off** and **Sync Only** modes the web interface is disabled.',
      },
      {
        type: 'note',
        text: 'The radio’s own **ATS-Mini** network has no password, and its web page asks for no login until you set one. Anyone in range who joins, or anyone else who can reach the page, can read the Wi-Fi passwords saved in the radio, change its settings or replace its firmware. Set a username and password on the **Wi-Fi** page, then switch **Settings → Wi-Fi** to **Connect**, which turns the radio’s own network off. The page uses plain HTTP even with a login, so open it only on a network you trust and never expose it to the internet.',
      },
      {
        type: 'note',
        text: 'The firmware manual advises against using Wi-Fi and Bluetooth at the same time, because the radio can become unstable. Switch Wi-Fi off before controlling the radio over Bluetooth.',
      },
      {
        type: 'p',
        text: 'New to the app? Start with the [About & FAQ](/about). To make sense of what the radio reports back once connected, see [Reading the status panel](/guides/reading-the-status-panel).',
      },
      {
        type: 'p',
        text: 'Using an RTL-SDR stick instead? It connects over WebUSB, not Web Serial or Bluetooth; see [getting started with an RTL-SDR](/guides/rtl-sdr-getting-started). To move between the two kinds of receiver, see [switching between the ATS Mini and an RTL-SDR](/guides/switching-ats-mini-rtl-sdr).',
      },
    ],
  },

  {
    slug: 'ats-mini-bluetooth-setup',
    title: 'How to enable Bluetooth on the ATS Mini',
    description:
      'Bluetooth control on the ATS Mini needs firmware 2.34 or newer and is off by default. How to update the radio, switch on Ad hoc mode and connect.',
    section: 'connection',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Why older firmware has no Bluetooth control, how to update the radio, and the one setting that switches it on.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005008686189196',
        blurb:
          'The firmware update runs over USB, so you need a data-capable USB-C cable even if you plan to use Bluetooth afterwards.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Bluetooth control is not something every ATS Mini can do out of the box. It arrived in **firmware 2.34**, so a radio still running older firmware has no Bluetooth control at all, and on newer firmware it stays **off until you switch it on**. Getting it working takes two steps: update the firmware if you need to, then set **Bluetooth** to **Ad hoc** on the radio.',
      },
      { type: 'h2', text: 'Step 1: check your firmware' },
      {
        type: 'p',
        text: 'The quickest check is on the radio: open **Settings**. If there is a **Bluetooth** entry, the firmware is recent enough and you can skip to step 3. To see the exact version, connect over USB with a [data-capable USB-C cable](/gear/accessories) and read it in the [status panel](/guides/reading-the-status-panel). Firmware older than 2.34 answers over USB without any setting on the radio; newer firmware needs **USB Port → Ad hoc** first.',
      },
      { type: 'h2', text: 'Step 2: update the firmware' },
      {
        type: 'p',
        text: 'The [firmware installer](/firmware) on this site writes a release to the radio over USB, straight from the browser. It reads the PSRAM type off the chip, so it can pick the right build for your board, and it offers to back up the current image first. [Installing firmware](/guides/installing-firmware) walks through the whole process. Bluetooth has also improved since it first appeared: release 2.43 made remote control over Bluetooth more reliable, so take a current release rather than exactly 2.34.',
      },
      { type: 'h2', text: 'Step 3: switch on Ad hoc mode' },
      {
        type: 'p',
        text: 'On the radio, open the menu and go to **Settings → Bluetooth**. The options are:',
      },
      {
        type: 'ul',
        items: [
          '**Off** is the default. The radio does not offer Bluetooth control.',
          '**Ad hoc** exposes the remote control protocol over Bluetooth LE. **This is the mode the app needs.**',
          '**CAT TS-2000** and **FM-DX** (firmware 2.47 and newer) speak other protocols, for rig control programs such as flrig and fldigi and for FM-DX tools. The app can still open the link, but the radio never answers it.',
          '**HID** is for Bluetooth remotes and keyboards. The radio looks for such a device itself, and the app cannot connect in this mode.',
          '**Unpair All** clears the saved Bluetooth bonds and switches Bluetooth back to Off.',
        ],
      },
      { type: 'h2', text: 'Step 4: connect from the browser' },
      {
        type: 'ol',
        items: [
          'Open the app in **Chrome, Edge or Opera** on a computer, or in **Chrome on Android**. Safari and Firefox do not implement Web Bluetooth.',
          'Choose the **Bluetooth** transport and click **Connect**.',
          'Pick your radio in the browser’s device chooser and confirm. It is listed as **ATS-Mini** unless you gave it another name (firmware 2.47 and newer, **Config → Connectivity** on the radio’s web page).',
        ],
      },
      {
        type: 'p',
        text: 'Everything works as it does over USB, with one exception worth knowing: a screenshot takes about 30 seconds over Bluetooth, against a second or two on a cable. In return the radio runs on battery, which keeps USB noise out of its audio. The [USB and Bluetooth comparison](/guides/connecting-usb-bluetooth) has the details.',
      },
      { type: 'h2', text: 'If it does not work' },
      {
        type: 'ul',
        items: [
          '**No Bluetooth entry in the menu:** the firmware is older than 2.34. Go back to step 2.',
          '**The radio does not appear in the chooser:** check that the setting says **Ad hoc**, not HID, and that Bluetooth is on in your computer or phone.',
          '**Another device is connected to the radio:** it takes one Bluetooth connection at a time and stops announcing itself while one is open. Disconnect the other phone, computer, browser tab or app, then press **Connect** again.',
          '**The radio is off:** a radio that is switched off, also by its **Off Timer**, is not listed. Switch it on with Bluetooth set to Ad hoc.',
          '**Connecting times out, or the browser says the radio is no longer in range:** most often another device is still connected (see above). Otherwise keep the radio close, switch its Bluetooth off and on (Off, then Ad hoc), and connect again.',
          '**The radio is in the chooser, but the app says the remote-control service was not found:** your system may keep an old list of the radio’s services. If the radio is listed in your system’s Bluetooth settings, remove it there (see below). Switch the radio off and on, then connect from the app. The app does not need the radio to be paired in the system first.',
          '**It connects, but the app says the radio does not reply:** the setting is probably **CAT TS-2000** or **FM-DX**. Switch it to **Ad hoc** and connect again.',
          '**The radio behaves erratically:** the firmware manual advises against running Bluetooth and Wi-Fi at the same time. Set **Settings → Wi-Fi** to Off.',
          '**It worked and then stopped after Unpair All:** that option also switches Bluetooth off, so select Ad hoc again.',
          '**You run H. J. Berndt’s firmware:** remote control over Bluetooth is unproven on it (see [Alternative firmware](/guides/alternative-firmware)). Connect over USB.',
        ],
      },
      { type: 'h3', id: 'remove-the-radio-from-your-system', text: 'Removing the radio from your system’s Bluetooth list' },
      {
        type: 'p',
        text: 'Only needed if the radio is listed there. The menus change between system versions; these are the current paths:',
      },
      {
        type: 'ul',
        items: [
          '**Windows:** Settings → Bluetooth & devices → Devices → the radio → Remove device.',
          '**macOS:** System Settings → Bluetooth → ⓘ next to the radio → Forget This Device.',
          '**Android:** Settings → Connected devices → the radio → Forget, then switch Bluetooth off and on. The names differ between phone makers.',
          '**Linux:** `bluetoothctl devices` lists the address, and `bluetoothctl remove <address>` removes the stored copy.',
        ],
      },
      {
        type: 'note',
        text: 'This guide is about the official firmware. If you run another build, see [Alternative firmware](/guides/alternative-firmware).',
      },
    ],
    faqs: [
      {
        q: 'Does the ATS Mini support Bluetooth out of the box?',
        a: 'Only with firmware 2.34 or newer, and even then it is off by default. A radio on older firmware has to be updated first; after that you set Settings → Bluetooth to Ad hoc.',
      },
      {
        q: 'Which Bluetooth mode does ATS Mini Controller need?',
        a: 'Ad hoc. HID mode is for Bluetooth remotes and keyboards that control the radio directly, and the app cannot connect in it.',
      },
      {
        q: 'Can I update the firmware over Bluetooth?',
        a: 'No, not with this site’s installer, which writes the firmware over USB. Bluetooth is for remote control once the firmware is in place.',
      },
      {
        q: 'Does Bluetooth work on a phone?',
        a: 'Yes, in Chrome on Android. Browsers on iPhone do not offer Web Bluetooth, so the app cannot connect there.',
      },
    ],
  },

  {
    slug: 'reading-the-status-panel',
    title: 'Reading the status panel',
    description:
      'What every field in the live status panel means, from frequency and RSSI to SNR, BFO, calibration and battery, plus how the live feed switches on.',
    section: 'connection',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'What the live status feed shows, field by field: RSSI, SNR, BFO, calibration, battery and more.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '1005012017197051',
        blurb:
          'RSSI is mostly a verdict on the antenna: a longer telescopic whip lifts the number before any setting does.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005012053026120',
        blurb:
          'A ground wire clipped to the outer metal of the antenna socket costs a couple of dollars and usually shows up as a few dB of SNR.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'When the radio is connected, the app shows a live status panel that mirrors what is on the radio’s own screen and updates about five times a second. This guide explains how that live feed works and what each field means.',
      },
      { type: 'h2', text: 'The live feed turns on by itself' },
      {
        type: 'p',
        text: 'You do not have to enable anything. When you connect, the app turns the status stream on for you, so the panel starts filling in within a second or two. The only control is the **Toggle Log** command (the **T** key, or the on-screen button): press it to silence the stream, press it again to bring it back.',
      },
      {
        type: 'p',
        text: 'Almost everything the app does (the status panel, tuning confirmation, seek and the spectrum scanner) relies on that stream. So if the panel goes blank or actions start timing out, the stream has been switched off. Press **T** once to restore it.',
      },
      { type: 'h2', text: 'The fields, one by one' },
      {
        type: 'dl',
        items: [
          { term: 'Frequency', desc: 'The current tuned frequency, shown the way the radio shows it: MHz for FM, kHz for AM and SSB.' },
          { term: 'Band', desc: 'The active band, for example VHF, 41M (a shortwave broadcast band) or 40M (a ham band).' },
          { term: 'Mode', desc: 'The demodulation mode: FM, AM, LSB or USB.' },
          { term: 'RSSI', desc: 'Received signal strength in dBµV (0 to 127). Higher is stronger; a small badge rates it at a glance.' },
          { term: 'SNR', desc: 'Signal-to-noise ratio in dB (0 to 127). For listenable audio this matters as much as raw strength. A strong but noisy signal can be worse than a weaker, cleaner one.' },
          { term: 'BFO', desc: 'Only meaningful in SSB: the fine-tuning offset (in Hz, up to about ±14000) that places you exactly on a single-sideband signal. The app sets it for you when you tune.' },
          { term: 'Calibration', desc: 'A per-band frequency-calibration offset (in Hz, up to ±2000). Normally 0. You change it deliberately to zero-beat SSB.' },
          { term: 'Step', desc: 'The current tuning step: how far each encoder click moves the frequency.' },
          { term: 'Bandwidth', desc: 'The selected receiver filter width.' },
          { term: 'AGC', desc: 'The automatic-gain-control or attenuation setting.' },
          { term: 'Volume', desc: 'The audio level, from 0 (mute) to 63 (maximum).' },
          { term: 'Tuning capacitor', desc: 'A diagnostic value the radio’s tuner reports for the current frequency. You rarely need it, but it is there.' },
          { term: 'Battery', desc: 'The battery voltage. It is not shown while the radio is fully charged; the radio indicates charging with its hardware LED instead.' },
          { term: 'Firmware version', desc: 'The running firmware. The app uses this to decide which features are available. Fast tuning and Bluetooth, for instance, need 2.34+.' },
        ],
      },
      {
        type: 'note',
        text: 'RSSI and SNR are your two most useful numbers when hunting weak signals. Aim for the best **SNR**, not just the biggest RSSI. The quickest way to raise both is usually [a better antenna](/gear/antennas).',
      },
      {
        type: 'p',
        text: 'To get a signal in front of the panel in the first place, see [Tuning: steps, direct entry & fast tune](/guides/tuning-frequency-steps).',
      },
      {
        type: 'p',
        text: 'Using an RTL-SDR? Its mode has a status strip instead of this panel; see [reading the RTL-SDR status strip](/guides/rtl-sdr-status-strip).',
      },
    ],
  },

  {
    slug: 'bands-and-band-plan',
    title: 'Bands & the band plan',
    description:
      'How the ATS Mini organises its coverage into named bands (FM, the shortwave meter bands, mediumwave, the ham bands and CB) and how to jump between them.',
    section: 'tuning',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'FM, shortwave meter bands, mediumwave, ham bands and CB: how the radio’s coverage is organised and how to switch.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '32808085878',
        blurb:
          'A reel of wire hung out of a window is the cheapest way to hear the shortwave bands listed here.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005012017197051',
        blurb:
          'FM and the VHF airband work straight off the whip — length is the only upgrade they ask for.',
      },
      {
        gearSlug: 'adapters',
        productId: '1005005250962100',
        blurb:
          'Anything bigger than a whip meets the radio at its SMA jack, so settle the adapter before buying the antenna.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'The ATS Mini doesn’t tune as one long dial. It organises its coverage into named **bands**, each with its own frequency range, a default mode, and a memory of where you last were. This guide explains the bands and how to move between them.',
      },
      { type: 'h2', text: 'What the radio covers' },
      {
        type: 'p',
        text: 'Two worlds, really. There is **VHF FM** broadcast from 64 to 108 MHz. And there is everything from **150 kHz to 30 MHz**, which covers longwave, mediumwave and the whole shortwave range, in AM and single sideband. How much of that you actually hear depends mostly on what you plug into the antenna jack; see the [antenna guide](/gear/antennas).',
      },
      { type: 'h2', text: 'The named bands' },
      {
        type: 'ul',
        items: [
          '**VHF.** The FM broadcast band (64 to 108 MHz). FM is only available here.',
          '**ALL.** A catch-all from 150 to 30000 kHz for tuning freely across longwave, mediumwave and shortwave without band limits.',
          '**Shortwave broadcast bands.** The classic "meter bands" (90M, 75M, 60M, 49M, 41M, 31M, 25M, 22M, 19M, 16M, 15M, 13M, 11M), preset to AM, where the international broadcasters live.',
          '**Mediumwave (MW1, MW2, MW3).** The AM broadcast band and its edges.',
          '**Amateur (ham) bands.** 160M, 80M, 40M and 30M default to **LSB**; 20M, 17M, 15M, 12M and 10M default to **USB**.',
          '**CB.** The Citizens’ Band around 27 MHz, in AM.',
        ],
      },
      {
        type: 'note',
        text: 'You’ll see **15M twice** in the band list. That is not a bug. One is a shortwave broadcast band; the other is the 15-metre amateur band around 21 MHz. The app tells them apart by frequency, so picking the right one just works.',
      },
      { type: 'h2', text: 'Switching bands' },
      {
        type: 'p',
        text: 'Use the previous and next band buttons, or pick a band from the list. The app takes the shortest way around the band list to get there, and each band remembers the frequency and mode you last used in it. Hop over to FM and back, and you land right where you left off.',
      },
      { type: 'h2', text: 'Default mode is just a starting point' },
      {
        type: 'p',
        text: 'Each band opens in a sensible default mode: FM on VHF, AM on the broadcast bands, LSB or USB on the ham bands. You can change mode freely afterwards, except on VHF, which is FM-only. See [Reception modes](/guides/reception-modes).',
      },
      {
        type: 'note',
        text: 'For exact broadcast frequencies and who is on them, use the built-in [EiBi browser](/guides/eibi-schedule-browser) and the band plans under [Resources](/resources).',
      },
    ],
  },

  {
    slug: 'tuning-frequency-steps',
    title: 'Tuning: steps, direct entry & fast tune',
    description:
      'Type a frequency and let the app drive the radio there. How tuning steps work per mode, the grid the radio snaps to, and the firmware 2.34+ fast-tune path.',
    section: 'tuning',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Type any frequency and the app drives the radio to it, with steps per mode, grid snapping, and fast tune on firmware 2.34+.',
    body: [
      {
        type: 'p',
        text: 'The app’s headline trick is precise tuning: type a frequency and it drives the radio there, switching band and mode automatically if needed. Here is how tuning works and what to expect.',
      },
      { type: 'h2', text: 'Tuning by step' },
      {
        type: 'p',
        text: 'Each click of the radio’s encoder moves the frequency by one **step**, and the steps available depend on the mode. The app mirrors the radio’s own step tables:',
      },
      {
        type: 'ul',
        items: [
          '**FM:** 10 kHz, 50 kHz, 100 kHz, 200 kHz, 1 MHz',
          '**AM:** 1 kHz, 5 kHz, 9 kHz, 10 kHz, 50 kHz, 100 kHz, 1 MHz',
          '**SSB (LSB/USB):** 10 Hz, 25 Hz, 50 Hz, 100 Hz, 500 Hz, 1 kHz, 5 kHz, 9 kHz, 10 kHz',
        ],
      },
      {
        type: 'p',
        text: 'Use a small step for careful tuning, especially the 10 Hz SSB step for zero-beating a voice, and a large step to cross a band quickly. The **9 kHz** and **10 kHz** AM steps match the mediumwave channel spacing used in different parts of the world: 9 kHz in Europe, Africa and Asia, 10 kHz in the Americas.',
      },
      { type: 'h2', text: 'Type a frequency directly' },
      {
        type: 'p',
        text: 'Instead of stepping, enter the frequency in the Tune panel (in kHz or MHz) and the app does the rest. If the target is in another band it switches band by the shortest route, sets the mode if required, and lands on the frequency, showing progress as it goes. You can cancel a tune in flight. If you type something outside the radio’s range, the app rejects it and shows the valid range for the current mode: **64 to 108 MHz** for FM, **150 to 30000 kHz** for AM and SSB.',
      },
      { type: 'h2', text: 'The tuning grid (why 7038.5 becomes 7039)' },
      {
        type: 'p',
        text: 'The radio can only land on certain frequencies: FM on a 10 kHz grid, AM on a 1 kHz grid, and SSB down to 1 Hz (using the fine BFO offset). The app snaps your request to that grid before sending it, so the value you type, the value sent and the value displayed all agree. That is why an AM request of 7038.5 kHz tunes to 7039: the radio has no 7038.5 in AM.',
      },
      { type: 'h2', text: 'Fast tune on firmware 2.34+' },
      {
        type: 'p',
        text: 'On firmware **2.34 and newer**, the app uses the firmware’s direct set-frequency command. One instruction lands the radio on the exact frequency after any needed band or mode change, much faster and quieter than stepping. On older firmware it falls back to walking the dial step by step. You do not choose this; the app detects your firmware and picks the best path.',
      },
      {
        type: 'note',
        text: 'Tuning relies on the radio’s status feed. If a tune seems to hang, the feed has probably been switched off, so press **T** to turn it back on. See [Reading the status panel](/guides/reading-the-status-panel).',
      },
    ],
  },

  {
    slug: 'reception-modes',
    title: 'Reception modes: FM, AM, LSB & USB',
    description:
      'When to use each demodulation mode on the ATS Mini: AM for broadcast, single sideband (LSB/USB) for hams and utility, and how to listen to Morse.',
    section: 'tuning',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Choosing the right mode: AM for broadcast, LSB/USB for hams and utility, and how to catch Morse.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '1005006546131583',
        blurb:
          'SSB and AM live on shortwave, where a longwire on a 9:1 unun beats the stock whip by a wide margin.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005002061156302',
        blurb:
          'An active loop hears weak AM carriers through the household noise that swamps a wire indoors.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'The mode (or "demodulation") decides how the radio turns a signal into sound. The ATS Mini offers four: **FM, AM, LSB and USB**. Picking the right one is the difference between clear speech and an unintelligible whistle.',
      },
      { type: 'h2', text: 'The four modes' },
      {
        type: 'dl',
        items: [
          { term: 'FM', desc: 'Wideband FM for the VHF broadcast band (64 to 108 MHz). Only available on VHF.' },
          { term: 'AM', desc: 'The mode for shortwave and mediumwave broadcasters. If a station carries music and speech for a general audience, it is almost certainly AM.' },
          { term: 'LSB / USB', desc: 'Single sideband, the efficient voice mode used by radio amateurs and many utility stations. LSB (lower sideband) is the convention below 10 MHz; USB (upper sideband) above it, and USB throughout on the aeronautical and marine bands.' },
        ],
      },
      { type: 'h2', text: 'Choosing a mode' },
      {
        type: 'ul',
        items: [
          'Tuning a broadcaster on shortwave or mediumwave? Use **AM**.',
          'Listening to hams, or utility voice like aviation weather (VOLMET)? Use **SSB**: **USB** for most utility and the higher ham bands, **LSB** on 40 m and below. If a voice sounds like a cartoon character, you are on the wrong sideband or slightly off frequency.',
          'Want Morse code (CW)? The ATS Mini has no dedicated CW mode. Listen in **USB or LSB** and the dots and dashes become audible tones. Tune slightly to one side to set the pitch you like. (The newest [V4 boards](/gear/ats-mini-radio) can also decode CW to text on the radio itself.)',
        ],
      },
      { type: 'h2', text: 'A trick: SSB on a tough AM station' },
      {
        type: 'p',
        text: 'When an AM broadcaster is buried in interference or fading badly, switching to SSB and tuning carefully onto its carrier (sometimes called ECSS reception) can pull the voice out more clearly than AM does. It takes a steady hand on the fine [tuning step](/guides/tuning-frequency-steps), but it works.',
      },
      { type: 'h2', text: 'In the app' },
      {
        type: 'p',
        text: 'Mode has previous and next buttons and a dropdown. VHF locks to FM (the mode controls grey out); the other bands cycle through LSB, USB and AM. When you recall a memory or tune an EiBi station, the app restores the right mode automatically.',
      },
      {
        type: 'note',
        text: 'Fine-tuning SSB by tiny amounts uses the radio’s BFO behind the scenes, so you’ll see the **BFO** value move in the [status panel](/guides/reading-the-status-panel). If SSB voices are consistently off-pitch on a band, that is what [calibration](/guides/calibration-ssb) is for.',
      },
    ],
  },

  {
    slug: 'calibration-ssb',
    title: 'Calibration: zero-beating SSB',
    description:
      'Why single-sideband voices sometimes sound too high or low on the ATS Mini, and how the per-band calibration offset fixes it against a known reference.',
    section: 'tuning',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Make SSB voices sound natural again with the per-band calibration offset, and how to set it against a reference.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005006995780652',
        blurb:
          'Zero-beating is done by ear — a set that resolves low pitches makes the beat note much easier to follow.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'If single-sideband voices on a band sound slightly too high or too low, chipmunk-ish or unnaturally deep, the radio’s frequency reference is a touch off on that band. The **calibration** offset corrects it.',
      },
      { type: 'h2', text: 'What calibration does' },
      {
        type: 'p',
        text: 'It is a small per-band frequency correction (up to about ±2000 Hz) that nudges the radio so the frequency it shows matches reality. Because it is stored per band, you can fix one band without disturbing another, and on recent firmware LSB and USB keep separate values.',
      },
      { type: 'h2', text: 'How to set it' },
      {
        type: 'ol',
        items: [
          'Tune, in SSB, to a signal whose frequency you know exactly. A time station like WWV or CHU is ideal, or any carrier on a known frequency.',
          'Listen to the pitch. A correctly calibrated SSB signal sounds natural; a steady carrier zero-beats down to a low rumble that fades toward silence.',
          'Nudge calibration up or down until the pitch sounds right (or the carrier zero-beats). The current value shows in the status panel.',
        ],
      },
      {
        type: 'p',
        text: 'That is it. The band is now accurate. You normally only need to do this once per band, and only if you use SSB.',
      },
      { type: 'h2', text: 'In the app' },
      {
        type: 'p',
        text: 'Calibration has up and down buttons, and the value (labelled calibration in the [status panel](/guides/reading-the-status-panel)) moves as you adjust it.',
      },
      {
        type: 'note',
        text: 'Calibration only matters for SSB precision. If you only listen to AM and FM broadcasters, leave it at 0. And if SSB elsewhere is fine, don’t "fix" a band that isn’t broken. Time stations make the best references; find them under [Resources](/resources).',
      },
    ],
  },

  {
    slug: 'bandwidth-selectivity',
    title: 'Bandwidth & selectivity',
    description:
      'How the ATS Mini’s filter bandwidth trades audio quality against interference rejection, the widths available per mode, and when to narrow down.',
    section: 'signal',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Trade audio quality against interference: the filter widths per mode and when to narrow down on a crowded band.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005006995780652',
        blurb:
          'Narrow filters are judged by ear; decent earphones make the difference between bandwidths audible.',
      },
    ],
    body: [
      {
        type: 'p',
        text: '**Bandwidth** sets how wide a slice of the spectrum the radio listens to. Wider lets through more of the audio (and more of the neighbours); narrower rejects interference at the cost of muffled sound. On a crowded shortwave band it is one of your most useful controls.',
      },
      { type: 'h2', text: 'The widths available' },
      { type: 'p', text: 'The choices depend on the mode:' },
      {
        type: 'ul',
        items: [
          '**AM:** 1.0, 1.8, 2.0, 2.5, 3.0, 4.0 and 6.0 kHz',
          '**SSB:** 0.5, 1.0, 1.2, 2.2, 3.0 and 4.0 kHz',
          '**FM:** automatic',
        ],
      },
      { type: 'h2', text: 'How to choose' },
      {
        type: 'p',
        text: 'Start wide for the best fidelity. If a station on the next channel splatters into yours, step the bandwidth down until the interference falls away. The audio gets duller, but it becomes easier to understand. For SSB voice, around 2.2 to 3.0 kHz is a good default; narrow to 1.0 to 1.2 kHz to dig a weak signal out of a pile-up. For an AM broadcaster in the clear, 4 to 6 kHz sounds best; drop to 2 to 3 kHz when the band is crowded.',
      },
      { type: 'h2', text: 'In the app' },
      {
        type: 'p',
        text: 'Bandwidth has previous and next buttons, and the current width shows in the status panel. There is nothing to set for FM; the radio handles it.',
      },
      {
        type: 'note',
        text: 'Bandwidth and [tuning step](/guides/tuning-frequency-steps) work together: a narrow filter only helps if you are tuned accurately onto the signal.',
      },
    ],
  },

  {
    slug: 'gain-agc-attenuator',
    title: 'Gain: AGC, attenuator, AVC & soft mute',
    description:
      'Manage the ATS Mini’s gain to tame strong signals and lift weak ones: AGC and the RF attenuator, plus the AVC and soft-mute menu settings.',
    section: 'signal',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Tame strong signals and lift weak ones with AGC, the RF attenuator, and the AVC and soft-mute menu settings.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '1005008634150165',
        blurb:
          'An active whip is exactly the antenna that overloads the front end — that is what the attenuator is there for.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005002061156302',
        blurb:
          'The loop’s own gain can push a strong local signal into distortion, so plan on attenuation rather than AGC.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Gain controls decide how hard the receiver works on a signal. Most of the time the automatic system does the right thing. When it doesn’t, a booming local transmitter or a whisper at the noise floor, these are the controls that help.',
      },
      { type: 'h2', text: 'AGC and the attenuator' },
      {
        type: 'p',
        text: '**AGC** (automatic gain control) constantly adjusts the gain so loud and soft stations come out at a similar level. Leave it on for normal listening. Turn it off and you can dial in manual **attenuation** instead, deliberately reducing the front-end gain. That is the cure for a very strong local signal that overloads the receiver and throws distortion or "ghost" copies across the band. (Attenuation applies to AM and FM; it is not used in SSB.)',
      },
      { type: 'h2', text: 'When to reach for attenuation' },
      {
        type: 'ul',
        items: [
          'A strong station distorting, or the same station appearing in several places? Add attenuation. This is common with [active antennas and longwires](/gear/antennas), which feed the radio far more signal than the stock whip.',
          'Chasing something faint on a quiet band? Keep AGC on and the gain high.',
        ],
      },
      { type: 'h2', text: 'AVC and soft mute (from the device menu)' },
      {
        type: 'p',
        text: 'Three more settings live in the radio’s own on-screen menu rather than as dedicated app buttons:',
      },
      {
        type: 'ul',
        items: [
          '**AVC** (automatic volume control) sets the ceiling on AM/SSB gain, handy when AGC pumps the between-words noise up too much.',
          '**Soft mute** quietens the audio on very weak AM/SSB signals to take the edge off the background hiss.',
          'A **squelch**, on recent firmware, can mute the audio entirely until a signal crosses a strength threshold.',
        ],
      },
      {
        type: 'p',
        text: 'You can reach all of these from the browser by driving the radio’s menus with the **Left / OK / Right** navigation buttons, exactly as you would with the encoder on the radio.',
      },
      {
        type: 'note',
        text: 'If a band sounds harsh and noisy between stations, try lowering AVC or turning on soft mute before reaching for the volume.',
      },
    ],
  },

  {
    slug: 'audio-streaming',
    title: 'Streaming the radio’s audio to your browser',
    description:
      'Listen to the ATS Mini through your computer or phone by routing its audio output into the browser. The cable you need, the permission, and when it is worth it.',
    section: 'signal',
    devices: ['ats-mini'],
    source: 'app',
    summary:
      'Hear the radio through your computer or phone: the cable, the browser permission, and when it is worth doing.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005006519284690',
        blurb:
          'The cheap route to a selectable input on a laptop with only a combo jack — keep the radio quiet, that input is mic-level.',
      },
      {
        gearSlug: 'accessories',
        productId: '1005008878873162',
        blurb:
          'Takes a headset microphone, so with a TRS-to-TRRS adapter it gives a laptop a USB input for the radio. Radio sharing was tested with this chain.',
      },
      {
        gearSlug: 'accessories',
        productId: '1005006995780652',
        blurb:
          'Monitoring on decent earphones tells you whether you are streaming the signal or the noise around it.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'The app controls the radio and shows its screen, but the **sound** still comes out of the radio’s own speaker. If you would rather hear it through your computer or phone, to listen on headphones while controlling everything on screen, you can route the radio’s audio into the browser.',
      },
      { type: 'h2', text: 'What you need' },
      {
        type: 'ul',
        items: [
          'A cable from the radio’s **3.5 mm headphone output** to an audio **input** on your computer (a line-in, or a cheap USB sound card if your machine only has a microphone jack).',
          'One of the same browsers the app already needs.',
        ],
      },
      { type: 'h2', text: 'Setting it up' },
      {
        type: 'ol',
        items: [
          'Connect the audio cable from the radio’s headphone socket to your computer’s input.',
          'In the app, open **Connect Sound** and allow the browser to use the audio input when prompted.',
          'The live audio plays back in the page; set the level with the radio’s own volume.',
        ],
      },
      {
        type: 'p',
        text: 'This audio path is separate from the USB or Bluetooth control connection. It is just the analogue sound, carried over a cable into your computer.',
      },
      { type: 'h2', text: 'When it’s worth it' },
      {
        type: 'p',
        text: 'It shines with a **Bluetooth** connection. The radio runs on battery, so there is no USB power noise in the audio, and you get clean sound on your computer while controlling the radio wirelessly. Over USB it still works, but the USB power rail can add a little hum to the radio’s output. See [Connecting your ATS Mini](/guides/connecting-usb-bluetooth) for the trade-off. And whether you listen through the computer or straight from the radio’s 3.5 mm jack, [decent wired earphones](/gear/accessories) make weak-signal listening noticeably easier.',
      },
      {
        type: 'note',
        text: 'You need an audio **input** on your computer. Laptops often expose only a combined headset jack, so a USB sound card with a line or microphone input is the simplest fix.',
      },
    ],
  },

  {
    slug: 'seek-stations',
    title: 'Seek: hands-free station search',
    description:
      'Let the ATS Mini scan the band and stop on the next listenable station. How seek works in the app, its sensitivity thresholds, and the SSB limitation.',
    section: 'finding',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Scan the band hands-free and stop on the next listenable station, with adjustable sensitivity.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '1005012017197051',
        blurb:
          'Seek can only stop on stations the antenna delivers — a longer whip gives it more to find.',
      },
      {
        gearSlug: 'antennas',
        productId: '32808085878',
        blurb:
          'On shortwave a few metres of wire turn a silent sweep into a list of hits.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Rather than tuning click by click, **seek** scans the band for you and stops when it finds a station worth listening to. It is the quickest way to skim what is active right now.',
      },
      { type: 'h2', text: 'How it works' },
      {
        type: 'p',
        text: 'Open the Seek panel, choose a direction, and the app steps through the current band watching the signal. It stops when both the strength (RSSI) and the quality (SNR) cross a threshold, so it skips dead air and weak noise and lands on something you can actually hear. If it goes all the way around the band without a hit, it stops on its own. You can cancel at any time, and the live frequency, RSSI and SNR are shown as it goes.',
      },
      { type: 'h2', text: 'Adjusting sensitivity' },
      {
        type: 'p',
        text: 'The thresholds are tunable. The defaults are deliberately middle-of-the-road (a little stricter on AM than FM); lower them to stop on weaker stations, raise them to skip all but the strong ones. If seek runs right around the band and finds nothing, your thresholds may be too high for current conditions.',
      },
      { type: 'h2', text: 'SSB is the exception' },
      {
        type: 'p',
        text: 'Seek works in FM and AM. It is not available in SSB, where stepping to a "next station" is not meaningful. Tune those bands manually with a fine [step](/guides/tuning-frequency-steps) instead.',
      },
      {
        type: 'note',
        text: 'Seek relies on the radio’s status feed. If it does nothing, the feed has probably been switched off, so press **T** to turn it back on. For a visual overview of where the activity is before you seek, try the [Spectrum scanner](/guides/spectrum-scanner).',
      },
    ],
  },

  {
    slug: 'spectrum-scanner',
    title: 'The spectrum scanner',
    description:
      'Sweep a frequency range and chart signal strength to see where the activity is, a panadapter-style view the bare ATS Mini doesn’t have, then tune to a peak.',
    section: 'finding',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Sweep a range and chart signal strength to spot activity at a glance, then tune to a peak.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '1005009820373409',
        blurb:
          'A sweep is only as wide as the antenna: this one covers 100 kHz – 30 MHz, the whole span the scanner plots.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005006546131583',
        blurb:
          'A longwire on a 9:1 unun gives the scan real signals to draw instead of a flat noise floor.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'The spectrum scanner sweeps a range of frequencies and draws the signal strength as a graph, so you can see at a glance where the activity is. It is a panadapter-style view the radio on its own does not have.',
      },
      {
        type: 'image',
        src: '/images/app/scanner-en.webp',
        alt: 'The scanner sweeping the 31 m band: range settings on top, a signal-strength chart with station names, and the sweep’s progress.',
        caption: 'A sweep of the 31 m band, with station names from the EiBi list.',
        width: 1200,
        height: 1053,
      },
      { type: 'h2', text: 'Running a scan' },
      {
        type: 'p',
        text: 'Open the scanner and choose what to sweep: a band or a custom frequency range, the step between points, and the mode and bandwidth to listen in. Start it and the app walks across the range, plotting the strength (and SNR) at each point and repeating in a continuous sweep so the picture stays live.',
      },
      { type: 'h2', text: 'Reading the chart' },
      {
        type: 'p',
        text: 'The trace is coloured by signal, red for quiet, through yellow, to green for strong, so peaks jump out, and a marker shows where the sweep currently is. A tall green peak is an active frequency worth a listen.',
      },
      { type: 'h2', text: 'From peak to listening' },
      {
        type: 'p',
        text: 'Click a peak and the app tunes the radio straight to it. That makes the scanner a fast way to find the busy spots on a band and drop onto them, instead of hunting click by click.',
      },
      { type: 'h2', text: 'Choosing the range and step' },
      {
        type: 'p',
        text: 'A wide range with a coarse step gives a quick overview of a whole band; a narrow range with a fine step zooms in on a few channels in detail. Match the mode and bandwidth to what you expect to find, for example AM with a few kHz of bandwidth on a broadcast band.',
      },
      {
        type: 'note',
        text: 'Like seek and tuning, the scanner needs the radio’s status feed. If the chart stays flat, the feed has probably been switched off, so press **T** to turn it back on. A sweep does more work than a single tune, so it takes a little time, especially over Bluetooth.',
      },
    ],
  },

  {
    slug: 'memory-channels',
    title: 'Memory channels: build, edit, upload & back up',
    description:
      'Read, edit and curate the ATS Mini’s 99 memory slots from your browser, upload them back with per-slot verification, and back up or share them as a file.',
    section: 'memory',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Curate the radio’s 99 memory slots in the browser, upload with per-slot verification, and back up or share them as a file.',
    body: [
      {
        type: 'p',
        text: 'The ATS Mini stores up to **99 favourite stations**, each remembering a frequency, band and mode. The app’s Memory sidebar lets you read them, edit them with validation the radio’s own menu does not offer, write them back safely, and keep a file backup.',
      },
      {
        type: 'image',
        src: '/images/app/memory-en.webp',
        alt: 'The Memory list: seven named slots with frequency, mode and band, each with Tune and Edit, and empty slots below.',
        caption: 'The memory list, with slot names from firmware 2.42+.',
        width: 800,
        height: 1428,
      },
      { type: 'h2', text: 'Reading what’s on the radio' },
      {
        type: 'p',
        text: 'Open the **Memory** tab and the app asks the radio for all 99 slots and lists them. Empty slots appear as free positions you can fill.',
      },
      { type: 'h2', text: 'Editing, adding and deleting' },
      {
        type: 'p',
        text: 'Edit a slot and the app pre-fills it with the radio’s current live frequency, band and mode (the classic "store what I’m listening to" capture) or with the slot’s existing values. Before it accepts a change it checks that the frequency fits the band and the mode is valid, so you cannot stage an impossible entry. You can add a station into any empty slot or clear one you no longer want. Changes are staged with a "modified" marker and a count of unsaved edits, so nothing is written to the radio until you choose to upload.',
      },
      { type: 'h2', text: 'Slot names (firmware 2.42 and newer)' },
      {
        type: 'p',
        text: 'From official firmware 2.42 each slot can also carry a **name** of up to 9 characters, which the radio shows in its memory menu and under a matching frequency. The app lists slots by that name, lets you set or change it when you edit a slot, and gives a station saved from the EiBi browser its broadcast name, shortened to fit. Names use plain letters without accents, digits, spaces and basic punctuation, because that is what the radio can display. On older firmware the name field does not appear, and nothing about names is sent to the radio.',
      },
      { type: 'h2', text: 'Uploading with verification' },
      {
        type: 'p',
        text: '**Upload** writes your staged slots back to the radio, then reads them back and compares each one (frequency, band and mode, and the name on firmware 2.42+), reporting how many verified and flagging any that did not match. That read-back check is the difference between hoping the write worked and knowing it did.',
      },
      { type: 'h2', text: 'Recall: jump to a saved station' },
      {
        type: 'p',
        text: 'Press play on any stored slot and the app tunes the radio to that frequency and restores its saved mode in one step. A memory you saved in USB comes back in USB, not whatever mode you happen to be in.',
      },
      { type: 'h2', text: 'Back up, restore and share' },
      {
        type: 'p',
        text: '**Save** exports all 99 slots to a small file on your computer; **Load** reads one back in. That is your backup before experimenting, your restore after a firmware reset, and an easy way to share a curated station list with another ATS Mini owner.',
      },
      {
        type: 'note',
        text: 'Slots are tracked by their slot number, not their position in the list, so saving from the EiBi browser or adding a new entry never quietly overwrites the wrong channel.',
      },
      {
        type: 'p',
        text: 'Looking for stations to save? The [EiBi schedule browser](/guides/eibi-schedule-browser) can send any broadcast straight to a memory slot.',
      },
    ],
  },

  {
    slug: 'eibi-schedule-browser',
    title: 'The EiBi shortwave schedule browser',
    description:
      'Find out what is broadcasting on shortwave right now: browse the built-in EiBi schedule, filter by on-air time, distance and language, and tune the ATS Mini or an RTL-SDR in one click.',
    section: 'memory',
    devices: ['ats-mini', 'rtl-sdr'],
    source: 'both',
    summary:
      'Find what is on air right now with the built-in EiBi schedule, filtered by on-air time, distance and language. Tune or save in one click.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '32808085878',
        blurb:
          'EiBi lists what is on air; a wire out of the window decides how much of it you actually hear.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005002061156302',
        blurb:
          'Low-power broadcasters in the schedule need the quieter reception an active loop gives in a noisy flat.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Shortwave is full of stations, but knowing what you are hearing, or what you could hear right now, is half the hobby. The app builds in the EiBi schedule, a free list of shortwave broadcasts, so you can browse it without leaving the page.',
      },
      {
        type: 'image',
        src: '/images/app/stations-en.webp',
        alt: 'The Stations list, “On air now”: search, filters and broadcasts with frequency, language, target area and end time.',
        caption: 'Stations on air at the moment of the screenshot.',
        width: 800,
        height: 1204,
      },
      { type: 'h2', text: 'It’s built in, and works offline' },
      {
        type: 'p',
        text: 'Open the **EiBi** tab and the schedule loads into the app. The data is saved locally in your browser, so after the first load it is available offline and opens instantly. A **Refresh** button updates it when a new season is published. (EiBi schedules change a few times a year.)',
      },
      { type: 'h2', text: 'What’s on air now' },
      {
        type: 'p',
        text: 'By default the list is filtered to **Currently on-air**, only the stations broadcasting at this moment, based on each entry’s transmission times (in UTC) and the days it runs. It keeps itself current as time passes, so the list always reflects what you can actually tune to. Turn the filter off to see the full schedule, including stations that are off air now.',
      },
      { type: 'h2', text: 'Sort by distance' },
      {
        type: 'p',
        text: 'Sort by location to rank stations by how far the transmitter is from you. The nearest are often the strongest. Choosing this asks your browser for your location (you can decline). Sorting uses it only to compute distances in your browser. The same saved location also feeds the weather widget, PSK Reporter spots and logbook sharing, as the [privacy policy](/privacy-policy) explains.',
      },
      { type: 'h2', text: 'Search and group' },
      {
        type: 'p',
        text: 'Search by station name, language, target area or country. **Group duplicates** collapses the many entries on a single frequency into one card showing everyone who shares that channel, handy for working out which of several stations you are actually hearing.',
      },
      { type: 'h2', text: 'From listing to listening' },
      {
        type: 'p',
        text: 'Each entry has two actions. **Tune** drives the radio straight to that station, in the right mode. **Save** drops it into your first free memory slot. From there you can upload it to the radio; see [Memory channels](/guides/memory-channels).',
      },
      { type: 'h2', text: 'EiBi with an RTL-SDR' },
      {
        type: 'p',
        text: 'In RTL-SDR mode the schedule lives in the side panel under **Stations → EiBi**. It never downloads on its own there: press **Download the schedule** once (about 1 MB), and the copy is shared with the ATS Mini mode in this browser. **Show** narrows the list to stations **In view** on the spectrum, on **This band**, or **All**, and pressing a row tunes the active VFO. Saving to a memory slot, favourites and sorting by distance belong to the ATS Mini and are not offered there. Shortwave on a stick needs an HF path; see [HF on an RTL-SDR](/guides/rtl-sdr-hf-reception).',
      },
      {
        type: 'note',
        text: 'The same schedule is published at its original source, eibispace.de, but you do not need to download anything by hand; the **EiBi** tab is the same data, ready to use. For more station lists and tools, see [Resources](/resources).',
      },
    ],
  },

  {
    slug: 'display-themes',
    title: 'Display & themes: backlight, colour themes & the theme editor',
    description:
      'Adjust the ATS Mini’s screen brightness, pick a built-in colour theme, and design your own from the browser with a live colour editor you can export and share.',
    section: 'display',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Set the screen brightness, choose a built-in colour theme, or design and share your own from the browser.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005009996057718',
        blurb:
          'A theme you tuned for readability is easier to judge with the radio propped at a viewing angle.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'The ATS Mini’s colour screen is configurable: brightness, a choice of built-in colour themes, and even a full custom theme you can design from the browser.',
      },
      { type: 'h2', text: 'Backlight brightness' },
      {
        type: 'p',
        text: 'Brightness is adjustable from dim to full with the backlight up and down controls. Turning it down saves battery and is easier on the eyes at night; turning it up helps in daylight.',
      },
      { type: 'h2', text: 'Built-in colour themes' },
      {
        type: 'p',
        text: 'The firmware ships several ready-made themes: Default, Bluesky, eInk, Pager, Orange, Night, Phosphor, Space and Magenta. They range from high-contrast daytime looks to dim red-on-black for night use. You switch between them from the radio’s menu.',
      },
      { type: 'h2', text: 'The theme editor' },
      {
        type: 'p',
        text: 'The app goes further with a theme editor. It reads the radio’s current colours and lets you change each one with a colour picker, previewing the result on the radio live as you go. When you have a look you like, export it to a file, or paste in a theme someone else has shared. It is an easy way to swap colour schemes with other owners.',
      },
      { type: 'h2', text: 'Layout and zoom (from the device menu)' },
      {
        type: 'p',
        text: 'The radio’s own menu also offers a couple of display options the app reaches through menu navigation: an alternative **UI layout** (for example a larger signal meter) and a **zoom** mode that enlarges the selected menu item for readability.',
      },
      {
        type: 'note',
        text: 'Opening the theme editor puts the radio into its theme-editing mode; close the editor when you are done to return it to normal.',
      },
    ],
  },

  {
    slug: 'rds',
    title: 'RDS & FM extras',
    description:
      'What FM carries beyond audio: RDS station names, radio text and clock, plus the regional de-emphasis setting, on the ATS Mini and in the app’s RTL-SDR mode.',
    section: 'display',
    devices: ['ats-mini', 'rtl-sdr'],
    source: 'radio',
    summary:
      'Station names, radio text and clock on FM via RDS, plus the regional de-emphasis setting.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '1005012017197051',
        blurb:
          'RDS only decodes above a certain signal level, so the whip’s length decides which stations show a name.',
      },
      {
        gearSlug: 'accessories',
        productId: '1005006202979809',
        blurb:
          'Sticking the whip to something steel and aiming it is often what pushes a marginal FM station into RDS.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'On the FM broadcast band, many stations send extra data alongside the audio. The ATS Mini can decode this **RDS** information and show it on screen.',
      },
      { type: 'h2', text: 'What RDS shows' },
      {
        type: 'ul',
        items: [
          '**Station name:** the short name the broadcaster transmits.',
          '**Radio text:** a scrolling line, often the current song or programme.',
          '**Programme type:** a genre tag such as News, Pop or Classical.',
          '**Clock:** the radio can set its time from the station’s RDS clock.',
        ],
      },
      {
        type: 'p',
        text: 'You choose which of these to display in the radio’s menu, or show them all.',
      },
      { type: 'h2', text: 'FM de-emphasis (set it for your region)' },
      {
        type: 'p',
        text: 'FM broadcasts boost the treble before transmission, and the receiver has to undo it by the right amount: **50 µs** in Europe and most of the world, **75 µs** in the Americas. Selecting the matching value in the radio’s menu keeps FM audio sounding natural rather than overly bright or dull.',
      },
      { type: 'h2', text: 'In the app' },
      {
        type: 'p',
        text: 'RDS is drawn on the radio’s own screen, so the way to see it in the app is a [screenshot](/guides/screenshots-and-gallery) of the display. The RDS and de-emphasis options live in the radio’s menu, which you can drive from the browser with the Left / OK / Right navigation buttons. Firmware 2.45 added an **Off** choice to that RDS menu and fixed missing, cut-off or mixed-up station names and radio text, so a station name now appears only once all of it has arrived.',
      },
      { type: 'h2', text: 'RDS with an RTL-SDR' },
      {
        type: 'p',
        text: 'In RTL-SDR mode the app decodes RDS itself and shows it in the **RDS** tab of the Output bar: the station name, radio text (with a copy button), programme type, PI code, traffic flags, music or speech, the clock, alternative frequencies and linked stations, plus a quality line. It reads the active VFO when that VFO is in **WFM** and inside the capture, and the capture must be at least 128 kHz wide, so lower the decimation if the tab says it is too narrow. Under **Radio**, **RDS region** chooses Europe (RDS) or the Americas (RBDS), which name programme types differently, or Off; de-emphasis is set there too. See [the workspace guide](/guides/rtl-sdr-workspace-spectrum-vfos) for the basics.',
      },
      {
        type: 'note',
        text: 'RDS only exists on FM. On the shortwave bands, stations are identified from schedules instead; see the [EiBi browser](/guides/eibi-schedule-browser).',
      },
    ],
  },

  {
    slug: 'screenshots-and-gallery',
    title: 'Screenshots & the gallery',
    description:
      'Capture the ATS Mini’s display into your browser, manually or automatically after each change, view a session gallery, and save the images.',
    section: 'capture',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Capture the radio’s screen into the browser, automatically or on demand, with a session gallery you can save from.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005008686189196',
        blurb:
          'Screenshots come down the same USB link — a data cable is the difference between a gallery and nothing.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'The app can grab the radio’s display and show it in the browser, handy for keeping a record of band conditions, settings, or an interesting screen.',
      },
      { type: 'h2', text: 'Taking a screenshot' },
      {
        type: 'p',
        text: 'Press the screenshot button (or the **C** key) and the radio’s current screen appears in the app. Over USB this takes a second or two. Over Bluetooth it is much slower, around half a minute, because of how much data the wireless link can carry.',
      },
      {
        type: 'p',
        text: 'On official firmware **2.41 or newer** the radio sends the picture in a more compact form, half as much data for the same image, so captures finish sooner, most noticeably over Bluetooth. There is nothing to switch on: the app picks the compact form from the firmware version the radio reports.',
      },
      { type: 'h2', text: 'Auto-screenshot' },
      {
        type: 'p',
        text: 'Turn on **Auto screenshot** and the app captures the display after you change a setting, so the on-screen mirror stays in sync without you asking. For a multi-step change, say hopping several bands, it takes a single capture once the radio settles, rather than one per step.',
      },
      {
        type: 'p',
        text: 'With official firmware **2.41 or newer** connected over **USB**, it is already on when the radio connects, because a capture there is quick, and the first screenshot is taken as soon as the radio reports in, without waiting for your first change. Over Bluetooth, or with older firmware, it starts off. Switching it off yourself holds until you disconnect.',
      },
      { type: 'h2', text: 'The gallery' },
      {
        type: 'p',
        text: 'Captured screens collect in a session gallery of thumbnails, each with a timestamp; open any of them to view it full size and save it as an image file. The gallery keeps your most recent shots.',
      },
      { type: 'h2', text: 'A couple of gotchas' },
      {
        type: 'ul',
        items: [
          'A screenshot **won’t work while the radio’s screen is asleep**, so wake it first. See [Power management](/guides/power-battery-sleep).',
          'Over Bluetooth, don’t fire many captures in quick succession; give each one time to finish.',
        ],
      },
      {
        type: 'note',
        text: 'Screenshots are a great way to show exactly what your radio is displaying when you ask for help in a [community](/resources).',
      },
    ],
  },

  {
    slug: 'power-battery-sleep',
    title: 'Power management: battery & sleep',
    description:
      'Read the ATS Mini’s battery level, understand its sleep modes and how they save power, and know why a sleeping screen blocks screenshots.',
    section: 'capture',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Read the battery, use the sleep modes to save power, and know why a sleeping screen blocks screenshots.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005008686189196',
        blurb:
          'Charging and the USB remote share one port, so a single known-good data cable covers both.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'The ATS Mini runs on a small rechargeable battery, and a few settings help it last longer between charges. (If yours drains even while switched off, that is a known hardware quirk of early V3 boards, not a setting; see [receiver versions](/gear/ats-mini-radio).)',
      },
      { type: 'h2', text: 'Battery level' },
      {
        type: 'p',
        text: 'The radio shows its battery state on screen, and the app reports the battery voltage in the [status panel](/guides/reading-the-status-panel). One quirk: while the radio is charging on full, the voltage reading is not shown. The radio indicates charging with its own light instead.',
      },
      { type: 'h2', text: 'Sleep' },
      {
        type: 'p',
        text: 'To save power, the radio can blank its display after a period of inactivity, and you can put it to sleep or wake it from the app (the Sleep on and off controls). Deeper sleep modes switch more off and draw less current, useful when you want the radio to keep running quietly on battery for a long session. On firmware 2.43 and newer this menu entry is called **Sleep Timer**.',
      },
      { type: 'h2', text: 'Off Timer and amplifier class (firmware 2.43 and newer)' },
      {
        type: 'ul',
        items: [
          '**Settings → Off Timer** (2.43+) switches the radio off after 5 to 240 minutes, handy when you fall asleep listening. To start it again, cycle the power switch. From 2.44 a short press on that menu entry switches the radio off at once.',
          '**Settings → Amp Class** (2.48+) picks Class AB, the default, or Class D for the speaker amplifier. Class D draws 10 to 30 mA less depending on volume, but can add noise on weak stations.',
          'The battery reading can be calibrated against a multimeter on the radio’s **Wi-Fi Config** web page (2.47+). Enter the measured voltage, or 0 to go back to the factory calibration. The app shows whatever the radio reports, so a calibrated radio reads true in the status panel too.',
        ],
      },
      {
        type: 'p',
        text: 'There is a reception benefit too. The display and its backlight radiate a small amount of electrical noise into the receiver, so turning the screen off can lower the noise floor and make a weak signal a little easier to hear.',
      },
      { type: 'h2', text: 'Why a sleeping screen matters in the app' },
      {
        type: 'p',
        text: 'When the screen is asleep, the radio is not drawing anything to capture, so [screenshots](/guides/screenshots-and-gallery) will not work until you wake it. The app knows this and avoids trying, so a sleeping radio cannot jam things up.',
      },
      {
        type: 'note',
        text: 'A factory reset (holding the encoder while powering on) is a physical action on the radio itself. It cannot be triggered remotely from the app.',
      },
    ],
  },

  {
    slug: 'propagation-weather',
    title: 'Propagation & weather widgets',
    description:
      'See which HF bands are likely open before you tune: solar conditions, per-band day/night ratings and VHF phenomena, plus local weather, right in the app.',
    section: 'advanced',
    devices: ['ats-mini'],
    source: 'app',
    summary:
      'See which HF bands are likely open before you tune: solar data, band ratings and local weather, in the app.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '1005002061156302',
        blurb:
          'When the widgets show a band opening, an active loop is what turns it into audible signals in a noisy location.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005006546131583',
        blurb:
          'A longwire is the cheap way to make the most of the openings these numbers predict.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Shortwave reception depends on the state of the ionosphere, which changes with the sun. The app’s Propagation panel summarises current conditions so you can pick a band that is likely open before spending time tuning.',
      },
      { type: 'h2', text: 'Solar conditions' },
      {
        type: 'p',
        text: 'The panel shows the headline space-weather numbers: solar flux, the A and K geomagnetic indices, sunspots, X-ray activity, the maximum usable frequency and aurora activity. As a rule of thumb, **high solar flux with a low K index** means good shortwave conditions; a geomagnetic storm (high K) can flatten the bands.',
      },
      { type: 'h2', text: 'Band conditions at a glance' },
      {
        type: 'p',
        text: 'Alongside the raw numbers, the panel rates each HF band for day and night conditions, and flags VHF phenomena such as aurora, Sporadic-E and meteor scatter. It is a quick "where should I listen right now?" summary.',
      },
      { type: 'h2', text: 'Local weather' },
      {
        type: 'p',
        text: 'There is also a local weather widget (temperature, wind, pressure, cloud and so on) for your location, convenient for portable, outdoor listening. It only fetches once you open the panel and share a location.',
      },
      {
        type: 'note',
        text: 'These built-in widgets are a quick summary. For deeper, interactive propagation maps and forecasts, see the propagation tools under [Resources](/resources).',
      },
    ],
  },

  {
    slug: 'keyboard-shortcuts-terminal',
    title: 'Keyboard shortcuts & the terminal',
    description:
      'Operate the whole ATS Mini from the keyboard, and use the terminal log to see what the app is doing and troubleshoot when something misbehaves.',
    section: 'advanced',
    devices: ['ats-mini'],
    source: 'app',
    summary:
      'Drive the radio entirely from the keyboard, and use the terminal log to see what’s happening and troubleshoot.',
    body: [
      {
        type: 'p',
        text: 'Once you are connected, you can drive the whole radio from the keyboard, and watch what the app is doing in a built-in terminal. Both are handy for power users and for troubleshooting.',
      },
      { type: 'h2', text: 'Keyboard shortcuts' },
      {
        type: 'p',
        text: 'The arrow keys tune and change volume; **Enter** is the encoder click; and letter keys cover band, mode, step, bandwidth, AGC, backlight, calibration, sleep, logging and screenshots. Press the help button (or **?**) to see the full key map at any time. Shortcuts are ignored while you are typing in a field, so they will not fire when you are entering a frequency.',
      },
      { type: 'h2', text: 'The terminal' },
      {
        type: 'p',
        text: 'The collapsible terminal logs what the app does: tuning steps, uploads, screenshots, errors, newest at the bottom, with auto-scroll. You can clear it or export it to a text file. When something is not behaving, the terminal usually shows why.',
      },
      {
        type: 'note',
        text: 'A blank status panel, or actions that "time out", almost always mean the radio’s status stream got switched off. Press **T** to turn it back on. See [Reading the status panel](/guides/reading-the-status-panel).',
      },
      {
        type: 'p',
        text: 'These shortcuts are the ATS Mini’s. RTL-SDR mode has its own set (N, W, A for the modes, R to record, S for the scanner and more); press **?** there to see them, or read [keyboard shortcuts in RTL-SDR mode](/guides/rtl-sdr-keyboard-shortcuts).',
      },
    ],
  },

  {
    slug: 'firmware-versions',
    title: 'Firmware versions: what 2.34+ unlocks',
    description:
      'How the app adapts to your ATS Mini’s firmware version, and which features (fast tuning, Bluetooth and newer controls) need firmware 2.34 or later.',
    section: 'reference',
    devices: ['ats-mini'],
    source: 'reference',
    summary:
      'How the app adapts to your firmware, and which features need 2.34+ (fast tune, Bluetooth and more).',
    gear: [
      {
        gearSlug: 'ats-mini-radio',
        productId: '1005010439215966',
        blurb:
          'Every revision from V3 up runs firmware 2.34+ — what V4B adds is hardware, not reception.',
      },
      {
        gearSlug: 'ats-mini-radio',
        productId: '1005010779433985',
        blurb:
          'The V3 is still the cheapest way in and takes the same firmware this page describes.',
      },
      {
        gearSlug: 'accessories',
        productId: '1005008686189196',
        blurb:
          'Flashing happens over the USB-C port and fails silently on a charge-only cable.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'The app reads your radio’s firmware version from its status feed and adapts automatically, so you generally do not have to think about it. This page is for when you want to know why a feature is, or is not, available. It is about the **official firmware** and its version numbers; if you have flashed the Monster fork or H. J. Berndt’s firmware, read [Alternative firmware](/guides/alternative-firmware) instead.',
      },
      { type: 'h2', text: 'What needs firmware 2.34 or newer' },
      {
        type: 'ul',
        items: [
          '**Bluetooth LE** control. Older firmware is USB-only.',
          '**Fast tuning**, landing on a frequency in one step instead of walking the dial. See [Tuning](/guides/tuning-frequency-steps).',
          'The newer theme-editor command set the app uses.',
        ],
      },
      {
        type: 'p',
        text: 'One difference runs the other way, and it is the only place where upgrading takes something away. **The CB band range.** Firmware below 2.34 offers 25–30 MHz on the CB band entry; 2.34 and later narrow it to 25–28 MHz, so upgrading loses the 28–30 MHz top end. Both ranges were measured here on real hardware, 2.33 against 2.38 — and the firmware repository’s own README states it the wrong way round.',
      },
      {
        type: 'p',
        text: 'On firmware 2.34 and later, the USB remote interface is also **off by default**, so you enable it once with **USB Port → Ad hoc**. See [Connecting your ATS Mini](/guides/connecting-usb-bluetooth).',
      },
      { type: 'h2', text: 'What later releases changed (2.41 to 2.48)' },
      {
        type: 'p',
        text: 'After 2.42 the remote protocol the app speaks kept its commands and its status line, so every release up to 2.48 works with the app as it is. What changed, as far as the app is concerned:',
      },
      {
        type: 'ul',
        items: [
          '**2.41** sends [screenshots](/guides/screenshots-and-gallery) as raw bytes, half the data of the older text form, so captures over USB finish in a second or two.',
          '**2.42** gives each [memory slot](/guides/memory-channels) a name of up to 9 characters.',
          '**2.43** tunes SSB on a fixed 28 kHz grid: the status line now reports the grid point plus a **BFO** of up to ±14 kHz, and the app adds the two up as before. The first start after updating from 2.42 or older resets every band’s saved frequency, mode, step, bandwidth and [SSB calibration](/guides/calibration-ssb); memory slots stay. It also made remote control over USB and Bluetooth more reliable, and added VFO A/B slots and an Off Timer in the radio’s own menu.',
          '**2.45** fixed RDS station names and text that came out missing, cut off or mixed, and added an Off choice to the RDS menu. See [RDS & FM extras](/guides/rds).',
          '**2.46** improved seek and scan on radios with custom DSP patches, and keeps mute and squelch across band and mode changes.',
          '**2.47** and **2.48** added **CAT TS-2000** and **FM-DX** to the USB Port, TCP Port and Bluetooth menus, for rig control and FM-DX programs. The app needs **Ad hoc**: in the other two the radio does not answer it. 2.47 also moved the radio’s own web page to **ats-mini.local** and lets you rename the receiver, which changes its Bluetooth name too.',
        ],
      },
      {
        type: 'p',
        text: 'VFO A/B, the Off Timer, encoder acceleration and the Wi-Fi settings live only on the radio and its web page: the remote protocol has no command for them, so the app neither shows nor changes them. That web page has no login until you set one, and the radio’s own Wi-Fi network has no password: see [the warning in the connection guide](/guides/connecting-usb-bluetooth).',
      },
      { type: 'h2', text: 'Older firmware still works' },
      {
        type: 'p',
        text: 'On earlier firmware, USB remote control, tuning, memory, screenshots and the rest all work. The app simply falls back to slower step-by-step tuning and hides the features the firmware cannot do. You lose convenience, not core function. The same goes for the hardware: an older V3S board runs the same 2.34 features as a V4, and the differences between the revisions are covered in [ATS Mini receiver versions](/gear/ats-mini-radio).',
      },
      { type: 'h2', text: 'Firmware that is not the official one' },
      {
        type: 'p',
        text: 'Two alternatives exist, and the app handles both: the **Monster fork**, which builds on the official firmware, and **H. J. Berndt’s** firmware, which is a separate project and does not speak the official protocol at all. You do not have to tell the app which you have — with one exception, where it asks. What changes on screen, and which features survive the switch, is in [Alternative firmware](/guides/alternative-firmware).',
      },
      { type: 'h2', text: 'Keeping firmware up to date' },
      {
        type: 'p',
        text: 'New firmware adds features and fixes. This site has a [firmware installer](/firmware) that writes a release to the radio over USB from the browser: it reads the PSRAM type off the chip, flags an archive built for the other kind of board, and offers to back the current image up first. [Installing firmware](/guides/installing-firmware) walks through it and covers the desktop tools as well.',
      },
      {
        type: 'note',
        text: 'Not sure which version you have? It is shown in the [status panel](/guides/reading-the-status-panel) once you connect.',
      },
    ],
  },

  {
    slug: 'alternative-firmware',
    title: 'Alternative firmware: Monster and Berndt',
    description:
      'Which ATS Mini firmware the app works with, why it sometimes asks you to confirm one, and what changes on screen when you flash the Monster fork or H. J. Berndt’s firmware.',
    section: 'reference',
    devices: ['ats-mini'],
    source: 'reference',
    summary:
      'The three firmwares the app speaks, why it asks before switching to one of them, and what changes when you flash a fork.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005008686189196',
        blurb:
          'Flashing any of these firmwares goes over the USB-C port, and fails silently on a charge-only cable.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Most owners run the official firmware and never need this page. It is for the rest: the app also recognises the **Monster fork** and the separate firmware written by **H. J. Berndt** (hjberndt.de). The three differ enough in how they talk over the cable that the app changes what it shows you — and on one of them it asks your permission first. Here is what it supports, what it asks, and what disappears.',
      },
      { type: 'h2', text: 'The three firmwares' },
      {
        type: 'table',
        columns: ['', 'Official', 'Monster fork', 'Berndt'],
        rows: [
          [
            'What it is',
            'The project firmware, `esp32-si4732/ats-mini`',
            'A fork of the official one, adding features on top of it',
            'A separate project, not a fork — it does not speak the official firmware’s protocol at all',
          ],
          [
            'Recognised on its own',
            'Yes, silently',
            'Yes, silently',
            'No — the app always asks you first',
          ],
          [
            'Status readings',
            'Full',
            'Declared full, with a few extra fields in its status line; never seen on a working radio',
            'None. This firmware sends no status frame',
          ],
          [
            'Controls the app offers',
            'Everything',
            'Everything, plus two faster commands only this fork has',
            'Four, and nothing else',
          ],
          [
            'Tested on a radio here',
            'Yes, two versions',
            'No — see below',
            'Partly',
          ],
        ],
      },
      { type: 'h2', text: 'Do I have to tell the app which firmware I have?' },
      {
        type: 'p',
        text: 'Usually not. Both the official firmware and the Monster fork identify themselves in the status data the radio streams, so the app adopts the right profile the moment a frame parses: no banner, no question, nothing to configure. That was confirmed here on official firmware **2.38** and **2.33**.',
      },
      {
        type: 'p',
        text: 'The Connection panel keeps a guess and a finding visibly apart. It names the firmware only once the identity is actually established; until then it says **Firmware not identified yet**, because before detection settles the active profile is a default rather than a conclusion.',
      },
      {
        type: 'p',
        text: 'Berndt’s firmware is the exception. The app never switches to it by itself — every route to that profile goes through a confirmation you click, or one you already gave for the same radio.',
      },
      { type: 'h2', text: 'Why is the app asking me to confirm, and is it safe to say yes?' },
      {
        type: 'p',
        text: 'If the replies look like Berndt’s, you get a banner headed **This looks like H.J. Berndt firmware** with a **Switch to Berndt firmware** button. In practice the radio tested here showed the **No reply from the radio** banner instead — the radio tested here answered nothing to the app’s probe — so the **Actually, this is Berndt firmware** button on that banner is the route most owners will take. It asks instead of switching because that firmware reuses several of the characters the official one uses, and for most of them what they do **there** has never been established. One of them has been traced all the way through a Berndt build’s own code, and it is the alarming one: the character the app sends for **right** writes raw rotary-encoder steps. A wrong guess would not fail loudly either — this firmware sends no acknowledgement of any kind, and produces nothing at all for input it does not recognise, so nothing comes back to tell you.',
      },
      {
        type: 'p',
        text: 'So yes, it is safe to confirm — confirming makes the app **more** cautious, not less. On the Berndt profile it sends four commands and nothing else, one at a time, and refuses anything that would need a burst of them. The riskier state is the one you are in while the app still thinks it is talking to the official firmware.',
      },
      {
        type: 'note',
        text: 'The question is asked **once per radio**, not once per session or per tab: your answer is remembered for that physical device. Said yes by mistake? **Not this firmware?** in the Connection panel clears the stored choice and re-detects on your next connection.',
      },
      { type: 'h2', text: 'When the app cannot tell' },
      {
        type: 'p',
        text: '**No reply from the radio** means nothing came back at all. The usual cause is the official firmware’s remote interface still being switched off, so the banner points you at **Settings → USB Port → Ad hoc** on the receiver. It deliberately does not read silence as an exotic firmware: telling a stock-firmware owner they are running an obscure German build is the worse mistake of the two. After that verdict the app sends one more harmless pair of characters, `?;`. A radio on firmware 2.47 or newer whose port is set to **CAT TS-2000** answers it like a Kenwood transceiver, and the banner then reads **The radio is in CAT mode** and tells you to switch to Ad hoc.',
      },
      {
        type: 'p',
        text: '**Unrecognised replies from the radio** means something answered and nothing matched. No firmware is selected and none is assumed. The banner shows you the actual lines the radio sent, word for word, so an owner who recognises their own firmware can act on it. Meanwhile everything you send goes out one at a time, about five seconds apart — the slowest pace any supported firmware needs — and the app sends nothing on its own initiative.',
      },
      {
        type: 'p',
        text: 'Both of those banners carry a quiet **Actually, this is Berndt firmware** button for exactly that reader. And if a radio the app already confirmed as official starts producing Berndt-shaped traffic, it asks again rather than switching silently — USB identifies a board revision, not an individual radio, so without that question one answer would follow you onto the next radio of the same revision.',
      },
      { type: 'h2', text: 'Why have some controls disappeared since I flashed a different firmware?' },
      {
        type: 'p',
        text: 'Because on Berndt’s firmware they are not supported, and the app removes them rather than greying them out. On a radio confirmed as Berndt these are **absent from the page**: the memory sidebar, the theme editor, calibration, sleep, the spectrum scanner and the app’s own seek panel. That was checked on a real radio.',
      },
      {
        type: 'p',
        text: 'Absence is the deliberate choice. A greyed-out button would still carry its command mapping into the keyboard handler and every other caller in the app, so a key press could still send a character the button itself refuses. Dropping the control entirely closes the button, its keyboard shortcut and the automation path in one move — which is why the shortcut list in the help panel shrinks to match.',
      },
      {
        type: 'p',
        text: 'The frequency box in the [Tune panel](/guides/tuning-frequency-steps) goes for the same reason: no command that sends this firmware to an absolute frequency has been established, so the app has nothing to send. Readings the firmware never reports show **—** rather than **0**, so an empty field cannot be mistaken for a measurement of zero.',
      },
      { type: 'h2', text: 'Why is this firmware so slow to accept my clicks?' },
      {
        type: 'p',
        text: 'It is the firmware, not the app. Berndt’s console takes about **one command every five seconds**: its own code accepts a command only once the connection has been quiet that long, and a second one sent inside the window is swallowed with no reply and no error. So the app spaces every write out to match.',
      },
      {
        type: 'p',
        text: 'On screen you get a note saying so, and a live countdown — **Next command in 4 s…**. Buttons stay clickable while it runs, because your click is queued rather than lost. At most two commands may wait; a third is refused with a message instead of stacking up. And a change that would need a burst — walking the volume up dozens of steps, or sweeping a spectrum — is refused outright with its cost named, because at five seconds a step it would run for minutes and be indistinguishable from a hang.',
      },
      {
        type: 'note',
        text: 'The five-second figure was read out of the firmware’s own code, and the app leaves itself a small margin on top of it. It is not a stopwatch measurement from a radio, and it is the first number that will change if bench testing shows it can be tightened.',
      },
      { type: 'h2', text: 'I flashed the Monster fork and my radio behaves oddly' },
      {
        type: 'p',
        text: 'Almost certainly the memory variant. The ATS Mini ships with two kinds of PSRAM chip — quad (QSPI) and octal (OSPI) — and Monster publishes only the **octal** build, so a quad board has no published image it can run. What that looks like is not a clean refusal. On the one radio this project has seen Monster run on, **PSRAM failed to initialise**: the radio printed the error over the serial port, never sent a single status frame, and left the app with nothing to control. A quad board running the octal build is the likely explanation, since it is the only build published — but the memory type of that particular board was never established. You can watch it happen either way: that error line appears in the app’s terminal as ordinary received text.',
      },
      {
        type: 'p',
        text: 'The fix is not in this app. Running Monster on a quad-PSRAM board means building the firmware from source with the quad setting enabled.',
      },
      {
        type: 'p',
        text: 'Which is also why this page will not promise you that Monster works. The app carries a full Monster profile — the wider status line, the extra slot-recall and parameter-set commands, 99 writable memory slots — but it was written from the fork’s documentation, and the published binary would not run on the radio available here. **None of it has been exercised against a working Monster radio.** The only Monster output this project has ever captured is an options listing, and it came from that radio with its memory chip already dead.',
      },
      { type: 'h2', text: 'Can I still use my memory slots, the theme editor, the spectrum scanner?' },
      {
        type: 'table',
        columns: ['', 'Official', 'Monster fork', 'Berndt'],
        rows: [
          [
            'Memory slots',
            '99, read and write — round-tripped on a radio here',
            'Declared the same 99 and writable; untested',
            'No. The app can ask the radio to print its memory dump, but it cannot write a slot',
          ],
          ['Theme editor', 'Yes', 'Declared; untested', 'Not offered'],
          [
            'Spectrum scanner',
            'Yes',
            'Declared; untested',
            'Not offered — even a 50-point sweep would run over four minutes at one command per five seconds',
          ],
          [
            'Screen capture',
            'Yes — about four seconds over USB on the radio here',
            'Declared; untested',
            'Yes — it arrives as a raw image, about six seconds on the radio here',
          ],
          [
            'Seek, EiBi tuning',
            'Yes',
            'Declared; untested',
            'Not offered: both need a tuning command this firmware has not been shown to have',
          ],
          [
            'Logbook',
            'Yes',
            'Declared; untested',
            'There, but an entry logged on it carries no frequency, mode or band — only whatever signal fragments the radio happened to send: the logbook fills itself from the status frame, and this firmware sends none',
          ],
        ],
      },
      {
        type: 'p',
        text: 'The Berndt memory line deserves the detail, because it is what owners ask about first. The dump command and the layout of a single row were recovered from the firmware’s own code, instruction by instruction, and the app can decode a row on that basis. But **no Berndt radio has ever printed one.** Every attempt here returned the dump’s header and nothing after it — including after two stations were stored using the radio’s own menu, which is still unexplained. Writing is blocked on top of that: the bulk-upload mode this firmware offers needs timing the app’s five-second pacing cannot meet, and a half-finished upload would leave the radio’s stored memories partly overwritten. So there is no write path, and there will not be one until that is settled on a radio whose contents are expendable.',
      },
      { type: 'h2', text: 'Berndt: the rest of the honest list' },
      {
        type: 'ul',
        items: [
          '**Four controls, and none of them uses the character the official firmware would use**: screen capture, the memory listing, the station listing and a data-output toggle. All four were read out of the firmware’s own code; two of them have also answered on a real radio.',
          '**The two listings arrive as raw text** in the Terminal panel, which starts closed — open it to read the reply.',
          '**The data-output toggle is only ever a button you press.** The app never sends it by itself, because that command switches the radio’s own output stream and a wrong guess would silence the radio.',
          '**Leave the connection speed at 115200.** Berndt’s firmware has no speed setting at all. The radio here answered immediately at 115200 and was both deaf and mute at 9600. The 9600 figure that circulates came from the firmware author’s own documentation, not from a radio. The lower speeds stay in the app’s list because a board wired through a USB-serial bridge chip, rather than the processor’s own USB, could behave differently.',
          '**Bluetooth on Berndt is unproven.** Pairing, the session and disconnecting all work, and the app keeps the Bluetooth answer separate from the USB one so a confirmation cannot leak between transports. But across a whole Bluetooth session not one byte ever came back from the radio, so remote control over Bluetooth on this firmware is not something this page will claim.',
        ],
      },
      {
        type: 'p',
        text: 'On the official firmware, the differences that follow the **version number** rather than the firmware itself — fast tuning, Bluetooth, the CB band range — are in [Firmware versions](/guides/firmware-versions). For the connection itself see [Connecting your ATS Mini](/guides/connecting-usb-bluetooth), and for what the readings mean once you are in, [Reading the status panel](/guides/reading-the-status-panel).',
      },
      {
        type: 'p',
        text: 'Getting any of the three onto a radio is covered separately, because the three are obtained in three quite different ways: [Installing firmware](/guides/installing-firmware) for the official releases and the [installer](/firmware) on this site, [Installing the Monster fork](/guides/installing-monster-firmware) for a project that publishes no releases at all, and [Installing H. J. Berndt’s firmware](/guides/installing-berndt-firmware) for the one that comes as a single image from the author’s own page. Take a backup before any of them — [Firmware backup and recovery](/guides/firmware-backup-recovery).',
      },
    ],
    faqs: [
      {
        q: 'Which firmware does ATS Mini Controller work with?',
        a: 'Three: the official esp32-si4732/ats-mini firmware, the Monster fork, and H. J. Berndt’s separate firmware. The official firmware and the Monster fork are recognised automatically from the status data the radio streams. Berndt’s firmware is never selected without your confirmation.',
      },
      {
        q: 'Do I have to tell the app which firmware my ATS Mini runs?',
        a: 'No. It works it out from what the radio sends. The one exception is Berndt’s firmware, which the app asks about rather than adopting on its own — and it remembers your answer for that radio, so it asks once per radio rather than once per session.',
      },
      {
        q: 'Is it safe to confirm the Berndt firmware prompt?',
        a: 'Yes. Confirming makes the app more cautious: on that profile it sends only four commands, one at a time, and refuses anything that needs a burst of them. It asks first because Berndt reuses some of the official firmware’s characters and what they do there has not been established, and because this firmware never reports back whether a command was accepted.',
      },
      {
        q: 'Why did controls disappear after I flashed different firmware?',
        a: 'Because the app removes controls it cannot support instead of greying them out. On Berndt’s firmware the memory sidebar, theme editor, calibration, sleep, spectrum scanner and seek panel are absent from the page, along with their keyboard shortcuts. The radio’s own buttons still do all of it.',
      },
      {
        q: 'Why does the app wait about five seconds between commands on Berndt firmware?',
        a: 'The firmware accepts roughly one command every five seconds and silently ignores anything sent inside that window, so the app spaces its writes to match and shows a countdown while you wait. It is not a fault in the app or in the connection.',
      },
      {
        q: 'Does the Monster fork run on any ATS Mini?',
        a: 'No. Monster publishes only the octal-PSRAM build, so a quad-PSRAM board has no published image it can run, and the fix there is building the firmware from source with quad PSRAM enabled. On the one radio this project has seen Monster run on, PSRAM failed to initialise: the radio printed the error over the serial port and sent no status data, so remote control did not work.',
      },
      {
        q: 'Can the app save a station to a memory slot on Berndt firmware?',
        a: 'No. There is no write path. The app can ask the radio to print its memory dump and knows the layout of a row from the firmware’s code, but the bulk-upload mode this firmware offers needs timing the app’s pacing cannot meet, and a partial upload would overwrite stored memories.',
      },
      {
        q: 'What baud rate should I use for Berndt firmware?',
        a: '115200, which is the app default. The firmware has no baud setting at all. The radio tested here answered at 115200 and stayed silent at 9600.',
      },
    ],
  },

  {
    slug: 'installing-firmware',
    title: 'Installing firmware on the ATS Mini V3 and V4',
    description:
      'Which firmware build your ATS Mini V3 or V4 needs, how to tell an OSPI board from QSPI, and four ways to write it, starting with the installer on this site.',
    section: 'firmware',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'The three builds, how to tell which one your board needs, the flash addresses, and four ways to write it.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005008686189196',
        blurb:
          'A charge-only lead powers the radio but never shows it to the flasher — and a cable that drops mid-write is the one failure that needs a recovery flash.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Every ATS Mini firmware release ships three archives, and only one of them belongs on your radio. Nothing inside the images says which is which, so picking the right one is the part worth getting right — the writing itself is the easy half. The [firmware installer](/firmware) on this site reads the answer off the chip, and a mismatched archive is refused unless you deliberately override it; this page explains what it is checking, and how to do the same by hand.',
      },
      { type: 'h2', text: 'Three archives, one of them yours' },
      {
        type: 'p',
        text: 'A release publishes an `ospi` archive, a `qspi` archive and a `lilygo-t-embed` archive. Each one expands to a single folder named `ats-mini-v<version>-<variant>` — for example `ats-mini-v2.38-ospi`. **That folder name is the only reliable marker of what is inside.**',
      },
      {
        type: 'p',
        text: 'It has to be, because the images themselves barely differ. The bootloader and the partition table are **byte-identical across all three archives** — confirmed here by hashing them. Only `ats-mini.ino.bin`, the application image, changes, and it changes by roughly 2 kB of PSRAM driver configuration. That is the whole difference between the builds, and it is why a loose `.bin` separated from its folder can never be traced back to the hardware it was meant for.',
      },
      {
        type: 'note',
        text: 'The `lilygo-t-embed` archive is **not** a third PSRAM variant. It is built for the LILYGO T-Embed SI4732, a different receiver. The firmware project’s own warning is that flashing it to an ATS Mini can damage the receiver, so treat that archive as belonging to someone else’s radio.',
      },
      { type: 'h2', text: 'OSPI or QSPI: telling them apart' },
      {
        type: 'p',
        text: 'The two ATS Mini builds differ only in how the ESP32-S3 module’s PSRAM is wired: **octal (OSPI), 8 MB**, or **quad (QSPI), 2 MB**. Same board otherwise, same radio chip, same display, and nothing on the outside tells them apart — the question comes up often enough that the firmware project has a discussion thread titled “OSPI vs QSPI: How can I see what I have?”.',
      },
      {
        type: 'p',
        text: 'The [installer](/firmware) does this in its second step: it reads the PSRAM capacity out of the chip’s eFuse and names the build the board needs. To check by hand, run `esptool flash-id` (`flash_id` on esptool 4.x) and read the `Features:` line. **An 8 MB reading means OSPI, a 2 MB reading means QSPI.** The first direction is the firmware maintainer’s own, from the project’s discussion #174: “Embedded PSRAM 8MB … is only available via OSPI”; the second was checked against a QSPI radio while this page was written — capacity code 2, reported as `Embedded PSRAM 2MB`. Read the **capacity**, never the vendor: the same vendor string (`AP_3v3`) turns up on both an 8 MB and a 2 MB part, so it tells you nothing about which build you need.',
      },
      {
        type: 'p',
        text: 'There is a third check, but only after the fact: on a radio that already boots, **Menu → Settings → About** shows a PSRAM figure, and that figure is non-zero when the running build matches the hardware. Useful for confirming you got it right; no help at all in choosing, since it needs working firmware to read.',
      },
      { type: 'h2', text: 'Installing from this site' },
      {
        type: 'p',
        text: 'The [firmware installer](/firmware) writes to the radio over its USB cable from the browser, with nothing to install. It needs the same browser the controller needs over USB, and a **data-capable USB-C cable** — see [Connecting your ATS Mini](/guides/connecting-usb-bluetooth). Five steps:',
      },
      {
        type: 'ol',
        items: [
          '**Connect over USB.** You pick the radio’s port in the browser’s chooser. If the controller is already connected over USB, that connection is closed and the port handed over.',
          '**Identify the hardware.** The app reads the chip and its PSRAM capacity, and names the build this board needs. This is the step everything else depends on.',
          '**Download the matching release.** One press fetches the newest official build for your board, checks it against the SHA-256 checksum the project publishes and loads it. Older versions and a download by hand are under the same step.',
          '**Load and verify the image.** Already done if you used the button in step 3; otherwise drop the archive in. The app reads the version and variant out of the folder name and compares them with what step 2 found. A mismatch is refused unless you deliberately override it.',
          '**Back up, then write.** Read a copy of the current flash first, choose three-file or merged, accept the risk, write.',
        ],
      },
      {
        type: 'p',
        text: 'The archive is read in the browser and never uploaded anywhere. Bluetooth cannot do any of this: the ESP32-S3’s bootloader is only reachable over the USB serial link, so the radio has to be on a cable.',
      },
      { type: 'h2', text: 'Two things to do once the write finishes' },
      {
        type: 'p',
        text: 'Neither is optional, and skipping the second one looks exactly like a failed flash: the radio works, and the app cannot see it.',
      },
      {
        type: 'ol',
        items: [
          '**Switch the radio off and on.** The installer asks the chip to restart itself when the write completes, but that request travels on a control line the board has to wire up, and not every one does. Where it is not wired the request still succeeds and the radio simply stays on the flasher until you power it off. A dark screen after a write is not a failed write.',
          '**Set USB Port → Ad hoc on the radio again.** From firmware 2.34 the USB remote interface is off by default. A merged write always clears that setting, and a three-file write can. Until you switch it back on the radio ignores the app completely — see [Connecting your ATS Mini](/guides/connecting-usb-bluetooth).',
        ],
      },
      {
        type: 'note',
        text: 'Both of these were seen on a real radio while this page was written, on a board whose reset line is not wired.',
      },
      { type: 'h2', text: 'What goes where' },
      {
        type: 'p',
        text: 'An archive contains a `CHANGELOG.md` and four images. You write **either** the first three at their own addresses **or** the fourth on its own — never both.',
      },
      {
        type: 'table',
        columns: ['File', 'Flash address', 'What it is'],
        rows: [
          ['`ats-mini.ino.bootloader.bin`', '`0x0`', 'The bootloader'],
          ['`ats-mini.ino.partitions.bin`', '`0x8000`', 'The partition table'],
          ['`ats-mini.ino.bin`', '`0x10000`', 'The firmware itself'],
          ['`ats-mini.ino.merged.bin`', '`0x0`', 'The three above combined into one image'],
        ],
      },
      {
        type: 'p',
        text: 'The choice is not only about convenience. The merged image is **8 MB**, and about **6.3 MB of it is padding** — the real payload is around 1.7 MB. Writing it covers the entire flash chip, including the region where the radio keeps its own settings, so **the merged write always resets them**. The three-file write transfers only the payload, roughly 1.7 MB, and leaves everything outside those three regions alone, so **your settings usually survive**.',
      },
      {
        type: 'note',
        text: '“Usually” is the honest word, and it is upstream’s word too: the firmware documentation says the receiver settings **might** be reset in some versions on the three-file route. Treat surviving settings as a bonus rather than a guarantee, and write down anything you would hate to re-enter.',
      },
      { type: 'h2', text: 'Doing it without this site' },
      {
        type: 'p',
        text: 'The firmware project documents three routes of its own, and all three want the same files at the same addresses. Use one of these if you would rather work with the tool the firmware authors use — and the last two if your browser has no Web Serial at all.',
      },
      {
        type: 'dl',
        items: [
          {
            term: 'esptool-js, in a browser',
            desc: 'Espressif’s own web flasher at `espressif.github.io/esptool-js`. Connect, add the files at their addresses, press **Program**, and wait for `Leaving... Hard resetting via RTS pin...` in the log. Windows, macOS and Linux; It needs a browser with Web Serial, as this site does.',
          },
          {
            term: 'Flash Download Tool, on Windows',
            desc: 'Espressif’s desktop tool. Chip Type **ESP32-S3**, WorkMode **Develop**, LoadMode **UART**; add the files, tick the box next to each one, set the COM port, press **START**. It is finished when the log says `is stub and send flash finish`.',
          },
          {
            term: 'esptool.py, on the command line',
            desc: 'One command with `--chip esp32s3` and `--baud 921600`, then the addresses and file names. The firmware documentation gives the exact line for both the three-file and the merged route.',
          },
        ],
      },
      {
        type: 'p',
        text: 'Whichever you use, power the radio off and back on afterwards, then check **Menu → Settings → About** for the version — and for that non-zero PSRAM figure.',
      },
      { type: 'h2', text: 'Before you write anything' },
      {
        type: 'ul',
        items: [
          '**Take a backup.** It is the only way back to the firmware the radio has now, and you can only take one while it still runs. [Firmware backup and recovery](/guides/firmware-backup-recovery) covers it.',
          '**Use a data cable, and keep the radio powered.** An interrupted write is the failure that turns a five-minute job into a recovery job.',
          '**Look for BOOT and RESET buttons on the board** before you start, not after. With them, forcing the radio to listen to a flasher is a two-button sequence; without them it is considerably more awkward.',
          '**Do not flash the T-Embed archive** to an ATS Mini.',
        ],
      },
      {
        type: 'p',
        text: 'What a new version actually changes for you is in [Firmware versions](/guides/firmware-versions) — the 2.34 threshold for Bluetooth and fast tuning, and the CB band range that gets **narrower** when you cross it. If you are considering something other than the official firmware, start at [Alternative firmware](/guides/alternative-firmware).',
      },
    ],
    faqs: [
      {
        q: 'How do I know whether my ATS Mini needs the OSPI or the QSPI firmware?',
        a: 'It depends on the PSRAM on the ESP32-S3 module. An 8 MB reading means the OSPI build and a 2 MB reading means the QSPI build; both directions have been checked against real radios. Read the capacity rather than the vendor, because the same vendor string appears on parts of both sizes. The installer on this site reads the capacity off the chip and tells you which build it points to. By hand, run esptool flash-id, or flash_id on esptool 4.x, and read the Features line. On a radio that already boots, Menu → Settings → About shows a non-zero PSRAM figure when the running build matches the hardware.',
      },
      {
        q: 'Can I tell which firmware variant a .bin file is for?',
        a: 'No. The bootloader and the partition table are byte-identical across all three release archives, and the application image differs by only about 2 kB of PSRAM configuration. The name of the folder inside the release archive, such as ats-mini-v2.38-ospi, is the only reliable marker, which is why a loose .bin separated from that folder cannot be checked against your hardware by any tool.',
      },
      {
        q: 'Will flashing new firmware erase my memory channels and settings?',
        a: 'The merged image always does: it spans the whole flash chip, including the region the radio stores its settings in. The three-file write transfers only the bootloader, partition table and firmware, so the settings usually survive — but the firmware documentation notes they might still be reset in some versions, so treat it as likely rather than certain.',
      },
      {
        q: 'What are the flash addresses for ATS Mini firmware?',
        a: 'The bootloader goes at 0x0, the partition table at 0x8000 and the firmware itself at 0x10000. Official archives also carry boot_app0.bin for 0xe000, which makes the radio start the firmware just written even if an earlier Wi-Fi update left it starting the other app slot; the installer writes it with the three files. The merged image, which contains all three, goes at 0x0 on its own. You write either the three separate files or the merged image, never both.',
      },
      {
        q: 'What is the lilygo-t-embed archive for?',
        a: 'The LILYGO T-Embed SI4732, which is a different receiver rather than a third PSRAM variant of the ATS Mini. The firmware project warns that flashing it to an ATS Mini can damage the receiver, so it should never be used on one.',
      },
      {
        q: 'Do I need to install anything to flash an ATS Mini?',
        a: 'No. The installer on this site and Espressif’s esptool-js both run in the browser over the USB cable, with nothing to install. Desktop alternatives exist — the Flash Download Tool on Windows, and esptool.py on the command line — and they write exactly the same files to exactly the same addresses.',
      },
    ],
  },

  {
    slug: 'firmware-backup-recovery',
    title: 'Firmware backup and recovery',
    description:
      'The radio will not start after a flash: what to do, in order. Then how to take a full backup before you write, how to put one back, and what a failed write actually looks like.',
    section: 'firmware',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Recovery first — getting a radio that will not start back into a state you can flash. Then backups, and restoring one.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005008686189196',
        blurb:
          'Before you blame the firmware: a charge-only lead is the single most common reason a radio stops appearing as a serial port.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'If your radio has stopped starting, work down this page from here. The explanations are further down; the steps come first.',
      },
      { type: 'h2', text: 'The radio will not start after a flash' },
      {
        type: 'p',
        text: 'Start from the least drastic. An ESP32-S3 that cannot run its application still answers a flasher, because the part that talks to the flasher lives in the **chip’s own ROM** and not in the firmware you just wrote. That is why a failed write is almost always recoverable with the same tool that caused it.',
      },
      {
        type: 'ol',
        items: [
          '**Leave it plugged in and switched on, and write again.** A half-finished write leaves incomplete firmware, not a broken chip. If the port is still there, this alone fixes most cases.',
          '**Write a complete image rather than the three files.** Use the merged image at `0x0`, or the backup you took. A complete image replaces everything a partial write may have corrupted, including the bootloader.',
          '**If the computer no longer sees a serial port**, force the radio into recovery mode by hand — the next section — and then write again.',
          '**If the port comes and goes**, that is a reboot loop, and it is the case recovery mode exists for. Do not keep retrying into it; force recovery mode first.',
        ],
      },
      {
        type: 'note',
        text: 'Do not start a second write on top of a first one that reported success. If the tool says the firmware was written and only the automatic restart failed, the image is already in place — switch the radio off and on by hand instead.',
      },
      { type: 'h2', text: 'Forcing recovery mode by hand' },
      {
        type: 'p',
        text: 'Look at the board first. Some ATS Mini boards have **BOOT and RESET** buttons soldered on, some have only **BOOT**, and some have neither. Which of the sequences below applies to you depends on that.',
      },
      {
        type: 'p',
        text: '**With both buttons:** power the receiver on, connect it over USB, press and hold **BOOT**, press **RESET**, release **BOOT**.',
      },
      {
        type: 'p',
        text: '**With BOOT only:** connect it over USB, press and hold **BOOT**, power the receiver on, release **BOOT**.',
      },
      {
        type: 'p',
        text: '**With no BOOT button:** if the pads are there, bridging them briefly does the same job the button would. If there are no pads at all, the firmware project’s own answer is to short the ESP32-S3’s pin 27 (`GPIO0`) to ground to imitate the press. Either way you are opening the case and touching the board while it is powered, which is not a step to take casually — but it is the documented way in.',
      },
      {
        type: 'p',
        text: 'In recovery mode the radio does nothing of its own: it is not running its firmware at that point, so a blank or frozen display is not a failure. What matters is the computer — it should show a serial port, and the flasher should connect to it as usual.',
      },
      { type: 'h2', text: 'What BOOT and RESET actually do' },
      {
        type: 'p',
        text: 'RESET restarts the processor. BOOT, held down at the moment it restarts, tells the processor to start the ROM’s download mode instead of the firmware in flash. Neither button repairs anything. What they give you is a **guarantee** that the chip is listening to the flasher rather than trying to run a broken image.',
      },
      {
        type: 'p',
        text: 'That guarantee is the reason a board without those buttons is riskier to flash. Without them you depend on the flashing tool talking the chip into download mode over the USB link itself, which works while the chip is behaving. When it is not — an image that crashes before USB is ready, or a reboot loop that keeps dropping the port — there is no button to fall back on, and you are down to shorting a pin inside the case. It is worth knowing which kind of board you own **before** you flash it, not while you are trying to rescue it.',
      },
      { type: 'h2', text: 'Taking a backup before you write' },
      {
        type: 'p',
        text: 'A backup here means a byte-for-byte copy of the radio’s whole **8 MB** flash: bootloader, partition table, firmware, and everything the radio has stored in between. It is a complete image, which is what makes it a complete way back.',
      },
      {
        type: 'p',
        text: 'In the [firmware installer](/firmware) it is the first half of step 5, **Read a backup of the current firmware first**, and it is on by default. Reading all 8 MB takes a few minutes; when it finishes you get a file to download. Save it somewhere you will find it again — the file name carries the date, and a backup you cannot locate is not a backup.',
      },
      {
        type: 'p',
        text: 'By hand, `esptool.py` reads the same thing with `read_flash 0x0 ALL` at `--baud 921600`. The firmware project documents the exact command.',
      },
      {
        type: 'note',
        text: 'You can only take a backup while the radio still works. After a bad flash there is nothing left worth copying. This is the one step in the whole process that cannot be done later.',
      },
      { type: 'h2', text: 'Restoring a backup' },
      {
        type: 'p',
        text: 'A backup is a complete image, so it goes to `0x0`, exactly like a merged release image. There is no separate restore procedure and no special tool.',
      },
      {
        type: 'p',
        text: 'In the [installer](/firmware), tick **I have a raw .bin image rather than a release archive** in step 4 and load the file. The app reads the image’s own header, recognises a complete image and offers `0x0`. It cannot check a bare `.bin` against your hardware — there is no variant marker in one — so it asks you to confirm you want to write it anyway. Your own backup off this radio is the clearest case there is for saying yes.',
      },
      {
        type: 'p',
        text: 'By hand, it is `write_flash` at `0x0` with the backup file, and the firmware project documents that command too.',
      },
      { type: 'h2', text: 'What a failed write looks like' },
      {
        type: 'p',
        text: 'It looks like a progress bar that stops, and an error. It does not look like an explosion, and the radio does not tell you anything — nothing on the radio knows a write was half-finished. The three outcomes the installer separates are worth knowing apart, because they call for opposite responses:',
      },
      {
        type: 'dl',
        items: [
          {
            term: 'The write did not finish',
            desc: 'The radio may not start until something is flashed successfully, but it is still connected and still listening. Write again, or write your backup. This is the ordinary bad case and it is recoverable.',
          },
          {
            term: 'Written, but the restart failed',
            desc: 'The firmware is already in place. Only the automatic reboot failed. Switch the radio off and on by hand. **Do not flash it a second time.**',
          },
          {
            term: 'The backup failed',
            desc: 'Nothing was written at all. The radio is exactly as it was before you started, so there is nothing to recover — just start again.',
          },
        ],
      },
      { type: 'h2', text: 'When it is not the firmware' },
      {
        type: 'p',
        text: 'Several failures that feel like a dead radio are not. Before assuming the worst:',
      },
      {
        type: 'ul',
        items: [
          '**A charge-only USB cable** powers the radio and shows nothing to the computer. It is the most common cause of “the port disappeared”.',
          '**A USB hub** between the radio and the computer. Try a port on the machine itself, especially if the connection works at the slow rate but will not speed up for the transfer.',
          '**The wrong port.** If a tool reports that the board is not an ESP32-S3, you have picked some other USB serial device — the radio is fine.',
          '**A sleeping or switched-off radio** answers nothing. Wake it before you connect.',
          '**The chip answers but its flash memory does not.** That one is not a cable problem, and changing cables will not help; it points at the radio’s own board.',
        ],
      },
      {
        type: 'p',
        text: 'When the radio is running again, [Installing firmware](/guides/installing-firmware) covers the variants, the addresses and the choice between a three-file and a merged write, and the [installer](/firmware) does the identification for you.',
      },
    ],
    faqs: [
      {
        q: 'My ATS Mini will not start after flashing — is it bricked?',
        a: 'Almost certainly not. The part of the chip that talks to a flasher lives in the ESP32-S3’s own ROM, not in the firmware that was just written, so a radio that cannot run its firmware can still be written to. Try writing again, and write a complete image — the merged file or your backup — rather than the three separate files.',
      },
      {
        q: 'How do I put an ATS Mini into recovery mode?',
        a: 'If the board has both buttons: power it on, connect it over USB, press and hold BOOT, press RESET, then release BOOT. If it has only BOOT: connect it over USB, press and hold BOOT, power it on, then release BOOT. The screen stays dark in recovery mode, which is normal — the radio is not running its own firmware at that point.',
      },
      {
        q: 'What if my ATS Mini board has no BOOT button?',
        a: 'The firmware project’s documented answer is to short the ESP32-S3’s pin 27, which is GPIO0, to ground to imitate the button press. That needs the case open. It is also why a board without those buttons is riskier to flash: you lose the guaranteed way of making the chip listen to a flasher.',
      },
      {
        q: 'How large is an ATS Mini firmware backup?',
        a: '8 MB, because it is a byte-for-byte copy of the entire flash chip rather than just the firmware. Reading it takes a few minutes over USB.',
      },
      {
        q: 'Can I restore a backup with the installer on this site?',
        a: 'Yes. A backup is a complete image, so it is loaded through the raw .bin option in step 4 and written at 0x0. The app reads the image’s header to work that out. It cannot verify a bare .bin against your hardware, because a loose image carries no variant marker, so it asks you to confirm before writing.',
      },
    ],
  },

  {
    slug: 'installing-monster-firmware',
    title: 'Installing the Monster fork',
    description:
      'The Monster fork of the ATS Mini firmware publishes no releases, but prebuilt binaries do exist — in a folder its README never mentions. What is there, what it runs on, and how to write it.',
    section: 'firmware',
    devices: ['ats-mini'],
    source: 'reference',
    summary:
      'No releases, but three prebuilt images committed into the repository. Where they are, what they run on, and what this app can do with them.',
    body: [
      {
        type: 'p',
        text: 'The Monster fork (`Ho52198/ats-mini-monster`) builds on the official firmware and carries the same MIT licence as its parent. What the app does once it is running — the wider status line, the extra commands, and the large caveat attached to all of it — is in [Alternative firmware](/guides/alternative-firmware). This page is about getting it onto a radio, which is the awkward part.',
      },
      { type: 'h2', text: 'No releases, but there are binaries' },
      {
        type: 'p',
        text: 'The repository publishes **no tagged releases and no tags at all**. There is nothing on a releases page to download, and nothing for the [installer](/firmware)’s release list to find — that list reads the official firmware project only.',
      },
      {
        type: 'p',
        text: 'Prebuilt images exist anyway. Three of them are committed straight into the repository, in a `flash/` folder on the default branch: `ats-mini.ino.bootloader.bin`, `ats-mini.ino.partitions.bin` and `ats-mini.ino.bin`. Those are the same three files an official release archive contains, minus the merged image and minus the changelog. The README does not mention the folder, which is presumably why most people conclude there is nothing to download.',
      },
      {
        type: 'p',
        text: 'A small `manifest-full.json` sits beside them and records the flash addresses — `0x0`, `0x8000` and `0x10000`, the same layout as the official firmware — and the build’s name. **Read that file before you flash anything**: it is the only place the fork states which upstream version it was built from. It read `2.33+monster` when this was written, so the baseline is an older official release rather than the newest one.',
      },
      {
        type: 'p',
        text: 'An `index.html` web-installer page sits in the same folder, but GitHub Pages is not switched on for the repository, so it is not live anywhere. It is a file you would have to serve yourself, not a link you can open.',
      },
      { type: 'h2', text: 'One build, and it is the octal one' },
      {
        type: 'p',
        text: 'There is a single set of binaries and it is built for **octal PSRAM**. Running it on the wrong board is not a clean refusal. On the one radio this project has seen it run on, **PSRAM failed to initialise**: the radio printed the error over the serial port, never sent a status frame, and left the app with nothing to control — the detail is in [Alternative firmware](/guides/alternative-firmware). So check which board you have first: [Installing firmware](/guides/installing-firmware) explains how, and the [installer](/firmware) will read it off the chip for you in a few seconds.',
      },
      {
        type: 'p',
        text: 'The fork’s build configuration does carry both PSRAM profiles, `esp32s3-ospi` and `esp32s3-qspi`, and its README documents the one-line `arduino-cli compile --profile` invocation for each. A quad build is therefore a compile away — but only a compile, since nobody has published one.',
      },
      { type: 'h2', text: 'What this site’s installer can do with it' },
      {
        type: 'p',
        text: 'Not the whole job. The installer reads the variant out of a release archive’s folder name, and there is no archive here at all, so there is nothing to check your hardware against. That leaves the raw `.bin` route, which takes **one file at a time** and works out where it belongs from the image’s own header:',
      },
      {
        type: 'ul',
        items: [
          '`ats-mini.ino.bin` **loads.** It is an application image, so the app offers it at `0x10000` — which is the correct address for it.',
          '`ats-mini.ino.bootloader.bin` and `ats-mini.ino.partitions.bin` are both **refused**. Neither is a complete image or a standalone application image, so no flash address can be read out of either, and the app will not guess one.',
          'There is **no merged image**, so there is no single file that installs the lot.',
        ],
      },
      {
        type: 'p',
        text: 'What that adds up to: the installer can write the fork’s application over a radio that already runs official firmware, with the override ticked and no variant check behind it. That assumes the bootloader and partition table already on the radio match the ones this build expects — a fair assumption given the manifest lists the same three addresses as the official firmware, but an assumption. A complete install of all three files needs one of the manual routes in [Installing firmware](/guides/installing-firmware).',
      },
      { type: 'h2', text: 'Before you flash it' },
      {
        type: 'ul',
        items: [
          '**Back up first**, and mean it. There is no Monster release to roll back to, so the copy you take now is the only route back to the firmware you have — [Firmware backup and recovery](/guides/firmware-backup-recovery).',
          '**Confirm your PSRAM type.** This binary on a board it was not built for gives you a radio that starts and then cannot do anything, which looks alarming and is entirely avoidable.',
          '**Read the manifest** for the upstream version the build is based on, so you know what you are giving up relative to the official firmware.',
        ],
      },
      {
        type: 'p',
        text: 'One honest caveat about what happens next: the app carries a full Monster profile, but it was written from the fork’s documentation rather than from a working radio, and none of it has been exercised against one. [Alternative firmware](/guides/alternative-firmware) sets out exactly which parts are declared and which are tested.',
      },
    ],
    faqs: [
      {
        q: 'Where do I download the ATS Mini Monster firmware?',
        a: 'There are no tagged releases, so there is nothing on a releases page. Three prebuilt images are committed into the repository itself, in a flash/ folder on the default branch, alongside a manifest that records the flash addresses and the build name. The README does not mention the folder.',
      },
      {
        q: 'Does the Monster fork run on a quad-PSRAM ATS Mini?',
        a: 'The published binary is built for octal PSRAM. On the one radio this project has seen it run on, PSRAM failed to initialise: the radio printed the error over the serial port and sent no status data, so remote control did not work. The fork’s build configuration does include a quad profile, so a working build can be compiled from source, but nobody has published one.',
      },
      {
        q: 'Can I install the Monster fork with the installer on this site?',
        a: 'Only partly. There is no release archive, so the installer cannot check anything against your hardware, and its raw image route takes one file at a time. The application image loads and is offered at 0x10000; the bootloader and partition table are refused because no flash address can be read out of them. A complete install of all three files needs a desktop flashing tool.',
      },
    ],
  },

  {
    slug: 'installing-berndt-firmware',
    title: 'Installing H. J. Berndt’s firmware',
    description:
      'Where this firmware comes from, what you actually download, why one binary covers both PSRAM types, what stops working in this app once it runs, and how to get back to the official firmware.',
    section: 'firmware',
    devices: ['ats-mini'],
    source: 'reference',
    summary:
      'A separate project rather than a fork: what you download, how it is written, and the way back.',
    body: [
      {
        type: 'p',
        text: 'H. J. Berndt’s firmware (hjberndt.de) runs on the same hardware as the official firmware and shares almost nothing else with it. It is a **separate project, not a fork**, with its own console, its own command set and no status frame at all — which is why most of this app goes quiet on it. What survives the switch is set out in [Alternative firmware](/guides/alternative-firmware). This page is about getting it on, and off.',
      },
      { type: 'h2', text: 'What you download' },
      {
        type: 'p',
        text: 'The firmware lives on the author’s own page rather than on GitHub, as two downloads: a build **with** Bluetooth LE and one **without**. Each is a ZIP holding a single `.bin`, and that is all — no changelog, no version file, no separate images.',
      },
      {
        type: 'p',
        text: 'That single file is a **complete image**: bootloader at `0x0`, partition table at `0x8000` and the firmware at `0x10000`, all in one, exactly the way the official firmware’s merged file is laid out. Reading one here confirms it. So it is written as one file at `0x0` and there is no three-file alternative. Because it starts at `0x0` it also covers the small area the official firmware keeps its settings in, so those do not survive the switch. It is a much smaller file than the official merged image — about three-quarters of a megabyte against 8 MB — because it carries no padding, so the write is quick.',
      },
      {
        type: 'p',
        text: 'One binary covers **both PSRAM types**. The author’s own notes say the build is deliberately kept to a single binary with no OSPI/QSPI distinction, and describes trimming memory to keep it that way. The variant question that dominates official firmware installs simply does not arise here — which also means there is nothing to check, and nothing that can be checked wrong.',
      },
      {
        type: 'note',
        text: 'The author describes his page as a devlog rather than a manual, and says the firmware keeps changing. There are no version numbers to compare and no release notes: what you get is what the file held on the day you downloaded it. Keep the ZIP you flashed if you want to be able to return to it.',
      },
      { type: 'h2', text: 'What it was written for' },
      {
        type: 'p',
        text: 'Worth reading before you decide. The author develops and tests on **ATS-Mini V1/V3** hardware with his own modifications — a wire link for the RTTY/CW decoder, and an I2S microphone for the newer decoders — and states plainly that a V4 has never been available to him, so he makes no claims about that revision. The firmware targets the open V1 hardware and boards compatible with it.',
      },
      {
        type: 'p',
        text: 'The Bluetooth build carries an extra warning from its own author: very little memory headroom without PSRAM, a ring buffer of only 2000 characters, no I2S alongside it, and a note that it will probably not be developed further — he describes it as a stopgap for radios with failing rotary encoders. That matches what this project found from the other end: across an entire Bluetooth session with the radio here, not one byte ever came back.',
      },
      { type: 'h2', text: 'Writing it' },
      {
        type: 'p',
        text: 'The write itself is unremarkable: one complete image at `0x0`, so any of the tools in [Installing firmware](/guides/installing-firmware) will do it, and so will the [installer](/firmware) on this site.',
      },
      {
        type: 'ol',
        items: [
          'Unpack the ZIP so you have the `.bin` on its own.',
          'In the installer, run steps 1 and 2 as usual — the chip reading is still worth having even though the firmware has no variants.',
          'In step 4, tick **I have a raw .bin image rather than a release archive** and load the file. The app reads its header, recognises a complete image and offers `0x0`.',
          'Confirm the override. A bare `.bin` carries no variant marker, so nothing can be verified against your hardware; here that costs you less than usual, because this firmware has no variant to get wrong.',
          'Back up first in step 5, then write.',
        ],
      },
      {
        type: 'note',
        text: 'The backup matters more here than anywhere else on this site. This firmware has no releases to fall back on and no version numbers to go back to, so a copy of what the radio had before you started is your only reliable way back.',
      },
      { type: 'h2', text: 'Most of this app goes quiet' },
      {
        type: 'p',
        text: 'This firmware sends **no status frame**, so the readings that fill the status panel, the logbook and the band display have nothing to fill them, and unreported values show as **—** rather than a misleading zero. The app also removes the controls it cannot support instead of greying them out: on a radio confirmed as Berndt, the memory sidebar, the theme editor, calibration, sleep, the spectrum scanner and the seek panel are absent from the page, along with their keyboard shortcuts. And it accepts roughly **one command every five seconds**, so the app paces itself to match and shows you a countdown.',
      },
      {
        type: 'p',
        text: 'The app never adopts this profile by itself — it asks, once per radio, and remembers your answer for that device. Why it asks, and what it sends once you say yes, is in [Alternative firmware](/guides/alternative-firmware).',
      },
      { type: 'h2', text: 'Going back to the official firmware' },
      {
        type: 'p',
        text: 'Nothing about this firmware makes the return trip harder. It is an ordinary ESP32-S3 flash write in the other direction.',
      },
      {
        type: 'ol',
        items: [
          '**Write the backup you took** — a complete image at `0x0`, the same way it came off. [Firmware backup and recovery](/guides/firmware-backup-recovery) covers it.',
          '**Or install an official release from scratch** with the [installer](/firmware) or one of the routes in [Installing firmware](/guides/installing-firmware). This time the variant matters again, so let step 2 read your board.',
          '**Clear the app’s stored answer.** **Not this firmware?** in the Connection panel forgets the confirmation you gave for that radio, so detection starts from scratch on your next connection.',
        ],
      },
      {
        type: 'p',
        text: 'Once you are back on the official firmware, [Firmware versions](/guides/firmware-versions) covers what the version number on it actually buys you.',
      },
    ],
    faqs: [
      {
        q: 'Where do I get H. J. Berndt’s ATS Mini firmware?',
        a: 'From the author’s own page at hjberndt.de rather than from GitHub. There are two downloads, one build with Bluetooth LE and one without, and each is a ZIP containing a single .bin file. The page is a devlog rather than a manual, and there are no version numbers or release notes.',
      },
      {
        q: 'Does Berndt’s firmware need the OSPI or the QSPI build?',
        a: 'Neither. There is only one binary and it covers both PSRAM types. The author states that the build is deliberately kept to a single file with no OSPI/QSPI distinction, so the variant question that applies to the official firmware does not arise.',
      },
      {
        q: 'How is Berndt’s firmware flashed?',
        a: 'As one complete image at address 0x0. The single .bin inside the ZIP contains the bootloader, the partition table and the firmware together, laid out like the official firmware’s merged file, so there is no three-file option. Any ESP32-S3 flashing tool will write it, including the installer on this site through its raw image option.',
      },
      {
        q: 'How do I go back to the official firmware after flashing Berndt’s?',
        a: 'Write the backup you took before flashing, at 0x0, or install an official release from scratch — which means picking the right OSPI or QSPI build for your board again. Then clear the app’s stored firmware answer with “Not this firmware?” in the Connection panel so it re-detects on the next connection.',
      },
    ],
  },

  {
    slug: 'best-antenna-for-ats-mini',
    title: 'Best antenna for the ATS Mini',
    description:
      'Which antenna to buy for the ATS Mini, by situation: apartment listening, portable travel, balcony DX or a garden longwire — with picks from the gear catalogue and the one upgrade that costs almost nothing.',
    section: 'buying',
    devices: ['ats-mini'],
    source: 'buying',
    summary:
      'The right antenna for your situation — indoor, travel, balcony or garden — and why a counterpoise wire beats most of them per dollar.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '1005012053026120',
        blurb:
          'The cheapest pick on this page and the one to add whatever else you buy — a clip-on ground wire lifts shortwave signal and SNR more than extra whip length does.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005007841833372',
        blurb:
          'The indoor pick: a passive loop is quiet and directional, so you can rotate the noise from chargers and routers into a null.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005006546131583',
        blurb:
          'The outdoor pick: an end-fed random wire through a 9:1 transformer is the classic cheap step up for shortwave.',
      },
      {
        gearSlug: 'antennas',
        productId: '32808085878',
        blurb:
          'The travel pick — a retractable wire that packs flat and clips onto the extended whip with its alligator clip.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'The stock telescopic whip is genuinely fine for FM and a strong local AM station. On shortwave it is fighting physics: a quarter wavelength at 6 MHz is about twelve metres, so a 60 cm whip is a tiny capacitive stub. The good news is that the ATS Mini is designed around exactly that — its antenna input is deliberately **high-impedance**, tuned for a short whip rather than a 50-ohm coax feed — and that the best upgrades are cheap. This page matches an antenna to your situation; every pick is covered in detail, with links to listings, in the [antenna catalogue](/gear/antennas).',
      },
      { type: 'h2', text: 'The short answer, by situation' },
      {
        type: 'table',
        columns: ['Your situation', 'Best pick', 'Why'],
        rows: [
          [
            'Apartment or indoor listening, MW + SW, electrical noise around',
            '[YouLoop passive loop](/gear/antennas) + a counterpoise wire',
            'A passive loop is quiet and directional: rotate it to null out the noise from chargers and routers. It cannot overload the radio, and it needs no power.',
          ],
          [
            'Portable travel — pocket kit, listening from a park or hotel',
            '[Reel wire antenna](/gear/antennas) clipped to the whip + a counterpoise',
            'A retractable wire packs flat and clips onto the extended whip for a quick boost. Use its alligator clip, not the 3.5 mm plug — that jack on the radio is audio out.',
          ],
          [
            'Serious SW DX on a budget, with a garden or yard',
            '[9:1 unun + longwire](/gear/antennas)',
            'An end-fed random wire through a 9:1 matching transformer is the classic cheap outdoor upgrade — quieter and stronger than any whip. Keep the wire modest; long wires overload this radio.',
          ],
          [
            'Balcony or rooftop, no room for wire',
            '[MLA-30+ active loop](/gear/antennas)',
            'An active receive loop cuts urban electrical noise the way loops do and fits a railing. It needs USB power via its bias-tee and really wants outdoor mounting.',
          ],
          [
            'Very tight space, LW/MW/SW, quiet surroundings',
            '[Mini Whip active antenna](/gear/antennas)',
            'The classic E-field probe punches far above its size, but it amplifies local noise too — it is happiest away from household electronics, with power fed up the coax.',
          ],
          [
            'Mostly better FM (and strong MW)',
            '[Longer telescopic whip](/gear/antennas)',
            'Near 100 MHz a longer whip approaches a resonant quarter-wave, so extra length genuinely pays off on FM. On shortwave it helps far less than a counterpoise.',
          ],
          [
            'CB (27 MHz) and the upper shortwave bands, outdoors',
            '[27 MHz CB antenna](/gear/antennas)',
            'A resonant 11-metre element, not a broadband antenna — but as a bigger outdoor whip it hears the upper SW bands better than the stock one.',
          ],
          [
            'Spending as little as possible',
            '[Counterpoise / ground wire](/gear/antennas)',
            'A few metres of clip-on wire to the radio’s ground lifts shortwave signal and SNR more than extra whip length will — the highest-value upgrade on this page.',
          ],
        ],
      },
      { type: 'h2', text: 'How to choose: three questions' },
      {
        type: 'ol',
        items: [
          '**Where do you listen?** Indoors, local electrical noise — not signal strength — is usually what limits you, and quiet, directional antennas (loops) win. Outdoors, sheer capture area wins, and wire beats everything per dollar.',
          '**Which bands?** FM rewards a longer whip. Mediumwave and the low SW bands reward a loop or a ground reference. The whole of shortwave rewards outdoor wire or an active antenna.',
          '**How much space and effort?** A counterpoise is zero effort. A loop hangs on a curtain rail. A longwire needs somewhere to string it and a moment of weatherproofing.',
        ],
      },
      { type: 'h2', text: 'Whip vs wire vs loop vs active' },
      {
        type: 'p',
        text: 'A **whip** is convenient and self-contained; on FM it can be genuinely good, on shortwave it is always a compromise. A **wire** has the most capture area for the money and, outdoors and away from the house, the lowest noise — through a 9:1 transformer it is the classic step up. A **passive loop** trades raw signal for quietness and directionality, which is exactly the trade you want indoors. An **active antenna** (Mini Whip, active whip, MLA-30+) adds an amplifier behind a small element: more signal from a tight space, but also more risk — all of them need DC power fed up the coax, and all of them can overload the SI4732’s modest front end and throw ghost signals across the bands. If that happens, the radio’s own [attenuator and AGC](/guides/gain-agc-attenuator) are the first thing to reach for.',
      },
      { type: 'h2', text: 'The counterpoise: the upgrade that is almost free' },
      {
        type: 'p',
        text: 'The whip works against a ground reference, and on a pocket radio that reference is normally **your hand and body**. That is why the radio often sounds worse sitting in a stand than it does held. Clip a few metres of ordinary insulated wire to the radio’s ground and let it trail on the floor: signal and SNR on the low bands climb further than any amount of extra whip length. The ground is the outer metal of the SMA socket the whip screws into, or the knurled nut at the whip’s base; a double-ended crocodile lead holds on there. Not the whip’s rod: wire on the rod makes the antenna longer, which is a different trick. Leave the far end loose and connected to nothing. Whatever main antenna you choose from the table, add the counterpoise too.',
      },
      { type: 'h2', text: 'Mind the connector' },
      {
        type: 'p',
        text: 'The radio’s jack is **SMA female**, so anything that screws on must end in an **SMA male** — the connector with the small centre pin. Watch out for RP-SMA, which looks identical but has the pin and socket reversed and will not mate. Antennas ending in BNC, PL-259 or TV plugs need a single adapter; the [adapters guide](/gear/adapters) covers which one and how to avoid the classic mistakes.',
      },
      {
        type: 'note',
        text: 'Unplug an external antenna in a storm and when you are not listening. A static discharge through the jack can quietly deafen a portable’s front end. To check what a new antenna is actually doing, watch RSSI and especially SNR in the [status panel](/guides/reading-the-status-panel), or sweep a band with the [spectrum scanner](/guides/spectrum-scanner) before and after.',
      },
    ],
    faqs: [
      {
        q: 'What is the best antenna for the ATS Mini overall?',
        a: 'There is no single best one — it depends on where you listen. Indoors in a noisy flat, a passive loop like the YouLoop plus a counterpoise wire is the strongest combination. With outdoor space, an end-fed longwire through a 9:1 transformer beats everything for the money. If you only want better FM, a longer telescopic whip is enough.',
      },
      {
        q: 'Do I need an amplified (active) antenna?',
        a: 'Only if space rules out wire and a loop. Active antennas like the Mini Whip or MLA-30+ pull strong signal from a small element, but they need DC power fed up the coax and can overload the ATS Mini’s front end, producing ghost signals. Try a counterpoise and a passive loop first; they are cheaper and cannot overload anything.',
      },
      {
        q: 'Can I plug an antenna into the 3.5 mm jack?',
        a: 'No. The 3.5 mm jack on the ATS Mini is the headphone (audio) output, not an antenna input. External antennas connect to the SMA jack, and wire antennas such as the reel type attach with their alligator clip to the whip.',
      },
      {
        q: 'Why does the radio sound better in my hand than in a stand?',
        a: 'The whip uses your body as its ground reference, so holding the radio effectively enlarges the antenna. A counterpoise wire clipped to the radio’s ground restores (and usually beats) that effect when the radio sits in a stand.',
      },
      {
        q: 'What connector does the ATS Mini antenna jack use?',
        a: 'An SMA female jack, so an antenna or adapter must end in an SMA male plug — the one with a small centre pin. RP-SMA looks the same but has the pin and socket swapped and will not mate.',
      },
    ],
  },

  {
    slug: 'ats-mini-starter-kit',
    title: 'ATS Mini starter kit: everything you need',
    description:
      'The complete ATS Mini starter kit, item by item: the radio, a data-capable USB-C cable, an antenna and counterpoise, earphones — what each part is for, what it roughly costs, and what can wait.',
    section: 'buying',
    devices: ['ats-mini'],
    source: 'buying',
    summary:
      'The radio plus four cheap items make a complete kit — what each is for, the rough total, and which extras can wait.',
    gear: [
      {
        gearSlug: 'ats-mini-radio',
        productId: '1005010439215966',
        blurb:
          'Item one: the current revision, and the version most listings sell. No solder mod needed for on-device CW/RTTY decoding.',
      },
      {
        gearSlug: 'accessories',
        productId: '1005008686189196',
        blurb:
          'Item two, and the one people skip: a known-good data cable. A charge-only lead is the usual reason the app never sees the radio.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005012053026120',
        blurb:
          'A few metres of clip-on wire — the cheapest thing in the kit and, per dollar, the most effective.',
      },
      {
        gearSlug: 'accessories',
        productId: '1005006995780652',
        blurb:
          'Earphones to hear into the noise with, driven by the proper headphone amplifier behind the radio’s 3.5 mm jack.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'The ATS Mini needs surprisingly little around it. The radio, one correct cable, a small antenna upgrade and a decent pair of earphones make a complete shortwave station that fits in a jacket pocket. This page is the checklist; every item comes from the hand-picked [gear catalogue](/gear), where each one has its own write-up and listing link.',
      },
      { type: 'h2', text: 'The essential kit' },
      {
        type: 'dl',
        items: [
          {
            term: '1. The radio',
            desc: 'Buy the current **V4** revision, or the older **V3S** to save money — both run the same firmware and work identically with this app. Avoid a plain V3 (early boards drain the battery when off) and treat any "V5" listing as fake. Details in [receiver versions](/gear/ats-mini-radio) and the [version comparison](/guides/ats-mini-versions-compared).',
          },
          {
            term: '2. A data-capable USB-C cable',
            desc: 'The single most common snag. The radio charges, flashes firmware and runs this site’s USB remote over one USB-C port, and many bundled or cheap cables carry **power only**. A known-good short [data cable](/gear/accessories) removes the guesswork. If the app will not connect, suspect the cable before the radio.',
          },
          {
            term: '3. An antenna beyond the stock whip',
            desc: 'The bundled whip covers FM well; shortwave wants more. Start with a longer [telescopic whip](/gear/antennas) or a clip-on [reel wire](/gear/antennas) for the field. The [antenna guide](/guides/best-antenna-for-ats-mini) matches a pick to your situation.',
          },
          {
            term: '4. A counterpoise wire',
            desc: 'A few metres of clip-on [ground wire](/gear/antennas) — the cheapest item in the kit and, per dollar, the most effective. Clipped to the radio’s ground, the outer metal of the antenna socket, it lifts shortwave signal and SNR more than extra whip length does.',
          },
          {
            term: '5. Earphones',
            desc: 'Shortwave and SSB live down in the noise, and the built-in speaker only goes so far. A cheap tunable set like the [KZ Castor](/gear/accessories) plugs into the radio’s 3.5 mm output and lets you hear into the noise instead of past it.',
          },
        ],
      },
      { type: 'h2', text: 'What the kit roughly costs' },
      {
        type: 'p',
        text: 'Prices on AliExpress move around, so treat these as ballpark figures, not quotes — the [gear pages](/gear) show current prices for each pick. As a rough guide: the radio is the main cost (a V3S typically less than a V4), the cable, whip and counterpoise are a few dollars each, and the earphones sit in the middle.',
      },
      {
        type: 'table',
        columns: ['Item', 'Rough price'],
        rows: [
          ['ATS Mini receiver (V3S or V4)', '$30–55'],
          ['Short USB-C data cable', '$2–5'],
          ['Telescopic whip or reel wire antenna', '$3–10'],
          ['Counterpoise / ground wire', '$2–5'],
          ['KZ Castor earphones', '$15–20'],
        ],
      },
      {
        type: 'p',
        text: 'In total: **everything for roughly $55–95**, with the radio itself accounting for well over half. Skipping the earphones and re-using a wire you already own brings a working kit under $50.',
      },
      { type: 'h2', text: 'Worth adding later' },
      {
        type: 'ul',
        items: [
          'A [3D-printed stand](/gear/accessories) to prop the radio at a readable angle — check it fits your case revision.',
          'A [YouLoop passive loop](/gear/antennas) if you listen indoors in a noisy building.',
          'An [SMA adapter](/gear/adapters) only when you have a specific antenna to bridge — the jack is SMA female, so the adapter end must be SMA male.',
          'A pouch or small hard case, and a screen protector trimmed to the 1.9-inch display.',
        ],
      },
      { type: 'h2', text: 'First hour with the kit' },
      {
        type: 'ol',
        items: [
          'Charge the radio and update the firmware to **2.34 or newer** with the data cable — that unlocks Bluetooth control and fast tuning. See [firmware versions](/guides/firmware-versions).',
          'On the radio, set **USB Port → Ad hoc** (or Bluetooth → Ad hoc), then [connect it to this app](/guides/connecting-usb-bluetooth).',
          'Clip on the counterpoise, extend the whip, and let [seek](/guides/seek-stations) or the [EiBi schedule browser](/guides/eibi-schedule-browser) find you something to listen to.',
        ],
      },
      {
        type: 'note',
        text: 'Everything here is hand-picked and listed by exact product in the [gear catalogue](/gear); some links there are affiliate links, which never changes the price you pay.',
      },
    ],
    faqs: [
      {
        q: 'What do I need to start with an ATS Mini?',
        a: 'Five things: the radio itself (V4, or V3S on a budget), a data-capable USB-C cable, a better antenna than the stock whip, a counterpoise wire, and earphones. Together they run roughly $55–95, with the radio making up most of it.',
      },
      {
        q: 'Why do I need a special USB-C cable?',
        a: 'The cable is not special — it just has to carry data, and many cheap USB-C cables carry only power. The ATS Mini flashes firmware and talks to this app over that port, so a charge-only cable is the most common reason a radio "won’t connect".',
      },
      {
        q: 'Is the stock antenna good enough?',
        a: 'For FM and strong mediumwave stations, yes. For shortwave, a counterpoise wire plus a longer whip or a reel wire antenna makes an immediate, audible difference for a few dollars.',
      },
      {
        q: 'Do I need earphones, or is the speaker enough?',
        a: 'The built-in speaker is fine for strong broadcasters. For weak shortwave and SSB signals, earphones let you hear detail the small speaker buries — and the radio has a proper headphone amplifier behind its 3.5 mm jack to drive them.',
      },
      {
        q: 'How much does a complete ATS Mini setup cost?',
        a: 'Roughly $55–95 for radio, cable, antenna, counterpoise and earphones, depending on the radio version and seller. Prices move, so check the gear pages for current figures rather than relying on any fixed number.',
      },
    ],
  },

  {
    slug: 'ats-mini-versions-compared',
    title: 'ATS Mini V3 vs V4 vs V4b compared: is there a V5?',
    description:
      'AMNVOLT ATS Mini V3, V3S, V4 and V4b compared: what changed, what stayed identical, which to buy, and why a "V5" listing is a red flag.',
    section: 'buying',
    devices: ['ats-mini'],
    source: 'buying',
    summary:
      'What actually changed between the hardware revisions, what stayed identical, and which one to buy today.',
    gear: [
      {
        gearSlug: 'ats-mini-radio',
        productId: '1005010439215966',
        blurb:
          'The revision this comparison recommends when starting fresh: sturdier case and the factory decode wiring.',
      },
      {
        gearSlug: 'ats-mini-radio',
        productId: '1005010779433985',
        blurb:
          'The budget route — same reception and the same firmware for less. Check the listing sells a V3S, not an early plain V3.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'The ATS Mini has been through several board revisions — V1, V2, V3, V3S, then V4 (with V4a and V4b board variants, the latter sold openly as "V4B"). The version numbers suggest bigger differences than exist: the receiver, the processor and the display are the same on every revision, and they all run the same open [firmware](/guides/firmware-versions). What changed is the antenna input stage, a battery bug, the case and the wiring for on-device decoding. Here is the honest comparison.',
      },
      { type: 'h2', text: 'The comparison table' },
      {
        type: 'table',
        columns: ['', 'V3', 'V3S', 'V4', 'V4b'],
        rows: [
          ['Receiver chip', 'SI4732', 'SI4732', 'SI4732', 'SI4732'],
          ['Processor', 'ESP32-S3', 'ESP32-S3', 'ESP32-S3', 'ESP32-S3'],
          ['Display', '1.9″ colour (identical)', 'Same', 'Same', 'Same'],
          ['Coverage', '150 kHz–30 MHz + FM 64–108 MHz', 'Same', 'Same', 'Same'],
          ['High-impedance (JFET) whip input', 'Yes — introduced here', 'Yes', 'Yes', 'Yes'],
          [
            'Battery drain when switched off',
            '**Affected** — JFET stage wired to the unregulated battery rail',
            'Fixed (moved to the regulated rail)',
            'Not affected',
            'Not affected',
          ],
          [
            'CW/RTTY decoding without soldering',
            'No — needs a one-wire mod',
            'No — needs a one-wire mod',
            'Only with a V4a/V4b board inside',
            'Yes — audio tap to the ESP32 fitted at the factory',
          ],
          [
            'Case',
            'Plastic, AMNVOLT-branded',
            'Plastic, AMNVOLT-branded',
            'Sturdier plastic case',
            'Sturdier plastic case',
          ],
          ['Antenna jack', 'SMA female', 'SMA female', 'SMA female', 'SMA female'],
          ['Battery', 'Built-in rechargeable, USB-C', 'Same', 'Same', 'Same'],
          ['Runs current firmware (2.34+)', 'Yes', 'Yes', 'Yes', 'Yes'],
          ['Works with this app', 'Yes', 'Yes', 'Yes', 'Yes'],
          [
            'Still sold',
            'Superseded — buy a V3S instead',
            'Yes (budget pick)',
            'Yes',
            'Yes (current top revision)',
          ],
        ],
      },
      {
        type: 'note',
        text: 'Battery capacity is advertised at around 800 mAh on recent revisions, but we have not verified it per version, so the table does not claim per-revision differences. The exact deltas between the internal V4a and V4b boards beyond the factory decode wiring are likewise not officially documented.',
      },
      { type: 'h2', text: 'What each revision actually changed' },
      {
        type: 'p',
        text: '**V3** added the high-impedance JFET input stage that makes the short whip work as well as it does — and shipped with a real flaw: the stage was wired to the unregulated battery, so early V3 boards drain a few milliamps even with the radio switched off. **V3S** is the corrected board, and the reason "buy V3S, not plain V3" is standing advice. **V4** brought a sturdier case and audio improvements. The **V4a/V4b** boards add one thing more: the SI4732 audio output is wired to the ESP32 at the factory, so the radio decodes CW and RTTY on its own — a firmware feature that older boards can also run after a one-wire solder mod. None of these steps changed how well the radio hears; the front end’s character and the display are the same throughout.',
      },
      { type: 'h2', text: 'Which one should you buy?' },
      {
        type: 'ul',
        items: [
          '**Starting fresh:** the **V4** (V4b board) — current revision, no soldering for decode features, and the version most listings sell. See the [receiver page](/gear/ats-mini-radio) for the checked listings.',
          '**On a budget:** a **V3S** — the same reception and the same firmware for less money. You give up the factory decode wiring and the newer case, nothing else that matters.',
          '**Avoid:** a plain **V3** (the battery drain), anything sold as **"V5"** (the makers say V4 is final, so V5 listings are fakes), and unbranded metal-case units — counterfeiters reportedly drop V1-class boards into metal shells.',
        ],
      },
      { type: 'h2', text: 'Firmware: the great equaliser' },
      {
        type: 'p',
        text: 'Every revision here runs the same open firmware, and that matters more than the board differences. Bluetooth control, fast direct tuning and this site’s USB remote all arrived in **firmware 2.34**, and a V3S flashed to the current release has every one of them. The features that genuinely need newer hardware are few — essentially the solder-free CW/RTTY decode path. Details in [firmware versions](/guides/firmware-versions), and buying-checklist notes in the [receiver guide](/gear/ats-mini-radio). Once you have any of them on your desk, [connect it to this app](/guides/connecting-usb-bluetooth) — the experience is identical.',
      },
    ],
    faqs: [
      {
        q: 'What is the difference between the ATS Mini V3S and V4?',
        a: 'Reception is the same — both use the SI4732 receiver, ESP32-S3 processor and the identical 1.9-inch display. The V4 has a sturdier case and, with a V4a/V4b board, factory wiring that lets the radio decode CW and RTTY without a solder mod. The V3S is the corrected V3 board and the usual budget pick.',
      },
      {
        q: 'Should I avoid the plain V3?',
        a: 'Yes, prefer a V3S. Early V3 boards wired the JFET antenna input stage to the unregulated battery rail, so they drain a few milliamps even when switched off. The V3S moved it to the regulated rail and fixed the drain.',
      },
      {
        q: 'Is there an ATS Mini V5?',
        a: 'No. The makers consider the V4 design complete and have said they have no short-term plan for a V5, so any listing selling a "V5" should be treated as fake.',
      },
      {
        q: 'Does the ATS Mini V4 receive DAB?',
        a: 'No. Every revision uses the SI4732, which covers FM, AM, longwave, shortwave and SSB but not DAB. For DAB you need another kind of receiver, such as an RTL-SDR stick, which this app can also use.',
      },
      {
        q: 'Does the V4 have a better display or better reception?',
        a: 'No. The 1.9-inch colour display is identical on every revision, and the core SI4732 reception is the same. Listings that sell a newer version on a "better display" are marketing; the real differences are the case, audio details and the decode wiring.',
      },
      {
        q: 'Do all versions run the latest firmware and work with this app?',
        a: 'Yes. V3, V3S, V4 and V4b all run the same open firmware. Flash 2.34 or newer and every version gets Bluetooth control, fast tuning and the USB remote this app uses.',
      },
      {
        q: 'How do I spot a fake ATS Mini?',
        a: 'Genuine plastic-cased units carry the AMNVOLT name on the case. Be wary of unbranded metal-case units (counterfeits reportedly hide V1-class boards in metal shells) and of any "V5" listing, which does not exist as a real product.',
      },
    ],
  },

  ...RTL_SDR_ARTICLES,
];

export function getArticle(slug) {
  return GUIDE_ARTICLES.find((a) => a.slug === slug) || null;
}

// Fail the build if an article's `gear` references an unknown gear-page slug
// or a productId missing from that gear entry. RecommendedGear silently skips
// unresolvable references, so a typo (especially in a 13-digit id) would
// otherwise vanish without a trace — and the card's deep link (#product-<id>)
// would point at an anchor that does not exist. This surfaces it in
// `yarn build` instead (same pattern as the products-block check in gear.js).
for (const article of GUIDE_ARTICLES) {
  for (const { gearSlug, productId } of article.gear ?? []) {
    const entry = GEAR_ITEMS.find((g) => g.slug === gearSlug);
    if (!entry) {
      throw new Error(
        `guide.js: article "${article.slug}" references unknown gear slug "${gearSlug}"`
      );
    }
    if (!entry.products.some((p) => p.productId === productId)) {
      throw new Error(
        `guide.js: article "${article.slug}" references unknown productId "${productId}" in gear entry "${gearSlug}"`
      );
    }
  }
}

// Every article says which receiver it is for (`devices`, see
// src/content/devices.js): the hub's device filter and the tags read it.
for (const article of GUIDE_ARTICLES) {
  if (!isValidDeviceList(article.devices)) {
    throw new Error(`guide.js: article "${article.slug}" needs a valid devices list`);
  }
}
