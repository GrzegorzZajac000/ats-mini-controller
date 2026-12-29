# Notice

ATS Mini Controller
Copyright © 2025–2026 Grzegorz Zając and the project's contributors.

Original project: <https://atsminiradio.com> · source: <https://github.com/GrzegorzZajac000/ats-mini-controller>

## Licence

This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. The full text is in [LICENSE](LICENSE).

It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.

In short, and without replacing the licence text: you may run, study, change and share this app. If you share a changed version, or let people use one over a network, you must offer them its complete source code under the same licence.

## Additional terms (AGPL-3.0, section 7)

The copyright holder adds these terms, which section 7 of the licence permits:

1. **Keep the credit (7b).** The app's user interface names the original project and its author: the "About" page and the "Source code" entry in the footer. A modified version must keep a reasonable author attribution in its interface: that it is based on ATS Mini Controller by Grzegorz Zając, with a link to <https://atsminiradio.com>. Copyright and licence notices in source files stay as they are.
2. **Say that it is modified (7c).** A modified version must not present itself as the original app. Mark it clearly as a different version, under a different name, in the interface and in its metadata (page titles, manifest, social cards).
3. **No rights to the name or the logo (7e).** The licence covers the code. It gives no permission to use the name "ATS Mini Controller", the domain `atsminiradio.com`, the logo, the icons or the social images to name, promote or brand another app or site, except to say truthfully where the code came from.

A request, not a condition: if you run a public copy, please keep the link to the original project's [support page](https://atsminiradio.com/sponsors). Development of this app is paid for by voluntary support.

## If you run your own copy

A copy that is deployed as it is would publish the original operator's company details, contact address and payment links as its own. Before you put a copy online, replace at least:

- `src/const/site.js`: site address, name, author, contact address, payment link, statement descriptor, `LEGAL_ENTITY`, `REPO_URL` (your own source, licence section 13);
- the legal documents in `src/content/` (privacy policy, terms of service, support terms): they describe the original service and its operator, not yours;
- `wrangler.jsonc`: the D1 database ids and the KV namespace id belong to the original deployment;
- the name, logo, icons and social images in `public/` and `src/app/`;
- the affiliate product list in `src/content/gear.js` and its tracking settings.

`docs/architecture/deployment.md` lists what a deployment needs outside the repository.

## Third-party code and data

Parts of this repository come from other projects and stay under their own licences (Apache-2.0, MIT, The Unlicense, public domain). Each such file says so in its header, and [public/third-party-licenses.txt](public/third-party-licenses.txt) lists them with their copyright notices and licence texts. The packages the app depends on are credited on the About page.

MP3 encoding uses `@breezystack/lamejs` (LGPL-3.0), unmodified, as an npm dependency.
