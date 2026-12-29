# Privacy rules for code

The published privacy policy states facts about what the app sends and stores. Code changes can make it false, so these are engineering rules, and several tests hold them.

## The rule

**Nothing is sent automatically without the visitor's consent to analytics.** Two exceptions only:

1. a "Send report" the visitor presses;
2. the record of the visitor's own consent choice (and its retry on a later visit).

No error beacons, no anonymous counters, no third-party requests outside that. `e2e/specs/shell/privacyGate.spec.mjs` checks that an undecided or refusing visitor causes zero requests to Google, `/api/client-error` or `/api/consent`.

## Consent

`src/consent/consentStore.js` holds the choice; `src/consent/vendors.js` lists the providers and a version that, when raised, asks people again. The banner is non-modal, with Reject and Accept alike. There is no marketing category.

## Analytics

- `src/analytics/track.js` is the only door: an allowlist of events and parameters; anything else is dropped.
- `src/analytics/gtag.js` is the only module that talks to Google, and it is injected only after consent. Withdrawing consent disables it and removes its cookies.
- Values are fixed words, classes or code ids. Never free text, an error message, a serial number, a location, a frequency someone listens to, or a URL fragment (the bridge's room id lives there).
- Never call `track` on hot paths (status stream, samples, tuning, decoder output).
- Every tracking handler is wrapped so that analytics can never break connecting.
- No parameter may be named `source`, `medium`, `campaign`, `term` or `content`: the analytics service reads those as the traffic source.

## Errors and reports

- Automatic client error reports (`src/reporting/clientErrors.js`) are sent only with consent, are scrubbed, and are capped per page.
- "Send report" (`src/reporting/ui/ReportDialog.js`) shows the visitor exactly the object that will be sent, and works without consent and without analytics configured.
- Report text is untrusted input wherever it is read later.

## The feed and other stored data

- The "recently heard" feed publishes a coarse locator only (a grid square of about 100 km). The finer locator is written and never read back by any response; see the header of `src/app/api/heard/route.js`.
- No route stores a client address. Payment rows hold an amount and a day, nothing about the supporter.
- Location for aviation data, satellite passes and distance stays in the browser.
- IQ files and recordings are read and written only in the browser.

## When you change what is stored or sent

Update the privacy policy in both languages (`src/content/`), bump `LEGAL_UPDATED` in `src/const/site.js`, and expect `scripts/test-integrations.mjs` and `tests/contract/privacyCopy.test.js` to tell you what else must match.
