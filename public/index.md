# ATS Mini Controller

Free web application that remote-controls the ATS Mini (ESP32-S3 + SI4732) pocket shortwave receiver from a browser over USB (Web Serial) or Bluetooth LE (Web Bluetooth). No installation; radio traffic stays on the user's machine.

- **Live app:** <https://atsminiradio.com>
- **About & FAQ:** <https://atsminiradio.com/en/about>
- **Guide:** <https://atsminiradio.com/en/guides>
- **Firmware installer:** <https://atsminiradio.com/en/firmware>
- **Resources:** <https://atsminiradio.com/en/resources>
- **Gear:** <https://atsminiradio.com/en/gear>
- **Support:** <https://atsminiradio.com/en/support>
- **Privacy policy:** <https://atsminiradio.com/en/privacy-policy>
- **Terms of service:** <https://atsminiradio.com/en/terms-of-service>
- **Machine-readable overview:** <https://atsminiradio.com/llms.txt>

## Features

Remote tuning with automatic band/mode switching, bandwidth/step/AGC/volume control, 99 memory slots with upload verification, offline EiBi shortwave schedule browser, spectrum scanner with RSSI/SNR charts, display screenshots, firmware theme editor, audio streaming, and solar propagation/weather widgets.

An experimental RTL-SDR mode turns an RTL2832U USB stick into a browser-based receiver over WebUSB: spectrum and waterfall, several VFOs, audio and IQ recording, IQ file playback, a scanner and decoders. No rtl_tcp or network source; encrypted traffic is never decrypted.

A [firmware installer](https://atsminiradio.com/en/firmware) writes new firmware to the radio over USB straight from the browser: it reads the hardware variant off the chip's eFuse, checks the release archive against it, and offers a full flash backup before writing. USB only — Bluetooth cannot reach the bootloader.

## Requirements

Chrome, Edge or Opera on desktop (USB + Bluetooth), Firefox 151 (May 2026) or newer on desktop (USB only) or Chrome on Android (Bluetooth only). Works with the official ATS Mini firmware (USB remote works on older versions; Bluetooth LE and fast tuning need 2.34+), the ATS Mini Monster fork, and H. J. Berndt's firmware. The official firmware and the Monster fork are detected automatically; Berndt's is only used after you confirm it. See [Alternative firmware](https://atsminiradio.com/en/guides/alternative-firmware).
