// The RTL-SDR guides, spread into GUIDE_ARTICLES by ./guide.js (same article
// shape and inline markup; see the comment at the top of guide.js). Kept in
// their own module only to keep guide.js readable. Facts here follow what the
// app's RTL-SDR mode actually does (src/sdr, src/features/sdr and the Sdr*
// messages): no rtl_tcp or network source, no voice decoding, no decryption.

export const RTL_SDR_ARTICLES = [
  {
    slug: 'rtl-sdr-getting-started',
    title: 'Getting started with an RTL-SDR in the browser',
    description:
      'Use an RTL-SDR USB stick straight from Chrome, Edge or Opera: the driver step for Windows, Linux, macOS, Android and ChromeOS, pairing the stick and your first station.',
    section: 'connection',
    devices: ['rtl-sdr'],
    source: 'app',
    summary:
      'Drivers per system (Zadig on Windows, the DVB blacklist on Linux), pairing the stick over WebUSB, reconnecting after an unplug, and your first station.',
    gear: [
      {
        gearSlug: 'rtl-sdr-receivers',
        productId: '32936334224',
        blurb:
          'The RTL-SDR Blog V3 kit comes with the dipole set, so you can follow this guide the day it arrives.',
      },
      {
        gearSlug: 'accessories',
        productId: '1005007261005244',
        blurb:
          'On an Android phone the stick needs a USB-C to USB-A OTG adapter.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'ATS Mini Controller has a second mode for RTL-SDR receivers: the cheap USB sticks built around the Realtek RTL2832U chip. The browser talks to the stick over **WebUSB**, so there is no program to install. Samples come in over USB and are demodulated inside the tab, and nothing about the signal leaves your computer. The mode is marked **Experimental** in the app, so expect rough edges.',
      },
      {
        type: 'p',
        text: 'What you get: a spectrum and waterfall, up to six VFOs listening at once inside the captured band, audio and IQ recording, a scanner, bookmarks, the EiBi schedule, and a set of decoders. What you do not get: an rtl_tcp or network source, transmitting, or anything outside the browser tab. The [RTL-SDR overview](/rtl-sdr) lists all of it on one page.',
      },
      { type: 'h2', text: 'What you need' },
      {
        type: 'ul',
        items: [
          'An RTL2832U stick with an **R820T, R820T2 or R828D** tuner: the RTL-SDR Blog V3 and V4, Nooelec NESDR sticks and most generic ones. Sticks with an E4000, FC0012, FC0013 or FC2580 tuner open in a basic mode: you see the spectrum and can record, but the app cannot tune or set the gain. The RTL-SDR Blog V4L (R828S tuner) has basic support for now: it tunes from 24 MHz up, but shortwave on it is not supported yet. See [choosing a stick](/guides/rtl-sdr-choosing-stick-antennas).',
          'An antenna on the stick’s SMA socket. The telescopic dipole that comes in most kits is fine to start with.',
          '**Chrome, Edge or Opera** on a computer, or **Chrome on Android**. Safari and Firefox have no WebUSB, and neither does any browser on iPhone or iPad. You can still open an IQ file there (see [recording and IQ files](/guides/rtl-sdr-recording-iq-files)).',
          'A free USB port. A USB 2.0 port is enough, but it must be a real high-speed port: low-speed hubs and USB isolators cannot carry the sample stream.',
        ],
      },
      { type: 'h2', text: 'Switch the app to RTL-SDR' },
      {
        type: 'p',
        text: 'Open the **Device** menu in the header and choose **RTL-SDR**. The controller page now shows the RTL-SDR connect card instead of the ATS Mini one. Each device keeps its own settings, and you can switch back at any time; only one of them can be connected in a tab. [Switching between the ATS Mini and an RTL-SDR](/guides/switching-ats-mini-rtl-sdr) covers what changes.',
      },
      { type: 'h2', text: 'The driver step, per system' },
      {
        type: 'p',
        text: 'The browser needs to open the stick as a plain USB device. On some systems another driver grabs it first. The connect card shows the steps for the system it detects; here they are all in one place.',
      },
      {
        type: 'dl',
        items: [
          {
            term: 'Windows',
            desc: 'Windows installs a TV-tuner driver for the stick, and the browser cannot open it through that. Replace it with **WinUSB** using [Zadig](https://zadig.akeo.ie/): plug the stick in, start Zadig, choose **Options → List All Devices**, pick **Bulk-In, Interface (Interface 0)** (it may read **RTL2838UHIDIR**), never Interface 1, and check that the USB ID next to it reads **0BDA 2838** or **0BDA 2832**. Make sure the driver on the right says **WinUSB** and press **Replace Driver** (or **Install Driver**). Then unplug the stick and plug it back in. SDR# and SDR++ use the same driver, so they keep working, but only one program can open the stick at a time: close them before you connect here. Pick the entry carefully: replacing the driver of your keyboard or another device by mistake is the one way to make this step painful.',
          },
          {
            term: 'Linux',
            desc: 'The kernel’s DVB driver claims the stick as a TV tuner. Block it with `echo \'blacklist dvb_usb_rtl28xxu\' | sudo tee /etc/modprobe.d/rtl-sdr.conf`, then unload it once with `sudo modprobe -r dvb_usb_rtl28xxu` (or reboot). Your user also needs access to the device: put `SUBSYSTEM=="usb", ATTRS{idVendor}=="0bda", ATTRS{idProduct}=="2838", MODE="0660", TAG+="uaccess"` in a file such as `/etc/udev/rules.d/20-rtlsdr.rules`, run `sudo udevadm control --reload-rules`, and replug the stick. The connect card has copy buttons for both lines.',
          },
          {
            term: 'macOS',
            desc: 'Nothing to install. Open the page in Chrome, Edge or Opera, plug the stick in and choose it. If GQRX or SDR++ already has the stick open, quit it first: only one program can use it at a time.',
          },
          {
            term: 'Android',
            desc: 'Plug the stick in through a USB OTG adapter (USB-C to USB-A on most phones), open the page in Chrome and choose the stick. If it keeps dropping out, the phone cannot supply enough current: power the stick through a powered USB hub.',
          },
          {
            term: 'ChromeOS',
            desc: 'Nothing to install. Open the page in Chrome, plug the stick in and choose it.',
          },
        ],
      },
      { type: 'h2', text: 'Pair and connect' },
      {
        type: 'ol',
        items: [
          'On the connect card, press **Choose your receiver**.',
          'The browser opens its USB dialog. Pick the stick (it usually shows as **RTL2838UHIDIR** or **Blog V4**) and press **Connect**.',
          'The stream starts at **1.8 MS/s**, a sample rate most sticks handle without dropping data. You can change it later under **Source**.',
        ],
      },
      {
        type: 'p',
        text: 'The browser remembers the permission. Next time the card lists the stick under **Receivers this browser may use**, with one **Connect** button per stick that is plugged in. Unplugged sticks are listed too, so you can see what you paired before.',
      },
      { type: 'h2', text: 'If the stick drops out' },
      {
        type: 'p',
        text: 'A loose cable, a hub that runs out of power or a revoked permission ends the stream. The workspace stays as it was, the status strip says **No stream**, and a banner says when it happened. Your settings and bookmarks are kept, and a recording that was running is saved up to that moment. Plug the stick back in and press **Reconnect**, in the banner or in the connection menu at the left of the status strip. The app looks for the same stick and opens it in the same mode. It never reconnects by itself, and when it cannot tell two identical sticks apart it opens the browser’s USB dialog so you can pick the right one.',
      },
      { type: 'h2', text: 'No stick at hand: open an IQ file' },
      {
        type: 'p',
        text: 'The connect card also has **Open an IQ file**. It plays a recording (WAV, RF64, SigMF or raw IQ) through the same workspace, with the spectrum and the VFOs; you can only tune inside the band the file captured. It needs no WebUSB, so it is also the way in on an iPhone or iPad and in Safari or Firefox. The file is read in the browser and never uploaded. See [recording and IQ files](/guides/rtl-sdr-recording-iq-files).',
      },
      { type: 'h2', text: 'Your first station' },
      {
        type: 'p',
        text: 'The easiest test is an FM broadcast station. Click the frequency readout, type a frequency such as `98.8M` and press Enter, then pick **WFM** as the mode (the **W** key does the same). The station appears as a wide block on the spectrum. If you hear nothing, check the volume in the Output bar and that the VFO is not muted. If the spectrum stays flat, check the antenna.',
      },
      {
        type: 'p',
        text: 'From here, [the workspace guide](/guides/rtl-sdr-workspace-spectrum-vfos) explains the spectrum, VFOs and squelch, [the status strip guide](/guides/rtl-sdr-status-strip) what the strip under the header tells you, and [the keyboard shortcuts](/guides/rtl-sdr-keyboard-shortcuts) how to run it all from the keyboard. When the stick misbehaves, see [troubleshooting](/guides/rtl-sdr-troubleshooting).',
      },
      {
        type: 'note',
        text: 'The stream needs the tab to stay open. You can read these guides while you listen: with a stick streaming, content pages get a small radio panel at the side (a mini bar on phones) with the frequency, mode and volume.',
      },
    ],
    faqs: [
      {
        q: 'Do I need to install SDR software?',
        a: 'No. The browser opens the stick over WebUSB and does all the processing in the tab. On Windows you install the WinUSB driver once with Zadig; on Linux you block the DVB kernel driver once. macOS, Android and ChromeOS need nothing.',
      },
      {
        q: 'Will Zadig break SDR# or SDR++?',
        a: 'No. They use the same WinUSB driver, so they keep working after the change.',
      },
      {
        q: 'Does it work on an iPhone?',
        a: 'Not with a USB stick: Safari on iPhone and iPad has no WebUSB. You can still open an IQ recording made elsewhere and listen to it.',
      },
      {
        q: 'Can I connect to a remote stick over rtl_tcp?',
        a: 'No. The app only opens a stick plugged into the device you are using, or an IQ file.',
      },
    ],
  },

  {
    slug: 'rtl-sdr-status-strip',
    title: 'Reading the RTL-SDR status strip',
    description:
      'What the strip under the header shows in RTL-SDR mode: the receiver, frequency and mode, sample rate, gain and PPM, the stream state and “Lower to”, the Overload badge, REC and Radio tools.',
    section: 'connection',
    devices: ['rtl-sdr'],
    source: 'app',
    summary:
      'The connection menu, rate, gain and PPM, Stream OK or Dropping samples, Overload, REC and Radio tools, one by one.',
    body: [
      {
        type: 'p',
        text: 'With an RTL-SDR connected, a status strip runs across the receiver page under the header. It does the job the [status panel](/guides/reading-the-status-panel) does for the ATS Mini, but it says less about the signal and more about the link: is the stick there, does every sample arrive, is the input clipping. Each VFO’s signal level is in the VFO bar, not here. The strip updates quietly; only a recording’s start and save, and a warning about lost samples, are announced.',
      },
      { type: 'h2', text: 'From left to right' },
      {
        type: 'dl',
        items: [
          { term: 'Connection menu', desc: 'A dot and **USB** while the stick streams. The stick’s name is in the button’s label and in Device info. Press it for **Device info** and **Disconnect**. When the stick is lost it reads **Disconnected** and offers **Reconnect** and **Close the receiver**. Playing an IQ file it shows the file name, with **File info**, **Open another file** and **Close the file**.' },
          { term: 'Frequency and mode', desc: 'The active VFO’s frequency in the radio’s digit groups (145.500.000 MHz) and its mode.' },
          { term: 'RATE', desc: 'The sample rate, which is also how wide a slice the stick captures. A new stick starts at 1.8 MS/s.' },
          { term: 'GAIN', desc: '**AGC** while the gain is on Auto, otherwise the manual gain in dB.' },
          { term: 'PPM', desc: 'The frequency correction set under Source. A source without one, such as an IQ file, shows no PPM (and no GAIN).' },
          { term: 'Stream state', desc: '**Stream OK**, **Dropping samples** or **No stream**. On a desktop a small line beside it counts the loss: “0 dropped” while all is well, the share lost and the samples per second while dropping. While a file plays the word is **Playing**, **Paused** or **Ended** instead.' },
          { term: 'Lower to {rate}', desc: 'Appears beside **Dropping samples** while the loss lasts. One press sets the lower rate it names.' },
          { term: 'Overload', desc: 'A badge shown while the stick’s converter clips. Press it for what to do.' },
          { term: 'REC', desc: 'Shown while a recording runs, with the time since it started.' },
          { term: 'Volume', desc: 'The master volume for the whole receiver, with a mute button. Each VFO also has its own Mute in the VFO bar.' },
          { term: 'Logbook, Radio tools, UTC', desc: 'The receptions you logged, the tools menu, and the time in UTC.' },
        ],
      },
      { type: 'h2', text: 'When the stream drops samples' },
      {
        type: 'p',
        text: 'The app counts the samples that arrive and compares them with what the sample rate promises. When fewer than 97 % arrive over two seconds, data is being lost between the stick and the tab, and the strip switches to **Dropping samples**. You hear it as stutter and see it as gaps in the waterfall. Once per stream and rate a message says “The receiver is losing samples at …” with a **Use …** button, and the strip keeps a **Lower to …** button while the loss lasts. Above 1.8 MS/s both propose 1.8 MS/s, the rate most sticks hold; at 1.8 MS/s or below they propose the next lower rate. The cost is a narrower capture.',
      },
      {
        type: 'p',
        text: 'If a lower rate does not help, look at the USB path: a hub, a long passive extension, a USB isolator or a busy computer. [Troubleshooting](/guides/rtl-sdr-troubleshooting) goes through them, and **Device info and USB test** in Radio tools measures which rates your stick and port really manage.',
      },
      { type: 'h2', text: 'The Overload badge' },
      {
        type: 'p',
        text: 'When more than about half a percent of the samples hit the converter’s limits, the strip shows **Overload** with the hint “lower the gain”. It goes away once clipping stays below a tenth of a percent for a moment. Press the badge for a short explanation and **Gain settings…**, which opens Source. Lower the gain, or set it to Auto. If one strong transmitter or FM broadcast keeps causing it, a filter in front of the stick does more than any setting; [the workspace guide](/guides/rtl-sdr-workspace-spectrum-vfos) has more on gain.',
      },
      { type: 'h2', text: 'REC and saving' },
      {
        type: 'p',
        text: 'While any recording runs, a scheduled one included, the strip shows **REC** and a timer. After you stop it reads **saving…** until the file is finished. The start and the save are announced once each. [Recording and IQ files](/guides/rtl-sdr-recording-iq-files) covers what gets recorded and where it goes.',
      },
      { type: 'h2', text: 'Radio tools' },
      {
        type: 'p',
        text: 'The **Radio tools** menu at the right end holds **Scanner**, **Decoders**, **Calibrate frequency** (where the source can be corrected), **Device info and USB test**, **Preferences** (playing in the background, keeping the screen awake) and **Keyboard shortcuts**. Below 1280 px the **Logbook** moves into this menu as well. Items that need a streaming stick say “Connect the receiver first” until it streams.',
      },
      { type: 'h2', text: 'On a tablet or a phone' },
      {
        type: 'p',
        text: 'Narrower screens drop fields. A tablet keeps the connection menu, the frequency, the rate and the stream state, drops GAIN and PPM, and adds a button for the side panel. A phone’s strip has no buttons at all: the frequency, the rate, a dot for the stream (with a word when something is wrong), the Overload badge and REC. On a phone, Radio tools, Device info and the Logbook are in the **More** sheet, the volume is in the Radio view, and the lower rate is offered by the message only.',
      },
      {
        type: 'p',
        text: 'To connect a stick in the first place, see [getting started](/guides/rtl-sdr-getting-started). For the keys that go with the strip, see [RTL-SDR keyboard shortcuts](/guides/rtl-sdr-keyboard-shortcuts).',
      },
    ],
    faqs: [
      {
        q: 'Why does the strip say Dropping samples?',
        a: 'Fewer samples arrive than the sample rate promises, so data is lost between the stick and the browser tab. Press Lower to on the strip or Use in the message to drop to a rate the stick can hold, usually 1.8 MS/s, and check the USB cable, hub and port.',
      },
      {
        q: 'What does AGC next to GAIN mean?',
        a: 'The gain is on Auto. With manual gain the strip shows the value in dB instead.',
      },
      {
        q: 'Does Overload mean the stick is damaged?',
        a: 'No. It means strong signals are clipping the converter. Lower the gain or add a filter for the strong band; nothing is harmed.',
      },
    ],
  },

  {
    slug: 'rtl-sdr-keyboard-shortcuts',
    title: 'Keyboard shortcuts in RTL-SDR mode',
    description:
      'Every key of the RTL-SDR workspace: tuning and typed frequencies, modes, the spectrum, recording, bookmarks, the scanner and search, plus K, J and L while an IQ file plays.',
    section: 'connection',
    devices: ['rtl-sdr'],
    source: 'app',
    summary:
      'Tuning, mode, spectrum, recording and search keys, and the playback keys for IQ files.',
    body: [
      {
        type: 'p',
        text: 'The RTL-SDR workspace can be run from the keyboard. Press **?** on the receiver page, or choose **Keyboard shortcuts** in Radio tools, for the list the app itself shows. It is not the ATS Mini’s set: that mode has its own keys, described in [Keyboard shortcuts & the terminal](/guides/keyboard-shortcuts-terminal).',
      },
      { type: 'h2', text: 'When the keys work' },
      {
        type: 'ul',
        items: [
          'On the receiver page while a stick streams, or has just been lost. With no receiver connected the keys do nothing.',
          'Not while you type in a text field, and not while a dialog, a phone sheet or the search palette is open: those take the keyboard.',
          'Not with Ctrl, Alt or ⌘ held, so the browser’s own shortcuts stay as they are.',
          'Not on guide pages. The radio panel there has no shortcuts, so typing on a guide page never retunes the receiver. Its search entry for the shortcuts opens the list with the note “These keys work on the receiver page.”',
        ],
      },
      { type: 'h2', text: 'Tuning' },
      {
        type: 'table',
        columns: ['Key', 'What it does'],
        rows: [
          ['↑ ↓', 'In the frequency readout: step the chosen digit up or down'],
          ['← →', 'In the frequency readout: choose the digit'],
          ['[ ]', 'Smaller or larger tuning step'],
          ['C', 'Centre the view on the active VFO'],
          ['PgUp PgDn', 'Previous or next VFO'],
          ['Enter', 'Go to the frequency readout and type a frequency: `145.5M`, `7074k`, `162.4/12.5k`'],
          ['Delete, Backspace', 'On a VFO tab: remove that VFO (a message offers Undo)'],
        ],
      },
      { type: 'h2', text: 'Modes' },
      {
        type: 'table',
        columns: ['Key', 'Mode'],
        rows: [
          ['N', 'NFM'],
          ['W', 'WFM'],
          ['A', 'AM'],
          ['U', 'USB'],
          ['L', 'LSB'],
          ['K', 'CW'],
          ['X', 'RAW'],
        ],
      },
      {
        type: 'p',
        text: 'A mode key changes the active VFO. Modes without a key, such as SAM and DSB, are in the Mode list of the VFO bar.',
      },
      { type: 'h2', text: 'Spectrum' },
      {
        type: 'p',
        text: 'These keys work while the spectrum has focus: click it, or move to it with Tab.',
      },
      {
        type: 'table',
        columns: ['Key', 'What it does'],
        rows: [
          ['+ −', 'Zoom in or out'],
          ['0', 'Show the full capture'],
          ['P', 'Peak hold on or off'],
          ['Z', 'Freeze the display'],
          ['M', 'Add a marker'],
          ['F', 'Full screen'],
          ['← →', 'Tune by the step'],
          ['↑ ↓', 'Narrower or wider bandwidth'],
          ['Shift ← →', 'Pan the view'],
        ],
      },
      {
        type: 'p',
        text: 'With a mouse, the wheel over the spectrum tunes by the step; with Ctrl (⌘ on a Mac) it changes the bandwidth and with Shift it shifts the passband. Over the frequency axis the wheel zooms. In the **Signals in view** list, **Enter** tunes to the selected signal and **B** saves it as a bookmark.',
      },
      { type: 'h2', text: 'Audio, recording and tools' },
      {
        type: 'table',
        columns: ['Key', 'What it does'],
        rows: [
          ['Space', 'Mute or unmute the active VFO'],
          ['R', 'Start or stop recording'],
          ['B', 'Bookmark the active VFO’s frequency'],
          ['S', 'Open the Scanner'],
          ['D', 'Open the Decoders (when the app offers them)'],
          ['⌘K, Ctrl K', 'Search'],
          ['?', 'Show the list of shortcuts'],
        ],
      },
      { type: 'h2', text: 'Tuning from search' },
      {
        type: 'p',
        text: 'In the search palette (⌘K on a Mac, Ctrl K elsewhere) you can type a frequency the way the readout takes it, with an optional mode word at the end: `145.5 nfm`, `7074k usb`, `98.8 fm`. “fm” means broadcast WFM from 76 MHz up and NFM below it. A bare number above 2000 is read as kHz, so `9580` is 9.58 MHz. Choose the **Tune VFO … to …** row and the active VFO goes there. Search also finds your bookmarks and scenes, and the receiver’s settings and tools.',
      },
      { type: 'h2', text: 'Playing an IQ file' },
      {
        type: 'p',
        text: 'While an IQ file plays, three letters change meaning: **K** plays or pauses, **J** jumps back 10 seconds and **L** jumps forward 10 seconds. Choose CW and LSB in the Mode list meanwhile. With a stick connected, K and L are mode keys again. [Recording and IQ files](/guides/rtl-sdr-recording-iq-files) explains how to open a file.',
      },
      {
        type: 'note',
        text: 'No keyboard? On a phone or tablet the same actions are on screen: tap the spectrum to tune, pinch to zoom, long-press for the actions menu. See [the workspace guide](/guides/rtl-sdr-workspace-spectrum-vfos).',
      },
    ],
  },

  {
    slug: 'switching-ats-mini-rtl-sdr',
    title: 'Switching between the ATS Mini and an RTL-SDR',
    description:
      'The app drives two kinds of receiver. How the Device menu switches between the ATS Mini and an RTL-SDR, what happens to the one you leave, and which settings stay.',
    section: 'connection',
    devices: ['ats-mini', 'rtl-sdr'],
    source: 'app',
    summary:
      'The Device menu, the Experimental tag, what disconnects when you switch, and the settings each receiver keeps.',
    body: [
      {
        type: 'p',
        text: 'ATS Mini Controller drives two kinds of receiver: the **ATS Mini**, over USB serial or Bluetooth, and **RTL-SDR** USB sticks, over WebUSB. It works with one of them at a time. You pick it in the **Device** menu, and the rest of the app follows: the receiver page, the status strip, the bottom bar on a phone and the radio panel on guide pages.',
      },
      { type: 'h2', text: 'Where the switch is' },
      {
        type: 'p',
        text: 'The **Device** button is in the header on every page and names the receiver you are using. On a phone the same choice is also in the **More** sheet. It offers two options: **ATS Mini** (“Si4732 receiver · serial or Bluetooth”) and **RTL-SDR** (“USB software-defined radio”), the second with an **Experimental** tag. The tag means what it says: the RTL-SDR mode is newer and still has rough edges.',
      },
      { type: 'h2', text: 'What happens when you switch' },
      {
        type: 'ul',
        items: [
          'The receiver you leave is disconnected first. Only one can be connected in a tab.',
          'Leaving the ATS Mini closes its USB or Bluetooth connection. The radio keeps playing on its own, and its memory slots and settings stay on the radio.',
          'Leaving an RTL-SDR stops the stream. A running scan stops, and a running recording is finished and saved up to that moment.',
          'The receiver page then shows the other device’s connect card. Switching never opens a device by itself: you press Connect.',
          'Choosing the device that is already selected changes nothing.',
        ],
      },
      { type: 'h2', text: 'What stays' },
      {
        type: 'p',
        text: 'Each receiver keeps its own settings. For the ATS Mini the app remembers which firmware it detected or you confirmed, and starts from that on the next connect. For an RTL-SDR it keeps each stick’s settings, your bookmarks, saved presets and recent frequencies. All of it is stored in this browser. The choice itself is remembered as well, so the next visit opens with the device you used last.',
      },
      { type: 'h2', text: 'What changes on the page' },
      {
        type: 'ul',
        items: [
          '**Receiver page:** the ATS Mini cards make way for the RTL-SDR connect card and, once a stick streams, the RTL-SDR workspace.',
          '**Bottom bar on a phone:** Radio, Tune, Bookmarks and Scanner instead of Radio, Tune, Memory and Stations.',
          '**Guide pages:** with a receiver connected they get a small radio panel at the side (a mini bar on a phone), the ATS Mini one or the RTL-SDR one.',
          '**Menus and search:** the firmware installer is for the ATS Mini, so in RTL-SDR mode it is left out of the menus and the search palette. Its address still works if you open it directly.',
          '**Keyboard:** each mode has its own keys. See [ATS Mini shortcuts](/guides/keyboard-shortcuts-terminal) and [RTL-SDR shortcuts](/guides/rtl-sdr-keyboard-shortcuts).',
        ],
      },
      {
        type: 'note',
        text: 'Both receivers can stay plugged in. The app opens only the one you choose, and the browser asks for permission for each device the first time.',
      },
      {
        type: 'p',
        text: 'To connect each one: [the ATS Mini over USB or Bluetooth](/guides/connecting-usb-bluetooth), [an RTL-SDR over WebUSB](/guides/rtl-sdr-getting-started).',
      },
    ],
    faqs: [
      {
        q: 'Can I use the ATS Mini and an RTL-SDR at the same time?',
        a: 'Not in one tab. The app connects one receiver at a time; switching disconnects the other one first.',
      },
      {
        q: 'Do I lose my settings when I switch?',
        a: 'No. Each receiver keeps its settings, and the RTL-SDR bookmarks and presets stay in the browser. Switching back picks them up again.',
      },
    ],
  },

  {
    slug: 'rtl-sdr-workspace-spectrum-vfos',
    title: 'The RTL-SDR workspace: spectrum, VFOs, gain and squelch',
    description:
      'Find your way around the RTL-SDR workspace: the spectrum and waterfall, several VFOs in one capture, modes, sample rate, gain and overload, squelch, and the phone layout.',
    section: 'sdr-start',
    devices: ['rtl-sdr'],
    source: 'app',
    summary:
      'Spectrum and waterfall, several VFOs at once, modes, sample rate, gain, overload and squelch, on a computer and on a phone.',
    gear: [
      {
        gearSlug: 'rtl-sdr-antennas',
        productId: '4000312091059',
        blurb:
          'When FM broadcast stations overload the stick, a broadcast-band stop filter often fixes it better than lowering the gain.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'An RTL-SDR does not tune to one station the way the ATS Mini does. It captures a whole slice of spectrum at once, up to a few megahertz wide, and the app picks stations out of that slice in software. Everything in the workspace follows from that: the spectrum shows the slice, and each VFO listens to one signal inside it.',
      },
      { type: 'h2', text: 'The layout' },
      {
        type: 'ul',
        items: [
          '**VFO bar** at the top: the VFO tabs, the frequency, then Mode, Bandwidth (BW), Step, a Preset, the squelch and the signal meter. Everything you need while listening lives here.',
          '**Spectrum and waterfall** in the middle: the live spectrum above, the history below, each VFO drawn as a coloured passband with its letter.',
          '**Receiver settings** on the left: Source, Radio, Audio, Display and Recording. This is setup you change once in a while.',
          '**Side panel** on the right: Bookmarks, Stations and the Scanner.',
          '**Output bar** at the bottom: Signals in view, RDS, Recordings and, when available, Decoders.',
        ],
      },
      { type: 'h2', text: 'Tuning' },
      {
        type: 'p',
        text: 'Click a signal on the spectrum to move the active VFO there. The mouse wheel over the spectrum tunes by the step; with **Ctrl** (⌘ on a Mac) it changes the bandwidth, with **Shift** it shifts the passband. The wheel over the frequency axis zooms, and dragging it pans.',
      },
      {
        type: 'p',
        text: 'To type a frequency, focus the readout and press **Enter**. The entry understands units and a width: `145.5M`, `7074k`, `162.4/12.5k`. The arrow keys step the digit you are on. Press **?** for the full list of keyboard shortcuts.',
      },
      {
        type: 'p',
        text: 'The modes are **NFM** (narrow FM: two-way radio, PMR, ham repeaters), **WFM** (broadcast FM), **AM** and **SAM** (airband, shortwave broadcast), **DSB**, **USB** and **LSB** (single sideband), **CW** (Morse) and **RAW**. Picking a mode sets a sensible bandwidth; the built-in presets (Broadcast FM, Airband, 2 m / 70 cm voice, PMR446, SSB voice, CW narrow) set the bandwidth, filter and audio for a whole kind of listening in one go, never the frequency.',
      },
      { type: 'h2', text: 'Several VFOs at once' },
      {
        type: 'p',
        text: 'Press **+** next to the VFO tabs to add a VFO, up to six. A new one lands on the strongest signal no VFO covers yet, or else nearby, and copies its mode, bandwidth and squelch. All of them play together; use Mute and Solo in the VFO bar to choose what you hear. A VFO only works while its frequency is inside the capture. When you tune one outside, it goes quiet and the bar says so: re-centre the capture on it, or bring it back in.',
      },
      { type: 'h2', text: 'Sample rate and decimation' },
      {
        type: 'p',
        text: 'The sample rate (in **Source**) sets how wide a slice you capture: 2.4 MS/s shows about 2.4 MHz. Wider costs more USB bandwidth and CPU. The app offers 0.25 to 3.2 MS/s and warns above 2.56 MS/s, where many sticks start dropping samples. **Device info and USB test** measures what your stick and USB port actually manage. Decimation narrows the view inside the app for finer detail without touching the stick.',
      },
      { type: 'h2', text: 'Gain and overload' },
      {
        type: 'p',
        text: 'Gain starts on **Auto**, which suits most listening. Manual gain runs from 0 to 49.6 dB; raise it for weak signals and lower it when strong ones overload the stick. Under **Gain stages** you can set the tuner’s three amplifiers separately.',
      },
      {
        type: 'p',
        text: 'When the stick’s converter clips, the status strip shows an **Overload** badge. Overload sounds like stations appearing where they should not be, or a raised noise floor everywhere. Lower the gain first. If a strong FM broadcast or a nearby transmitter keeps causing it, a filter in front of the stick does more than any setting.',
      },
      {
        type: 'p',
        text: 'The **Correction** field fixes the stick’s crystal error in ppm. Sticks with a TCXO (the RTL-SDR Blog V3 and V4) are usually within 1 ppm and need nothing. For others, **Calibrate** in Radio tools measures the error against a signal whose frequency you trust; let the stick warm up for five minutes first.',
      },
      { type: 'h2', text: 'Squelch' },
      {
        type: 'p',
        text: 'Squelch keeps a VFO silent until a signal comes up. Set the threshold in the VFO bar, in dBFS. **Auto** puts it 6 dB above the noise it measures right now. Under **Radio** you can open the squelch on SNR instead of level, set a tail so word endings are not cut, and on NFM require a CTCSS tone so that on a shared channel you hear only one group.',
      },
      { type: 'h2', text: 'On a phone or tablet' },
      {
        type: 'p',
        text: 'On a phone the Radio view is the page: the frequency, the spectrum and the controls you use most. Settings, Bookmarks, Stations and the Scanner open as sheets from the bottom bar, and **Tune** opens a keypad with your recent frequencies and quick bands. Tap the spectrum to tune, pinch to zoom, and long-press for the actions menu. Under **Audio**, **Keep playing in the background** lets you listen with the screen off.',
      },
      {
        type: 'p',
        text: 'Looking for something to listen to? The **Stations** tab has the [EiBi schedule](/guides/eibi-schedule-browser), live amateur spots (POTA, DX Cluster and PSK Reporter) and aviation frequencies near you. [Scanner and bookmarks](/guides/rtl-sdr-scanner-bookmarks) covers the rest.',
      },
    ],
  },

  {
    slug: 'rtl-sdr-hf-reception',
    title: 'Shortwave on an RTL-SDR: the V4 upconverter, direct sampling and converters',
    description:
      'How to hear HF (below 24 MHz) on an RTL-SDR stick in the app: the Blog V4’s built-in upconverter, direct sampling on other sticks, external converters, and the antennas that make it work.',
    section: 'sdr-start',
    devices: ['rtl-sdr'],
    source: 'app',
    summary:
      'HF on a Blog V4, direct sampling on a V3 or other sticks, external converters, and the antenna side of shortwave.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '1005006546131583',
        blurb:
          'A longwire through a 9:1 unun is the cheapest antenna that really works on HF with a stick.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005002061156302',
        blurb:
          'An active loop is the quiet choice for HF on a balcony, where a longwire picks up the household noise.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'The tuner chip in an RTL-SDR stick starts at about 24 MHz. Everything below, which is most of shortwave plus mediumwave and longwave, needs a different path into the RTL2832U. The app offers three, under **Source → HF (0–28.8 MHz)**.',
      },
      { type: 'h2', text: 'RTL-SDR Blog V4: the upconverter' },
      {
        type: 'p',
        text: 'The Blog V4 has an upconverter built in. With HF on **Auto · V4 upconverter**, tune below 28.8 MHz and the app switches it in for you; tune above and it switches it out. There is nothing else to set, and you keep the normal gain controls. The device info lists HF via the upconverter from 0.5 to 28.8 MHz. The V4 offers no direct sampling, so **Auto**, **External converter** and **Off** are its only choices.',
      },
      { type: 'h2', text: 'Other sticks: direct sampling' },
      {
        type: 'p',
        text: 'Most other sticks, the RTL-SDR Blog V3 among them, can feed the antenna straight into the RTL2832U and skip the tuner. On those sticks **Auto** uses the **Q branch** below 24 MHz, which is the one the V3 and most modified sticks wire up. **Direct sampling I** and **Direct sampling Q** let you pick a branch by hand if your stick is wired the other way.',
      },
      {
        type: 'p',
        text: 'Direct sampling works, but it is a compromise. There is no tuner in front, so no tuner gain and no front-end filtering: strong stations from elsewhere in the HF range can show up as ghosts, and the noise floor is higher than on an upconverter. Under Source, **RTL digital AGC** is worth trying here (leave it off for everything else). A modest antenna often sounds better than a huge one, because there is less to overload.',
      },
      { type: 'h2', text: 'An external converter' },
      {
        type: 'p',
        text: 'An upconverter box such as the Ham It Up shifts HF up into the tuner’s range. Choose **External converter** and enter its offset in **Converter offset** (the app’s hint uses −125 MHz for a Ham It Up), and the frequencies you see and type are the real HF ones. The offset applies to the whole receiver, so switch it back to Off when you remove the converter.',
      },
      {
        type: 'note',
        text: 'If you tune lower than the chosen HF path can reach, the app moves the capture to the lowest centre it can use and tells you. With HF set to Off, nothing below 24 MHz is reachable.',
      },
      { type: 'h2', text: 'Antennas for HF' },
      {
        type: 'p',
        text: 'The small dipole from a stick kit is far too short for shortwave. What works, roughly in order of cost:',
      },
      {
        type: 'ul',
        items: [
          '**A random wire** of 5 to 20 m outdoors, fed through a **9:1 unun**, with a ground or counterpoise on the other side. Cheap, strong, and noisy if it runs past the house wiring.',
          '**A passive loop** such as the YouLoop: quiet and directional, so you can turn it to null local noise. Its output is low, which suits the V4’s upconverter better than direct sampling.',
          '**An active loop or active whip**: powered by a bias-tee, good in small spaces. The stick’s own bias-T gives 4.5 V; check that your antenna takes that voltage before you rely on it.',
        ],
      },
      {
        type: 'p',
        text: 'Most HF antennas end in a connector other than SMA, so you will need an adapter to SMA male; see the [adapters guide](/gear/adapters). Noise matters more than signal on HF: get the antenna, and the stick on a [USB extension](/gear/accessories#rtl-sdr-usb), away from chargers, monitors and the computer itself.',
      },
      {
        type: 'p',
        text: 'Once you hear shortwave, the [EiBi schedule](/guides/eibi-schedule-browser) in the Stations tab tells you who is on air, and decoders such as FT8, WSPR, CW, RTTY, NAVTEX and weather fax read many HF signals for you (see [decoders](/guides/rtl-sdr-decoders)).',
      },
    ],
    faqs: [
      {
        q: 'Which is better for shortwave, a V3 or a V4?',
        a: 'The V4. Its built-in upconverter keeps the tuner and its gain control in the path, while the V3 reaches HF by direct sampling, which has no front-end filtering and a higher noise floor.',
      },
      {
        q: 'Why do I hear stations on the wrong frequency in direct sampling?',
        a: 'Direct sampling has no filter in front of the converter, so strong signals from another part of the spectrum can fold onto the frequency you are on. A shorter antenna or a filter usually helps, and so can switching RTL digital AGC off.',
      },
    ],
  },

  {
    slug: 'rtl-sdr-recording-iq-files',
    title: 'Recording with an RTL-SDR: audio, IQ and playing IQ files',
    description:
      'Record what you hear or the raw IQ capture with an RTL-SDR in the browser: formats, folders, squelch-gated and scheduled recordings, and how to open and play an IQ file.',
    section: 'sdr-use',
    devices: ['rtl-sdr'],
    source: 'app',
    summary:
      'Audio and IQ recording, formats and file sizes, scheduled and squelch-gated recordings, and playing IQ files back.',
    body: [
      {
        type: 'p',
        text: 'There are two kinds of recording. **Audio** saves what you hear, as a normal WAV file. **IQ** saves the raw capture: the whole slice of spectrum, every signal in it, so you can play it back later and tune around in it as if it were live. **Both** does the two at once. Choose under **Recording → Record**, then press the record button in the VFO bar or the **R** key.',
      },
      { type: 'h2', text: 'Where the files go' },
      {
        type: 'p',
        text: 'Press **Choose folder** under Recording and pick a folder once; every recording is then written straight into it. Without a folder, audio recordings are kept in memory and land in Downloads when they stop, up to a 200 MB limit. **IQ captures always need a folder**, because they are large. Folder picking needs a Chromium browser.',
      },
      {
        type: 'p',
        text: 'The **File name** field sets a pattern; the frequency, mode and UTC time are filled in when a recording starts. The app never overwrites a file: if the name is taken, it writes “name (2)” and so on.',
      },
      { type: 'h2', text: 'Formats and sizes' },
      {
        type: 'table',
        columns: ['Format', 'What it is', 'Good for'],
        rows: [
          ['Audio · WAV 16-bit', 'Small, plays anywhere', 'Keeping a broadcast or a QSO'],
          ['Audio · WAV 32-bit float', 'Full dynamic range', 'Editing or decoding later'],
          ['IQ · WAV u8', 'The samples exactly as the stick sends them', 'The smallest IQ file; stops at 4 GiB'],
          ['IQ · WAV 16-bit', 'Signed 16-bit IQ', 'Programs that want 16-bit; stops at 4 GiB'],
          ['IQ · RF64', 'WAV without the 4 GiB limit', 'Long captures'],
          ['IQ · SigMF', 'Data file plus a metadata file', 'Sharing and other SDR tools'],
        ],
      },
      {
        type: 'p',
        text: 'IQ adds up fast. At 2.4 MS/s in u8 the stick produces about 4.8 MB every second, close to 17 GB an hour; the Recording panel shows the rate for your settings. Lower the sample rate if you only need a narrow band. Changing the sample rate stops an IQ capture, and a scan that hops the capture cannot run during one, because an IQ file keeps a single centre frequency.',
      },
      { type: 'h2', text: 'Recording only what matters' },
      {
        type: 'ul',
        items: [
          '**Only while squelch is open** skips the silence and writes one file per transmission. Ideal for a quiet channel.',
          '**Stop after** ends each recording on its own after the time you set.',
          '**Schedule** plans a recording for later: a start time, a duration and the VFO it records. The app tunes that VFO first. The tab must stay open, and the stick connected, for it to run.',
        ],
      },
      {
        type: 'p',
        text: 'Finished recordings appear under **Recordings** in the Output bar, where you can play audio files back.',
      },
      { type: 'h2', text: 'Opening an IQ file' },
      {
        type: 'p',
        text: 'An IQ file works like a stick that cannot retune. Open one with **Open an IQ file** on the connect card, from Recording settings, or with **Open … as source** on a finished IQ recording. You can also drop a file onto the connect card. The file is read in the browser and never uploaded. This also works where WebUSB does not, for example on an iPhone.',
      },
      {
        type: 'p',
        text: 'The app reads WAV and RF64 IQ (8-bit, 16-bit or 32-bit float, two channels), SigMF, and raw files by extension (`.bin` as 8-bit unsigned, `.raw` and `.iq` as 32-bit float), from 48 kS/s to 3.2 MS/s. It needs the centre frequency and the sample rate. SigMF and the app’s own recordings state both. For other files it guesses from the name (GQRX-style names work) and asks you to confirm; a guessed centre is marked, so check it against the spectrum.',
      },
      {
        type: 'p',
        text: 'While a file plays, a transport bar appears: play and pause, a position slider, loop, and speeds of 0.5×, 1×, 2× and 4× (you hear audio only at 1×). **K** plays and pauses, **J** and **L** jump 10 s back and forward. You can add VFOs, change modes, run the scanner over the recorded band and start decoders on the file, but you cannot tune outside the band it recorded. If the centre frequency was wrong, correct it under **Source**; the VFOs stay on the signals they are on.',
      },
      {
        type: 'note',
        text: 'Changes you make while a file plays are not saved: the file session borrows the settings of your last stick and leaves them as they were.',
      },
    ],
    faqs: [
      {
        q: 'Why does an IQ recording need a folder?',
        a: 'IQ files are large, often several megabytes per second. The app writes them straight to a folder you picked instead of holding them in memory.',
      },
      {
        q: 'Can I open recordings from SDR#, SDR++ or GQRX?',
        a: 'Usually, yes: IQ WAV and RF64 files with 8-bit, 16-bit or float samples, SigMF, and raw .bin, .raw or .iq files. If the file does not state its centre frequency or sample rate, the app takes a guess from the file name and asks you to confirm.',
      },
    ],
  },

  {
    slug: 'rtl-sdr-decoders',
    title: 'Decoders in RTL-SDR mode: what they read and how to use them',
    description:
      'An overview of the decoders in the app’s RTL-SDR mode, from FT8, CW and APRS to aircraft, ships, DAB+ and weather satellites: what each needs, how to start one, and what they never do.',
    section: 'sdr-use',
    devices: ['rtl-sdr'],
    source: 'app',
    summary:
      'What each decoder reads, sample-rate and mode needs, exports, and the limits: no voice, no decryption.',
    gear: [
      {
        gearSlug: 'rtl-sdr-antennas',
        productId: '1005008959800162',
        blurb:
          'A 1090 MHz antenna is the single biggest step up for ADS-B aircraft reception.',
      },
      {
        gearSlug: 'rtl-sdr-antennas',
        productId: '4000312002656',
        blurb:
          'The dipole kit doubles as a V-dipole for weather satellites around 137 MHz.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Decoders turn signals into text, tables, maps and pictures: Morse into letters, aircraft replies into positions on a map, a weather satellite’s pass into an image. They run in the browser on the same stream you are listening to. Open the **Decoders** tab in the Output bar (or press **D**), choose **Add decoder**, and pick one. Up to four can run at the same time.',
      },
      {
        type: 'p',
        text: 'Before the very first decoder starts, the app shows a short notice. Whether you may receive, record, export or share a given signal depends on the law where you are and on your situation, for example whether a transmission is meant for you. You decide how you use the decoders, and you are responsible for it.',
      },
      { type: 'h2', text: 'How a decoder finds its signal' },
      {
        type: 'p',
        text: 'Each decoder reads one of three things. Some read a **VFO’s audio** and need that VFO in a given mode: FT8 wants USB, CW wants CW. Some listen at **a frequency inside the capture** and set up their own channel there. A few read **the whole capture** and need a minimum sample rate. The add menu says, per decoder, what is missing: the wrong mode, a frequency outside the capture, a sample rate that is too low. On the spectrum, **Decode here** offers the decoders that usually live at that frequency.',
      },
      { type: 'h2', text: 'What is in the list' },
      {
        type: 'table',
        columns: ['Group', 'Decoders', 'Good to know'],
        rows: [
          ['Amateur radio', 'CW, RTTY, PSK31, FT8, FT4, WSPR, SSTV pictures, APRS, AX.25 packet 9600 baud, NCDXF beacons', 'FT8 and FT4 read USB audio; FT8 works in 15-second UTC slots, so keep the computer clock right. APRS positions show on a map.'],
          ['Aircraft', 'ADS-B, ACARS, VDL2, VOR and ILS ident', 'ADS-B reads the capture around 1090 MHz and needs at least 2.0 MS/s, best at 2.4. VOR is marked “Not for navigation”.'],
          ['Ships and the sea', 'AIS, DSC (VHF channel 70), DSC (MF/HF), NAVTEX', 'AIS listens to both channels near 162 MHz in one run.'],
          ['Weather and satellites', 'Weather fax (HF), Meteor-M LRPT pictures, SAME/EAS alerts (North America)', 'LRPT pass predictions use orbit data you fetch on request and the locator you saved; the picture builds up line by line.'],
          ['Broadcast', 'DAB+ digital radio', 'Needs exactly 2.048 MS/s. You can listen to a service; encrypted services are marked and not decoded.'],
          ['Tones and paging', 'CTCSS and DCS tones, DTMF, Selcall, aviation SELCAL, two-tone paging, POCSAG pagers', 'The tone decoder can set the squelch tone it heard on the VFO for you.'],
          ['Time signals', 'DCF77, MSF, WWVB, JJY, WWV/WWVH, e-CzasPL', 'Tune the station\'s exact frequency. The first time appears after two to three minutes, once two minutes agree. The long-wave stations need an HF path.'],
          ['Sensors and beacons', 'ISM sensors, 406 MHz distress beacons, 121.5 MHz distress tone', 'Weather stations and other small sensors show up as rows in a table.'],
          ['Digital two-way radio', 'DMR, TETRA, dPMR, D-STAR', 'Signalling only: talkgroups, IDs, network information. No voice.'],
        ],
      },
      { type: 'h2', text: 'What decoders never do' },
      {
        type: 'ul',
        items: [
          '**No voice from digital radio.** DMR, TETRA, dPMR and D-STAR show signalling only; the app has no voice codec.',
          '**No decryption.** Encrypted traffic is marked as encrypted and left alone, on every decoder.',
          '**No transmitting.** The stick only receives.',
        ],
      },
      { type: 'h2', text: 'Reading and keeping the results' },
      {
        type: 'p',
        text: 'Each running decoder gets a card with its status (Listening, Decoding, Outside the capture), a message rate and a choice of views: messages, a table, an image or a map, depending on the decoder. The menu exports what it has: CSV or JSON for most, KML for those with positions (and GPX for APRS, AIS and ADS-B), ADIF for FT8, FT4 and WSPR, PNG for pictures. **Add to log** copies a decoded station into the logbook.',
      },
      {
        type: 'p',
        text: 'Decoders stop when the stick disconnects. Several of them run in a background worker so the page stays responsive; a browser that cannot run workers cannot start those. Decoders also work on an [IQ file](/guides/rtl-sdr-recording-iq-files), which is a good way to try one on a recording before you sit through a live pass.',
      },
    ],
    faqs: [
      {
        q: 'Can the app decode DMR or TETRA voice?',
        a: 'No. It shows the signalling these systems send, such as IDs and network details, but it has no voice codec and never decrypts anything.',
      },
      {
        q: 'Why is a decoder greyed out in the add menu?',
        a: 'Something it needs is missing, and the menu names it: a VFO in the right mode, a frequency inside the capture, a higher or exact sample rate, or a free slot (four decoders at most).',
      },
      {
        q: 'Who is responsible for what I decode?',
        a: 'You are. What you may receive, record, export or share depends on the law where you are and on your situation, and the app leaves that decision to you.',
      },
    ],
  },

  {
    slug: 'rtl-sdr-scanner-bookmarks',
    title: 'Scanner, bookmarks and scenes in RTL-SDR mode',
    description:
      'Scan a band, a bookmark group or your own frequency list with an RTL-SDR in the browser, keep frequencies as bookmarks, save whole setups as scenes, and import lists from SDR#, SDR++ and GQRX.',
    section: 'sdr-use',
    devices: ['rtl-sdr'],
    source: 'app',
    summary:
      'Range, bookmark and list scans, thresholds and lockouts, bookmarks and groups, scenes, and importing from other SDR programs.',
    body: [
      {
        type: 'p',
        text: 'The scanner, bookmarks and stations share the side panel. Bookmarks are the frequencies you keep; the scanner watches many of them, or a whole range, for activity.',
      },
      { type: 'h2', text: 'How the scanner works' },
      {
        type: 'p',
        text: 'Because the stick captures megahertz at a time, the scanner does not step from channel to channel. It measures every channel inside the capture in one go, many times a second. Only when your channels do not fit in one capture does it hop between captures, and while it hops the spectrum pauses and the VFOs fall silent. Keep the range within the sample rate where you can, and scanning is both faster and quieter.',
      },
      {
        type: 'p',
        text: 'The scan uses the **active VFO**: when a channel opens, that VFO moves there and you hear it. When you stop, it goes back to where it was.',
      },
      { type: 'h2', text: 'Setting up a scan' },
      {
        type: 'ul',
        items: [
          '**Scan:** a **Range** (from, to and a step; the default is 144.700 to 146.000 MHz in 12.5 kHz steps), your **Bookmarks** (all, or one group), or a **List** you type, one frequency per line, such as `145.5M`, `7074k` or `162.4/12.5k`.',
          '**Threshold:** the VFO’s own squelch, **Auto** (10 dB above the noise) or a level you set in dBFS.',
          '**Dwell** and **Resume after:** how long it listens before deciding, and how long a channel must be silent before the scan moves on.',
          '**On signal:** **Stop and listen**, **Stop until I skip**, or **Log and keep scanning**.',
        ],
      },
      {
        type: 'p',
        text: 'While the scan holds a channel you can **Skip** it or **Lock out** one that is always busy (a carrier, a local noise source), and the scan passes it by from then on; lockouts are kept with your settings. The **Activity** view lists what opened and when, and the hits can be exported as CSV. A scan keeps running while you read a guide page.',
      },
      { type: 'h2', text: 'Bookmarks' },
      {
        type: 'p',
        text: 'Add a bookmark with the bookmark button in the VFO bar, the **B** key, or **+** in the Bookmarks tab. Besides the frequency, a bookmark can keep the mode, bandwidth and squelch, a group, tags, a colour and notes. **Show on the spectrum** labels it where it sits, and **Include in bookmark scans** puts it in the scanner’s bookmark list. In **Signals in view** (Output bar), **B** saves the selected signal as a bookmark.',
      },
      {
        type: 'p',
        text: 'Bookmarks are stored in this browser only. Use **Import, export** to back them up as JSON.',
      },
      { type: 'h2', text: 'Scenes: a whole setup in one click' },
      {
        type: 'p',
        text: 'A scene is a bookmark that saves the whole receiver: the capture centre, sample rate and decimation, plus every VFO with its frequency and mode. Make one for a set of airband frequencies, or for listening to several repeaters at once, and **Apply** brings it all back. Scenes are never scanned or drawn on the spectrum. You can keep up to 100.',
      },
      { type: 'h2', text: 'Importing from other programs' },
      {
        type: 'p',
        text: 'The import dialog reads the app’s own JSON, CSV, **SDR#** `frequencies.xml`, the **SDR++** frequency manager file and **GQRX** `bookmarks.csv`. Before you import, it shows how many bookmarks and groups the file holds and how many you already have. For duplicates (same frequency and name) choose **Merge**, **Replace mine** or **Skip**; replacing overwrites only what the file actually states, so a CSV without notes keeps your notes. Nothing is uploaded.',
      },
      {
        type: 'note',
        text: 'Frequencies you type in the tune sheet or the frequency field are also kept as recent tunes, up to six, so you can go back without a bookmark.',
      },
    ],
  },

  {
    slug: 'rtl-sdr-troubleshooting',
    title: 'RTL-SDR troubleshooting: busy sticks, dropped samples and overload',
    description:
      'Fix the common RTL-SDR problems in the browser: the stick does not show up or cannot be opened, the stream drops samples, signals overload, the stick disconnects, or an unknown tuner opens in basic mode.',
    section: 'sdr-start',
    devices: ['rtl-sdr'],
    source: 'app',
    summary:
      'What the connect errors mean, dropped samples and USB limits, overload, lost sticks and basic mode.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '4000693349847',
        blurb:
          'A USB extension cable moves the stick away from the computer’s noise and takes strain off its connector.',
      },
      {
        gearSlug: 'accessories',
        productId: '1005008285063310',
        blurb:
          'Clip-on ferrites on the USB and coax leads near the stick cut noise that rides along the cables.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Most RTL-SDR trouble falls into a few groups. The app’s messages name the group; here is what to do about each.',
      },
      { type: 'h2', text: 'The stick is not in the browser’s list' },
      {
        type: 'ul',
        items: [
          'Check the browser: Chrome, Edge or Opera on a computer, Chrome on Android. Safari and Firefox have no WebUSB and say so on the connect card.',
          'Try another USB port and cable, without a hub. On Android, check the OTG adapter and try a powered hub.',
          'The list only shows RTL2832U sticks with the usual USB IDs. A stick that reports something else will not appear.',
        ],
      },
      { type: 'h2', text: '“Windows is using its TV driver for this stick”' },
      {
        type: 'p',
        text: 'The browser can see the stick but cannot open it. Install WinUSB with Zadig as described in [getting started](/guides/rtl-sdr-getting-started), then plug the stick back in. On Windows this message also appears when the driver is already WinUSB but something else has the stick open: SDR#, SDR++, HDSDR, SDR Console or another tab of this app. If it comes back after Zadig, close those first, check in Zadig that WinUSB sits on Interface 0 (not Interface 1) of the device with USB ID 0BDA 2838 or 0BDA 2832, replug the stick and press **Try again**.',
      },
      { type: 'h2', text: '“The stick is busy”' },
      {
        type: 'p',
        text: 'Another program, or on Linux the `dvb_usb_rtl28xxu` kernel driver, has the stick open. Close rtl_tcp, GQRX, SDR++ or any other SDR program, or blacklist the kernel driver (the error offers to copy the command), then try again. Only one program can use the stick at a time, and that includes a second browser tab. The app shows this message on Linux. On Windows a busy stick shows as “Windows is using its TV driver for this stick” (see above), and on macOS, Android and ChromeOS as “Could not open the stick”.',
      },
      { type: 'h2', text: 'Dropped samples' },
      {
        type: 'p',
        text: 'If the stick or the USB link cannot keep up, the stream loses samples: audio stutters, the status strip shows how much is lost, and a message offers a lower sample rate. Run **Device info and USB test** to see which rates your stick and port really manage. Above 2.56 MS/s many sticks drop data; 1.8 to 2.4 MS/s is safe on most. A busy computer, a slow hub, a long passive extension or a USB isolator can all cause it. Note that USB isolators built on the common ADuM3160 chip are full-speed only and cannot carry the stream at all.',
      },
      { type: 'h2', text: 'Overload' },
      {
        type: 'p',
        text: 'The **Overload** badge means the stick’s converter is clipping. Lower the gain, or set it to Auto. If one strong source keeps doing it, usually FM broadcast or a nearby transmitter, a band-stop filter for that band works better than less gain everywhere. Moving the antenna away from the source helps too.',
      },
      { type: 'h2', text: 'The stick disconnected' },
      {
        type: 'p',
        text: 'A loose cable, a hub that runs out of power or a revoked permission stops the stream. The app shows when it happened and keeps your settings and bookmarks; a recording that was running is saved up to that moment. Plug the stick back in and press **Reconnect**: the app looks for the same stick and opens it in the same mode.',
      },
      { type: 'h2', text: '“RTL2832U found, tuner not recognised”' },
      {
        type: 'p',
        text: 'The stick answered but its tuner is not an R820T, R820T2 or R828D. **Continue with basic mode** gives you the spectrum and recording at a fixed gain, without tuning or gain control. Sticks with an E4000, FC0012, FC0013 or FC2580 tuner end up here. **Copy details** collects what the app saw if you want to report it.',
      },
      { type: 'h2', text: 'Noise everywhere' },
      {
        type: 'p',
        text: 'A raised noise floor across the whole spectrum is usually local interference, not the stick. Put the stick on a USB extension, away from the computer and its power supply, try a ferrite on the USB lead, and move the antenna outdoors or at least away from screens and chargers. Turn on **Remove DC spike** under Source if a spike sits at the centre of the spectrum.',
      },
      {
        type: 'note',
        text: 'Measuring the tuner filter (**Measure tuner filter…** under Source) is an experimental tool. It takes about 6 minutes and needs the antenna removed, or a 50-ohm terminator fitted with the bias-T off; signals from an antenna stop it.',
      },
    ],
  },

  {
    slug: 'rtl-sdr-choosing-stick-antennas',
    title: 'Choosing an RTL-SDR stick and antennas',
    description:
      'Which RTL-SDR stick to buy for this app, R820T2 or R828D, RTL-SDR Blog V3 or V4, and which antennas, filters and cables actually help on VHF, UHF and shortwave.',
    section: 'buying',
    devices: ['rtl-sdr'],
    source: 'buying',
    summary:
      'R820T2 vs R828D, Blog V3 vs V4, the antennas for each band, and the filters, LNA and cables worth buying.',
    gear: [
      {
        gearSlug: 'rtl-sdr-receivers',
        productId: '32936334224',
        blurb:
          'A tuner the app fully supports, a TCXO, a bias-T and the dipole kit in one box.',
      },
      {
        gearSlug: 'rtl-sdr-antennas',
        productId: '4000312002656',
        blurb:
          'The kit’s telescopic dipole covers most of VHF and UHF; this is the same set sold on its own.',
      },
      {
        gearSlug: 'rtl-sdr-antennas',
        productId: '1005006140614746',
        blurb:
          'A discone hears everything from 25 MHz up without retuning: the antenna for a scanner on the roof.',
      },
      {
        gearSlug: 'rtl-sdr-antennas',
        productId: '33011424874',
        blurb:
          'An LNA at the antenna end makes up for a long coax run, powered by the stick’s bias-T.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'All RTL-SDR sticks share the same Realtek RTL2832U chip that turns radio into samples. What sets them apart is the tuner chip in front of it, the crystal, and the extras around them. For this app, the tuner decides how much works.',
      },
      { type: 'h2', text: 'The tuner: what the app supports' },
      {
        type: 'table',
        columns: ['Tuner', 'Found in', 'In the app'],
        rows: [
          ['R820T / R820T2', 'RTL-SDR Blog V3, Nooelec NESDR, most generic sticks', 'Full support; HF by direct sampling'],
          ['R828D', 'RTL-SDR Blog V4', 'Full support; HF through the built-in upconverter'],
          ['R828S', 'RTL-SDR Blog V4L', 'Basic support: tuning from 24 MHz, no HF yet'],
          ['E4000, FC0012, FC0013, FC2580', 'Older and rare sticks', 'Basic mode only: spectrum and recording, no tuning or gain'],
        ],
      },
      {
        type: 'p',
        text: 'With a supported tuner the app tunes from 24 MHz to about 1.7 GHz, plus HF below that by one of the [HF paths](/guides/rtl-sdr-hf-reception).',
      },
      { type: 'h2', text: 'Blog V3 or V4' },
      {
        type: 'p',
        text: 'Both come from RTL-SDR Blog, have a TCXO (frequency within about 1 ppm, so no calibration), a 4.5 V bias-T for powering an LNA or active antenna, and a metal case that helps with noise. The difference is HF. The **V4** has a built-in upconverter, so shortwave goes through the tuner with its gain and filtering; it also switches its own notch filters against FM and DAB broadcast. The **V3** reaches HF by direct sampling, which works but is noisier and easier to overload. For VHF and UHF the two are close.',
      },
      {
        type: 'p',
        text: 'RTL-SDR Blog has ended the V4 line and now sells a **V4L** (Lite) with an R828S tuner. The app has basic support for it: it tunes from 24 MHz up as on other sticks, but HF on the V4L is not supported yet (no upconverter, no direct sampling). More will follow once owners report how theirs behaves. The V3 is still sold, also as the **V3C** with a USB-C socket.',
      },
      {
        type: 'p',
        text: 'Cheap unbranded “TV dongles” with an R820T2 also work in the app. They usually drift more (no TCXO, so use **Calibrate**), run hot, have no bias-T and use a small MCX socket instead of SMA.',
      },
      { type: 'h2', text: 'Antennas by what you want to hear' },
      {
        type: 'table',
        columns: ['You want', 'Start with', 'Then'],
        rows: [
          ['FM broadcast, airband, ham VHF/UHF, PMR', 'The telescopic dipole from the kit, extended to a quarter wave per arm', 'A discone outdoors, as high as you can'],
          ['Aircraft (ADS-B, 1090 MHz)', 'The kit dipole with short arms (about 7 cm each)', 'A dedicated 1090 MHz antenna by a window or outside'],
          ['Weather satellites (137 MHz)', 'The kit dipole as a V, arms about 53 cm, opened to 120°, lying flat', 'A QFH or turnstile antenna'],
          ['Shortwave (HF)', 'A longwire through a 9:1 unun', 'An active or passive loop if you are in town'],
        ],
      },
      {
        type: 'p',
        text: 'A dipole arm should be about a quarter wavelength long: in centimetres, roughly 7100 divided by the frequency in MHz. That gives about 49 cm at 145 MHz and about 16 cm at 446 MHz.',
      },
      { type: 'h2', text: 'Filters, LNA and cables' },
      {
        type: 'ul',
        items: [
          '**An FM broadcast stop filter** (88–108 MHz) if strong FM stations overload the stick when you listen elsewhere. The V4 switches its own notch, so it needs one less often.',
          '**An LNA** only when you have a long or lossy coax run: put it at the antenna end and power it with the stick’s bias-T. Next to strong transmitters it makes overload worse, not better.',
          '**A USB extension** to move the stick away from the computer, and **clip-on ferrites** on the leads.',
          '**A USB OTG adapter** for an Android phone, plus a powered hub if the phone cannot supply the stick.',
          '**Adapters to SMA male**, because many antennas end in BNC, SO-239 or F connectors. See the [adapters guide](/gear/adapters).',
        ],
      },
      {
        type: 'note',
        text: 'The bias-T puts 4.5 V on the antenna socket. Only switch it on with something that expects power. An antenna that shorts DC, such as a loop, a folded dipole or a DC-grounded vertical, can damage the stick. The app asks before switching it on.',
      },
      {
        type: 'p',
        text: 'Every product on the [gear pages](/gear) is tagged ATS Mini, RTL-SDR or both. The items above are on the [RTL-SDR receiver versions](/gear/rtl-sdr-receivers), [RTL-SDR antennas and filters](/gear/rtl-sdr-antennas) and [accessories](/gear/accessories#rtl-sdr-usb) pages.',
      },
    ],
    faqs: [
      {
        q: 'Which RTL-SDR stick works best with ATS Mini Controller?',
        a: 'Any stick with an R820T, R820T2 or R828D tuner gets full support. The RTL-SDR Blog V3 is the safe choice today; the V4 adds better shortwave through its built-in upconverter.',
      },
      {
        q: 'Does a cheap generic TV dongle work?',
        a: 'If it has an R820T or R820T2 tuner, yes. Expect more frequency drift than a stick with a TCXO, no bias-T and a smaller MCX antenna socket.',
      },
      {
        q: 'Do I need an LNA?',
        a: 'Usually not. An LNA helps when a long coax run loses signal between the antenna and the stick. With a short cable, or near strong transmitters, it mostly adds overload.',
      },
    ],
  },
];
