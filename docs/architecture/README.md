# Architecture

How the app is built and why some things are the way they are. Read the overview first, then the part you are about to change.

| File | What it covers |
| --- | --- |
| [overview.md](overview.md) | Stack, folders, the page shell, events, performance patterns |
| [connection.md](connection.md) | Talking to an ATS Mini: transports, commands, firmware profiles, screenshots, the demo |
| [sdr.md](sdr.md) | RTL-SDR mode: engine, drivers, lazy loading, decoders, licence rules |
| [bridge.md](bridge.md) | Sharing a radio over WebRTC |
| [i18n.md](i18n.md) | Messages, namespaces, where text may go |
| [bundle-size.md](bundle-size.md) | Lazy loading rules and the traps that grow every page |
| [testing.md](testing.md) | The suites, the fakes, what they can and cannot catch |
| [deployment.md](deployment.md) | Cloudflare Workers, caches, and what lives outside the repository |
| [privacy.md](privacy.md) | Consent, analytics, error reports: the rules code must keep |

These files describe intent and constraints. For exact behaviour the code and its tests are the reference; many modules open with a comment that explains their own decisions.
