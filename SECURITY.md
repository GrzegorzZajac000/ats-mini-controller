# Security

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately, either way:

- GitHub: **Security → Report a vulnerability** on this repository (private vulnerability reporting);
- email: <contact@atsminiradio.com>.

Say what you found, how to reproduce it, and what an attacker gains. A proof of concept helps. You will get an answer within 7 days. Please give a fix reasonable time before you publish details.

## What is in scope

- The code in this repository and the service at `atsminiradio.com` that runs it.
- In particular: the API routes under `src/app/api/`, the Worker entry `worker.ts`, the remote bridge (`src/bridge/`), the firmware installer, and anything that could send a visitor's data somewhere without their consent.

## What is not

- Volume attacks on the live site (flooding, scraping). Do not test these against production.
- Problems in the radio's firmware: report those to the [firmware project](https://github.com/esp32-si4732/ats-mini).
- Problems in a dependency with no way to exploit them through this app: report those upstream.

## Supported versions

Only the current `main` branch, which is what the live site runs.
