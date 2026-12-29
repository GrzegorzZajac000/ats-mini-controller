# ATS Mini Controller

A web app that controls a radio from the browser: an [ATS Mini](https://esp32-si4732.github.io/ats-mini/) pocket receiver over USB or Bluetooth, or an RTL-SDR stick over USB. Nothing to install, no drivers on most systems, no account.

**Live app: <https://atsminiradio.com>** · no radio at hand? Press **Try it without a radio** on the start page.

![The controller with a radio connected](public/images/app/controller-en.webp)

## What it does

**ATS Mini** (ESP32-S3 + SI4732 receiver, [firmware](https://github.com/esp32-si4732/ats-mini) 2.33 and newer, and several forks)

- Tuning, band, mode, step, bandwidth, AGC, volume, backlight, sleep, from buttons or the keyboard.
- Type a frequency and the app drives the radio there, switching band and mode on the way.
- Memory slots: read, edit, name, upload with read-back, save to a file.
- Shortwave schedules (EiBi): what is on the air now, by language and distance, one press to tune or to save.
- Spectrum scanner and Seek, with one press to tune to a peak.
- The radio's screen in the browser, a screenshot gallery, a theme editor.
- Decoders for the radio's audio: CW, RTTY, FT8, SSTV.
- Logbook with ADIF/CSV export, POTA and DX cluster spots, PSK Reporter, solar data and weather.
- Firmware installer: downloads the right build, checks it, writes it, keeps your settings.
- Share the radio: a link and a password let up to ten people listen and, if you allow it, tune.

**RTL-SDR** (RTL2832U sticks with R820T / R828D tuners, RTL-SDR Blog V4 included; experimental)

- Spectrum and waterfall, up to six receivers at once inside the captured band, AM / FM / SSB / CW.
- Scanner, bookmarks, scenes, band plan, RDS.
- Recording of audio and IQ; IQ files (WAV, RF64, SigMF, raw) open as a source and play back.
- Decoders, among them ADS-B, AIS, APRS, ACARS, VDL2, POCSAG, DSC, NAVTEX, WEFAX, FT8/FT4, WSPR, DAB, Meteor LRPT, RDS, time signals.
- All signal processing runs in your browser.

The interface is in English, Polish, German and Italian.

## Which browser

| Browser | ATS Mini, USB | ATS Mini, Bluetooth | RTL-SDR |
| --- | --- | --- | --- |
| Chrome, Edge, Opera on a computer | yes | yes | yes |
| Chrome on Android | no | yes | yes, with a USB-C OTG adapter |
| Firefox 151 or newer on a computer | yes | no | no |
| Safari, any iPhone or iPad browser | no | no | no |

The browser features behind this (Web Serial, Web Bluetooth, WebUSB) work only over HTTPS or on `localhost`, and only after you press a button.

On the radio: *Settings → USB Port → Ad hoc* for USB, *Settings → Bluetooth → Ad hoc* for Bluetooth. Bluetooth and fast tuning need firmware 2.34 or newer.

## Run it locally

You need Node 26 (the version in `.nvmrc`) and Corepack. Node 25 and later come without Corepack, so install it once.

```bash
nvm use                      # or any Node >= 26.15.1
npm install --global corepack
corepack enable              # makes `yarn` the Yarn 4 this repo pins
yarn install
yarn dev                     # http://localhost:3000
```

No Cloudflare account, no keys and no `.env` are needed for that. Without them the app runs with analytics off; the routes that need a database or a secret (`/api/heard`, `/api/sponsors`, gear prices, reports) answer 503 and the pages that use them show their empty or error state. Everything that talks to a radio works.

You do not need a radio either: the demo simulates an ATS Mini, and the test suites bring their own fake ATS Mini and fake RTL-SDR stick.

```bash
yarn lint          # ESLint
yarn test          # plain-Node suites + Vitest
yarn build         # production build
yarn e2e:build && yarn e2e   # Playwright, against its own build (first: yarn playwright install chromium)
yarn gate          # everything above and more, one log per step in .gate/
```

## Contributing

Bug reports, translations, device support, decoders and guides are all welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md); the code is described in [docs/architecture/](docs/architecture/README.md).

Security problems: see [SECURITY.md](SECURITY.md), not a public issue.

## Running your own copy

You may. Two things first:

- A copy deployed as it is would show the original operator's company details, contact address and payment links as its own. [NOTICE.md](NOTICE.md) lists what to replace.
- Please do not use the name "ATS Mini Controller", the logo or the look of `atsminiradio.com` in a way that makes your copy pass for the original. Give it its own name, and keep the credit to this project.

Hosting is Cloudflare Workers through OpenNext; [docs/architecture/deployment.md](docs/architecture/deployment.md) describes the pieces.

## Licence

[GNU Affero General Public License, version 3 or later](LICENSE), with the additional terms in [NOTICE.md](NOTICE.md): keep the author credit, mark modified versions as modified, no rights to the name or logo. If you let people use a modified version over a network, you must offer them its source.

Third-party code and data keep their own licences: [public/third-party-licenses.txt](public/third-party-licenses.txt).

## Related

- [ats-mini firmware](https://github.com/esp32-si4732/ats-mini) and its [documentation](https://esp32-si4732.github.io/ats-mini/)
- [EiBi shortwave schedules](http://www.eibispace.de/)

Not affiliated with the ATS Mini firmware project or with any hardware maker. Radio traffic stays between your browser and your radio.

If the app is useful to you, you can [support its development](https://atsminiradio.com/sponsors).
