// Privacy policy (/privacy-policy).
//
// THIS IS A TRANSLATION. src/content/pl/privacyPolicy.js is binding, and this
// file must say the same thing, block for block (scripts/test-integrations.mjs
// checks the shape). Change both together and bump LEGAL_UPDATED in
// src/const/site.js on any material change.
//
// Sections 3.2 and 3.11-3.13 (analytics after consent, consent log, reports)
// were checked against src/analytics, src/consent, src/reporting,
// src/app/api/{consent,client-error,report} and migrations/{consent,reports}
// on 2026-11-04.
//
// Written in the third person ("the Controller"), never "I" or "we".
// Rendered by src/components/DocumentPage via ProseBlocks.
import { CONTACT_EMAIL, LEGAL_ENTITY } from '../../const/site.js';

const MAIL = `[${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL})`;
const ADDRESS = `${LEGAL_ENTITY.street}, ${LEGAL_ENTITY.postalCode} ${LEGAL_ENTITY.city}, Poland`;

export const PRIVACY_POLICY = [
  {
    type: 'p',
    text: 'This policy explains what personal data is processed in connection with atsminiradio.com (including the ATS Mini Controller app) and voluntary support through Buy Me a Coffee: for what purpose, on what legal basis and for how long, who receives it, and what rights the people it concerns have.',
  },

  { type: 'h2', id: 'controller', text: '1. Data controller' },
  {
    type: 'p',
    text: `The controller is ${LEGAL_ENTITY.owner}, trading as ${LEGAL_ENTITY.name}, ${ADDRESS}, tax ID (NIP) ${LEGAL_ENTITY.nip} (the "Controller").`,
  },
  {
    type: 'p',
    text: `Contact for anything related to personal data: ${MAIL}.`,
  },

  { type: 'h2', id: 'summary', text: '2. In short' },
  {
    type: 'ul',
    items: [
      'The Site has no accounts, logins or forms. Analytics (Google Analytics) runs only with the user\'s consent, which can be withdrawn at any time in the cookie settings. The Site uses no advertising cookies and does not build advertising profiles.',
      'The USB and Bluetooth connection to the radio, audio, received radio signals and their decoded content, the logbook and the app settings stay on the user\'s device. The radio\'s sound and readings reach other people\'s browsers only when the user shares the radio with them (section 3.10).',
      'The Site runs on Cloudflare, which processes the user\'s IP address, among other things, with every request.',
      'A problem report reaches the Controller only when the user clicks "Send report", after being shown its full content.',
      'Some features (such as PSK Reporter spots) connect directly to other companies\' services. They are listed in section 4.',
      'When a user supports the project through Buy Me a Coffee, the Controller receives the data needed to handle the payment and keep the books.',
    ],
  },

  { type: 'h2', id: 'data', text: '3. What data is processed, why and for how long' },

  { type: 'h3', text: '3.1. Serving the Site and keeping it secure' },
  {
    type: 'p',
    text: 'When a user opens a page or the app fetches data from the server, Cloudflare handles the request on the Controller\'s behalf. This involves the IP address, the date and time, the requested address, the headers the browser sends (for example browser and operating system type, preferred language) and the country derived from the IP address.',
  },
  {
    type: 'ul',
    items: [
      '**Purpose:** delivering the Site, protecting it against attacks and abuse (for example traffic filtering, request limits and restricting access to the Sponsors page from some countries), and finding and fixing faults.',
      '**Legal basis:** Art. 6(1)(f) GDPR, the Controller\'s legitimate interest in making the Site available and keeping it secure.',
      '**Retention:** logging of invocations of the server-side application is switched off, so request addresses, headers and IP addresses do not reach its logs. The application\'s own records (Cloudflare Workers Logs) are kept for up to 3 days and hold only what the application writes itself: the outcome of scheduled jobs, errors of some routes and, with consent to analytics, the error reports (section 3.11). Technical data and security events that Cloudflare processes when handling requests, including the IP address, are kept by Cloudflare for the period its rules set for the plan the Controller uses.',
    ],
  },

  { type: 'h3', text: '3.2. Analytics (Google Analytics 4, with consent only)' },
  {
    type: 'p',
    text: 'The Site may use Google Analytics 4, but only once the user allows analytics in the cookie settings (the banner on the first visit, or the “Cookie settings” link in the footer). Without consent the browser does not load the Google Analytics script and sends nothing to Google. After consent the browser fetches the script from Google\'s servers, which then learn the user\'s IP address, and Google Ireland Limited processes the data collected on the Controller\'s behalf.',
  },
  {
    type: 'p',
    text: 'After consent, Google Analytics stores cookies in the browser that tell visits apart, valid for up to 13 months. The app then sends Google information about how the Site is used: pages viewed (the address without anything after “?” and “#”), features used, how connecting to the radio went (connection type, receiver family (ATS Mini or RTL-SDR), result, short error code, duration, the receiver model, for RTL-SDR the tuner and chip model, and the USB vendor and product ID (VID/PID) of the chosen device), where people get stuck (abandoned steps and rapid repeated clicks, described by the kind of element, never its text), technical errors (kind and short code), clicks on product links in the Gear section, and opening and sending a problem report. Google’s script also collects data of its own about the visit, the browser and the device, under Google’s terms. Frequencies, stations, callsigns, logbook entries, text from the receiver, the serial number of an RTL-SDR receiver, the names of IQ files and the content read by the decoders are never sent. Google Signals and ad personalisation are switched off, and the Controller builds no advertising profiles.',
  },
  {
    type: 'ul',
    items: [
      '**Purpose:** seeing which features are used, how connecting to the radio goes and where errors occur, so the Controller knows what to fix first, and which pages and product links are clicked.',
      '**Legal basis:** the user\'s consent, Art. 6(1)(a) GDPR. Storing cookies on the device and accessing them requires consent under Art. 399 of the Polish Electronic Communications Law of 12 July 2024. Consent can be withdrawn at any time in the cookie settings. The script then stops collecting data, and its cookies are deleted from the browser. Withdrawing consent does not affect the lawfulness of processing carried out before it was withdrawn. The Site works the same with analytics and without it.',
      '**Retention:** cookies up to 13 months, and event data in Google Analytics 14 months from collection, after which Google deletes it.',
      '**Recipient and transfer outside the EEA:** Google Ireland Limited, with possible transfer of data to the United States (section 6).',
    ],
  },

  { type: 'h3', text: '3.3. Email' },
  {
    type: 'p',
    text: `For email messages, the following is processed: the sender's email address, their name if given, the content of the message and anything else the sender chooses to send. Messages sent to ${CONTACT_EMAIL} are forwarded by Cloudflare Email Routing, which does not store them, to the Controller's mailbox in Gmail, a service provided by Google Ireland Limited.`,
  },
  {
    type: 'ul',
    items: [
      '**Purpose:** replying and corresponding, and when the message is a complaint, a refund request or a report of illegal content, also dealing with it.',
      '**Legal basis:** Art. 6(1)(f) GDPR, the Controller\'s legitimate interest in communicating with people who contact it. For reports of illegal content: Art. 6(1)(c) GDPR together with Art. 16 of Regulation (EU) 2022/2065 (the Digital Services Act).',
      '**Retention:** until the matter is closed, then until any claims connected with it become time-barred.',
    ],
  },

  { type: 'h3', text: '3.4. The “Recently heard” feed' },
  {
    type: 'p',
    text: 'The logbook is stored only in the user\'s browser. If the user turns on sharing or publishes a single entry, the app sends the server: the reception time (UTC), frequency, mode, signal readings (RSSI and SNR), the station name and the six-character Maidenhead locator of the user\'s location (a rectangle a few kilometres across).',
  },
  {
    type: 'p',
    text: 'No IP address, device identifier or account data is attached to the entry, and the Site has no accounts. The request itself is handled like any other (section 3.1). The station name is stored only if it matches the public EiBi list. The public entry shows the locator shortened to four characters, an area of roughly 150 × 110 km. No page or API response shows the full locator.',
  },
  {
    type: 'ul',
    items: [
      '**Purpose:** running the public reception feed and publishing the entry the user asked to publish.',
      '**Legal basis:** Art. 6(1)(b) GDPR, performing the electronic service the user requested.',
      '**Retention:** 30 days from the reception time. Older entries are deleted automatically every 6 hours. A deleted entry can remain for up to 7 more days in the database\'s automatic change history (Cloudflare D1 Time Travel), which exists to restore the database after a failure.',
    ],
  },
  {
    type: 'p',
    text: 'An entry contains nothing that would let the Controller work out who added it (Art. 11 GDPR). An entry the user points to, for example by giving its time and frequency, will be deleted at their request.',
  },

  { type: 'h3', text: '3.5. Voluntary support through Buy Me a Coffee' },
  {
    type: 'p',
    text: 'Support is accepted through Buy Me a Coffee, and payments are processed by Stripe. The user gives their details directly to those companies. From Buy Me a Coffee the Controller receives: the name or nickname entered, the email address, the message (if one was added), the amount, currency, date, country, transaction ID and the visibility setting of the support. In the Stripe dashboard the Controller has access to what is needed to process the payment and assess fraud risk, including the card type, the country that issued it, the last four digits of its number, and the IP address and country the payment came from. During payment, Stripe also collects information about the device and browser to help detect fraud. The Controller has no access to the full card number.',
  },
  {
    type: 'ul',
    items: [
      '**Accepting and handling the payment, including refunds and complaints.** Legal basis: Art. 6(1)(b) GDPR, performing a contract the user is party to. Retention: until the payment has been dealt with, then as in the next two points.',
      '**Tax and bookkeeping.** Legal basis: Art. 6(1)(c) GDPR, obligations under tax law. Retention: for the period those laws require, as a rule 5 years from the end of the calendar year in which the tax payment deadline passed.',
      '**Preventing fraud (such as payments with stolen cards) and handling disputes and chargebacks.** Legal basis: Art. 6(1)(f) GDPR, the Controller\'s legitimate interest in protection against fraud and in establishing, exercising or defending legal claims. Retention: until the dispute is resolved, then until the related claims become time-barred.',
    ],
  },
  {
    type: 'p',
    text: 'Buy Me a Coffee (Publisherr Inc, USA) processes the user\'s data as a separate controller, as described in its [privacy policy](https://buymeacoffee.com/privacy-policy). Stripe processes payment data partly on the Controller\'s behalf and partly, for example to prevent fraud and money laundering, as a separate controller. See the [Stripe privacy policy](https://stripe.com/privacy) for details.',
  },

  { type: 'h3', text: '3.6. Anonymous support counter' },
  {
    type: 'p',
    text: 'After each payment, Buy Me a Coffee sends the Controller\'s server a notification (webhook) with the payment details, including the supporter\'s name, email address and message. The server does not store those. It stores only the Buy Me a Coffee payment ID, the amount, currency, date and whether the payment was refunded. The Sponsors page shows the total and number of payments in the last 30 days and the day and amount of each one, with no information about supporters.',
  },
  {
    type: 'ul',
    items: [
      '**Purpose:** an anonymous summary of support on the Sponsors page.',
      '**Legal basis:** Art. 6(1)(f) GDPR, the Controller\'s legitimate interest in showing how the project is supported.',
      '**Retention:** the stored data is deleted automatically after 30 days.',
    ],
  },

  { type: 'h3', text: '3.7. Data stored on the user\'s device' },
  {
    type: 'p',
    text: 'The Site stores in the browser what the features in use need and, with consent to analytics, the Google Analytics cookies. None of it is sent to the Controller, except as described in sections 3.4, 3.11 to 3.13 and 4.',
  },
  {
    type: 'dl',
    items: [
      { term: 'Language cookie', desc: 'Remembers the Site language. Removed when the browser is closed.' },
      {
        term: 'App settings (local storage)',
        desc: 'App settings: connection type, view, light or dark appearance, recently tuned frequencies, keyboard shortcuts, dismissed hints and the hidden support card, whether the radio panel is folded away, favourite station alerts, logbook sharing, the detected radio firmware and the saved location. Kept until the user deletes them.',
      },
      {
        term: 'Cookie settings choice (local storage)',
        desc: 'The choice made in the cookie settings: whether analytics is on, the providers the user agreed to, the consent ID (after the first consent), the date of the choice and the version of the information. A consent lasts until it is changed. A refusal is remembered for 6 months, after which the banner asks again.',
      },
      {
        term: 'Consent changes waiting to be recorded (local storage)',
        desc: 'Consent changes that have not yet reached the consent log (section 3.12). They wait here to be retried at the next visit, at most 20 entries, and disappear once recorded.',
      },
      {
        term: 'Google Analytics cookies',
        desc: 'Set only after consent to analytics (section 3.2). Valid for 13 months. Deleted when consent is withdrawn.',
      },
      {
        term: 'Receiver family (local storage)',
        desc: 'Which receiver family the Controller shows (ATS Mini or RTL-SDR). Kept until the user deletes it.',
      },
      {
        term: 'RTL-SDR receivers used before (local storage)',
        desc: 'For RTL-SDR sticks the user has used before (up to 8): USB vendor and product identifiers, serial number, label, tuner type and the date of last use, so the Controller can offer the stick again. No sample data is stored. Kept until the user deletes it.',
      },
      {
        term: 'RTL-SDR settings (local storage)',
        desc: 'RTL-SDR receiver settings kept separately for each stick (identified by its USB identifiers and serial number), the tuning memories (VFOs), bookmarks, recently tuned frequencies, saved presets of receiver settings (names and settings only), recording preferences, scheduled recordings, scanner settings and the frequencies the user locked out of scans, as well as the receiver locator for the decoders\' map and whether the user acknowledged the decoders\' notice. Also the satellite orbital elements (TLE text, public data) the user pasted or fetched for satellite pass predictions, with the time they were saved and, when fetched, the satellites\' catalogue numbers and the time of the fetch. After the user runs "Measure tuner filter" for a stick, also the measured tuner-filter table of that stick and a short fingerprint of its EEPROM (the first 16 hexadecimal characters of a SHA-256 hash, used only to apply the table to the same stick; the EEPROM contents themselves are not stored). The bias-T on/off state is never stored; only the user\'s choice not to be asked about it again for a given stick. Kept until the user deletes it.',
      },
      { term: 'Station schedule (IndexedDB)', desc: 'A copy of the EiBi station schedule for offline use. Kept until deleted or the schedule is refreshed.' },
      { term: 'Logbook (IndexedDB)', desc: 'The logbook, including the user\'s notes. Kept until the user deletes it.' },
      { term: 'Favourite stations (IndexedDB)', desc: 'Favourite stations. Kept until the user deletes them.' },
      {
        term: 'Offline copies of the Site (service worker cache)',
        desc: 'Copies of files and visited pages for faster loading and offline use. Kept until the Site is updated or the user deletes them.',
      },
    ],
  },
  {
    type: 'p',
    text: 'The data in this list, except the Google Analytics cookies, is strictly necessary for the services the user requests, so it does not require consent (Art. 399(3) of the Polish Electronic Communications Law of 12 July 2024). The Google Analytics cookies require consent (section 3.2). In addition, Cloudflare may set its own cookies needed for security; they are not used for tracking. The user can delete this data at any time in the browser settings (for example by clearing site data) or block cookies. The Site will still work, but it will not remember settings or the choice made in the cookie settings, so the banner will ask again.',
  },

  { type: 'h3', text: '3.8. Location' },
  {
    type: 'p',
    text: 'Weather, sorting stations by distance, PSK Reporter spots and the logbook use the user\'s location. It can be typed in, or the browser can detect it, in which case the browser always asks for permission. Detected coordinates are rounded to two decimal places (about 1 km) and saved in the browser\'s local storage. The location leaves the device only in the situations described in sections 3.4 and 4. In RTL-SDR mode, the Aviation section uses the location only in the browser to find the nearest airports; it is neither saved nor sent. For this, the app downloads the airport lists of the 20° × 30° areas within about 250 km of that location, so these requests can indicate the location to within a few hundred kilometres. In RTL-SDR mode, the decoders\' map uses a receiver locator set by the user: typed in, or detected by the browser and rounded to a six-character Maidenhead locator (a rectangle a few kilometres across). Only the locator is saved, in the browser\'s local storage; it is used only in the browser, to draw the map and to predict satellite passes, and is never sent. The VOR decoder uses the same locator, only in the browser, to find the navigation aids near it. For this, the app downloads from this Site the navigation-aid lists of the 20° × 30° areas within about 300 km of the locator, so these requests can indicate the location to within a few hundred kilometres; without a locator it downloads nothing. The ADS-B decoder uses this locator in the same way to mark aircraft near airports: it downloads from this Site the airport lists of the 20° × 30° areas within about 600 km of the locator, so these requests too can indicate the location to within a few hundred kilometres; without a locator it downloads nothing.',
  },

  { type: 'h3', text: '3.9. Radio, audio and AI assistants' },
  {
    type: 'p',
    text: 'Communication with the receiver over USB and Bluetooth happens only between the browser and the radio. Audio is processed on the user\'s device and leaves it only when the user shares the radio (section 3.10). Recordings, screenshots, logbook exports and firmware backups are saved as files on the user\'s computer. In RTL-SDR mode, the user can open an IQ recording from their device; it is read only in the browser and is neither uploaded nor stored by the app. If the browser supports WebMCP, the app offers the browser\'s built-in AI assistant tools to read the radio status, memory channels and screenshots. What the assistant does with that data is up to its provider.',
  },

  { type: 'h3', text: '3.10. Sharing the radio with other people' },
  {
    type: 'p',
    text: 'A user of the app on a computer can share their radio with people they invite, by giving them a link valid for one sharing session and a password. The radio\'s sound, its readings (such as frequency, mode and signal strength) and, if the sharing user allows it, tuning commands then travel encrypted (WebRTC) directly between the sharing user\'s browser and the browser of each of those people or, when a direct connection cannot be made, through a Cloudflare relay server (Cloudflare Realtime TURN), which passes them on without being able to read them. Neither the Controller\'s server nor the relay server records or stores them. The password is checked between the two browsers (the CPace protocol) and never reaches the server.',
  },
  {
    type: 'p',
    text: 'Sharing involves processing the session\'s random identifier, which is part of the link, the times the browsers connect to the Controller\'s server, and the browsers\' IP addresses and ports. So that the browsers can connect, the Controller\'s server (a Cloudflare Durable Object) passes their addresses between them without storing them. The sharing browser and the browser of each invited person who joins see each other\'s IP addresses, as in any direct connection, and the sharing browser may also reveal its addresses in the local network. Cloudflare also processes the IP addresses, as a processor acting on the Controller\'s behalf: when it handles requests to the Controller\'s server, as with any other request (section 3.1), and in the relay server, when the connection goes through it, which is common on mobile networks. The relay server also processes the amount of data transferred.',
  },
  {
    type: 'p',
    text: 'While a session lasts, the Controller\'s server keeps the session identifier, a hash of a random key held by the sharing browser, random identifiers of the connected browsers with the times they connected, and the identifiers of temporary credentials for the relay server. Those credentials expire after at most 2 hours. When the sharing user stops sharing or the sharing browser stays unreachable for 2 minutes, the Controller\'s server ends the session: it revokes the credentials it still holds and deletes the session data, except the fact that the session with that identifier ended and when; that is kept for 30 days so that the link cannot be used again. No IP address, password, sound, radio reading or command is written to the session data.',
  },
  {
    type: 'ul',
    items: [
      '**Purpose:** connecting the browser of the user who shares the radio with the browsers of the people they invite, at the users\' request, and making sure a link works for one session only.',
      '**Legal basis:** Art. 6(1)(b) GDPR, performing the electronic service (sharing a radio, listening to a shared radio) that the user requested.',
      '**Retention:** the session data until the session ends; the fact that the session with a given identifier ended, and when, for 30 days. Deleted session data can remain for up to 30 more days in the automatic change history of the server\'s storage (Cloudflare Durable Objects point-in-time recovery), which exists to restore it after a failure. The Controller\'s server records (Cloudflare Workers Logs) are kept for up to 3 days, but they do not include invocations, because logging them is switched off (section 3.1). Other technical data and security events are kept as in section 3.1. Cloudflare does not state a fixed retention period for the data the relay server processes; under the [Cloudflare Data Processing Addendum](https://www.cloudflare.com/cloudflare-customer-dpa/) (Annex 1) it keeps that data for as long as processing it is necessary to perform the agreement between Cloudflare and the Controller, and at the latest until that agreement expires or is terminated.',
    ],
  },
  {
    type: 'p',
    text: 'The session and browser identifiers are random and are not linked to an account, a name or an email address. Section 7 describes how to exercise the rights concerning this data.',
  },

  { type: 'h3', text: '3.11. Automatic error reports (with consent to analytics)' },
  {
    type: 'p',
    text: 'If the user has allowed analytics, then after a technical error (for example an error in the app or a failed connection to the radio) the app sends a report to the Controller’s server. It contains: the kind and a short code of the error, the error message and the place in the app’s code where it happened, with web addresses and sharing passwords removed (in RTL-SDR mode the message is not sent), the page address, the app version, the browser family and, for a failed connection, the connection type, the receiver family (ATS Mini or RTL-SDR), the receiver model (for RTL-SDR the tuner and chip model) and the USB vendor and product ID (VID/PID) of the chosen device. The report never contains the serial number of the receiver. The app sends at most 10 reports per visit. Errors caused by browser extensions or other sites’ scripts are not sent to the server. Without consent to analytics nothing is sent.',
  },
  {
    type: 'p',
    text: 'The server checks the report and writes one line to the application\'s logs (Cloudflare Workers Logs). It does not read the IP address or the User-Agent header, and the report contains no user identifier. The request itself is handled like any other (section 3.1). A short form of the error also goes to Google Analytics (section 3.2).',
  },
  {
    type: 'ul',
    items: [
      '**Purpose:** finding and fixing errors in the app.',
      '**Legal basis:** the user\'s consent to analytics, Art. 6(1)(a) GDPR.',
      '**Retention:** up to 3 days, under the Cloudflare Workers Logs rules for the plan the Controller uses.',
    ],
  },

  { type: 'h3', text: '3.12. Consent log' },
  {
    type: 'p',
    text: 'When the user allows analytics, changes the choice or withdraws it, the app records this in a consent log on the server, in a separate Cloudflare D1 database in the EU jurisdiction. The first rejection of all categories is not recorded, because the law requires proof of consent, not of refusal. A row of the log contains: a random consent ID (a UUID created in the browser at the first consent), the time of the record set by the server, the version of the information about providers, the page language, the kind of event (consent, change, withdrawal, consent to a new provider), where the user made the choice (banner, update banner, settings dialog), whether analytics is on, and the app version. The log contains no IP address, no User-Agent header and not the text of the information the user saw. The request that records a row is handled like any other (section 3.1), so Cloudflare processes the IP address for it, but the app does not store it. The consent ID is shown in the cookie settings. If recording fails, the change waits in the browser\'s local storage until the next visit. The user\'s choice applies at once, whatever happens to the log.',
  },
  {
    type: 'ul',
    items: [
      '**Purpose:** proving that the user gave consent, and defence against claims.',
      '**Legal basis:** Art. 6(1)(c) GDPR together with Art. 7(1) and Art. 5(2) GDPR, the obligation to be able to demonstrate consent, for proving consent. Art. 6(1)(f) GDPR, the Controller\'s legitimate interest in defending against claims, for the defence.',
      '**Retention:** the newest row of a current consent is kept while the consent applies. Rows replaced by a later change are deleted 3 years after that change, and the rows of a withdrawn consent 3 years after the withdrawal. A scheduled job does the deleting every day.',
    ],
  },
  {
    type: 'p',
    text: 'The rows of the log can be found by the consent ID that the user sees in the cookie settings. Once given, the Controller can provide the rows recorded under it. The log exists to demonstrate consent, so its rows are not deleted on request before the period above ends (Art. 17(3)(e) GDPR).',
  },

  { type: 'h3', text: '3.13. Problem reports (“Send report”)' },
  {
    type: 'p',
    text: 'A user can send a problem report from the error screen, after a failed connection to the radio, with the “Report a problem” link in the footer or from the radio tools menu. A report is sent only when the user clicks “Send report”, and it works the same without consent to analytics. Before sending, the app shows the full content of the report, and the user can edit it and untick the connection log. A report contains: the source of the report, the app version, the language, the page (without query or fragment), the browser family and version and the operating system family (not the full User-Agent header), the connection type to the radio, the receiver family (ATS Mini or RTL-SDR), the USB VID/PID and the firmware family and version, for an RTL-SDR receiver also the tuner model and the chip model, the error code and stack trace, whatever the user writes in the description (up to 2000 characters) and, unless unticked, the last 200 lines of the connection log as shown in the app, including text from the receiver. In RTL-SDR mode the log holds only short fixed lines: connected, failed with a code, stream lost or recovered, with the tuner and chip model. The access details of radio sharing (room ID, passwords and keys) are removed from the whole content. The description and the log can contain data the user puts into them, so the app asks the user not to enter personal data. A report contains no email address, serial number of the radio, Bluetooth identifier, or user or consent identifier, and the server does not read the IP address or the User-Agent header.',
  },
  {
    type: 'p',
    text: 'Reports are stored in a separate Cloudflare D1 database in the EU jurisdiction. The request itself is handled like any other (section 3.1), and the server writes nothing about a report to the application\'s logs.',
  },
  {
    type: 'ul',
    items: [
      '**Purpose:** diagnosing and fixing problems the users report, in particular with connecting to radios the Controller does not own.',
      '**Legal basis:** Art. 6(1)(f) GDPR, the Controller\'s legitimate interest in fixing errors and improving how the Site works.',
      '**Retention:** 12 months from the record. Older reports are deleted automatically by a scheduled job.',
    ],
  },
  {
    type: 'p',
    text: 'The Controller does not try to identify who sent a report, and nothing in a report is meant to identify the sender: it holds no identifier of the user. The description and the log are free text, so they can contain what the user chose to write in them. Because the Controller keeps no identifier that links a report to a person, Art. 11 GDPR applies: the Controller cannot find a specific person\'s report unless the requester provides information that identifies it. Section 7 describes how to exercise rights concerning such data.',
  },

  { type: 'h3', text: '3.14. Received radio signals and their content' },
  {
    type: 'p',
    text: 'Radio signals received by the radio or the RTL-SDR receiver, and the content the app\'s decoders read from them (such as callsigns, identifiers of ships, aircraft and transmitters, positions and messages), are received, processed, recorded and exported only in the user\'s browser and on the user\'s device. Recordings and decoder exports are saved as files on the user\'s device; in RTL-SDR mode, recordings go to a folder the user chooses. The Controller does not receive these signals or their content, does not store them and has no access to them. The app does not send the content read by the decoders to the server: logbook entries added from a decoder are not published in the “Recently heard” feed (section 3.4). Other people receive only what the user chooses to share: the radio\'s sound and readings, when the user shares the radio as described in section 3.10, and files the user passes on to someone themselves.',
  },
  {
    type: 'p',
    text: 'Received signals and their content may include other people\'s data, such as identifiers or callsigns. The user alone decides, and is responsible for, whether receiving, recording, exporting or sharing a given signal or its content is lawful where they are. If the user records, saves or shares such data, they become responsible for that data; the Controller does not process it on their behalf.',
  },

  { type: 'h2', id: 'third-party-services', text: '4. Other companies\' services the browser connects to' },
  {
    type: 'p',
    text: 'Some features fetch data directly from other companies. The user\'s browser then connects to their servers, which learn at least the IP address. These companies process data under their own rules.',
  },
  {
    type: 'dl',
    items: [
      { term: 'NOAA Space Weather Prediction Center (USA)', desc: 'The IP address, while the propagation panel is open.' },
      {
        term: 'PSK Reporter',
        desc: 'The IP address and four-character locator, when the user chooses the PSK source in spots or the scanner, or shows labels on the spectrum scanner with a saved location.',
      },
      {
        term: 'AliExpress (image servers)',
        desc: 'The IP address, without the address of the page the user came from, when opening a product page in the Gear section.',
      },
      {
        term: 'AliExpress (affiliate link)',
        desc: 'Clicking a product link takes the user to the shop. AliExpress may set its own cookies to attribute a purchase to its affiliate programme.',
      },
      { term: 'GitHub', desc: 'The IP address and standard browser data, when the user clicks a firmware download link.' },
      {
        term: 'CelesTrak (USA)',
        desc: 'The IP address, when the user presses the button that fetches satellite orbital elements in RTL-SDR mode. Besides the IP address, the request carries the satellites\' catalogue numbers and the technical data every browser request sends (the site\'s domain and the browser\'s User-Agent string); it carries neither the receiver locator nor the address of the page the user came from.',
      },
    ],
  },
  {
    type: 'p',
    text: 'The EiBi schedule, solar data from hamqsl.com, POTA and DX Cluster (HamQTH) spots, and the firmware release list from GitHub are fetched by the Controller\'s server and passed on. It sends no information about the user when doing so.',
  },
  {
    type: 'p',
    text: 'Weather from the Norwegian Meteorological Institute (MET Norway) is also fetched by the Controller\'s server, while the propagation and weather panel is open and a location is saved (refreshed every 30 minutes). It passes on only the coordinates rounded to two decimal places (about 1 km), without the user\'s IP address. The response is kept in Cloudflare\'s cache under a key containing those coordinates for at most 6 hours, and the request itself is handled like any other (section 3.1).',
  },

  { type: 'h2', id: 'recipients', text: '5. Recipients of data' },
  {
    type: 'ul',
    items: [
      '**Cloudflare, Inc. (USA):** hosting, content delivery, security, the databases behind the “Recently heard” feed, the support counter, the consent log and the reports, the servers that connect the browsers of a radio sharing session, logs and email forwarding. Cloudflare processes data on the Controller\'s behalf under its Data Processing Addendum.',
      '**Google Ireland Limited (Ireland), provider of Google Analytics:** after consent to analytics it receives the data described in section 3.2 and processes it on the Controller\'s behalf.',
      '**Google Ireland Limited (Ireland), provider of Gmail:** hosts the mailbox that receives messages sent to the contact address. Google processes this data as a separate controller, as described in its [privacy policy](https://policies.google.com/privacy).',
      '**Buy Me a Coffee (Publisherr Inc, USA) and Stripe** (in the European Economic Area: Stripe Payments Europe, Limited, Ireland): handling support and payments as described in section 3.5.',
      '**Norwegian Meteorological Institute (MET Norway, Norway):** rounded coordinates needed to fetch the weather (section 4).',
      '**Participants in a radio sharing session:** the user who shares the radio and each person who joins the session receive each other\'s IP addresses, as in any direct connection (section 3.10). People who join do not receive the IP addresses of other people who join.',
      '**The accounting office** that keeps the Controller\'s books: payment data needed for bookkeeping.',
      '**Public authorities**, such as tax authorities, where the law requires it.',
    ],
  },
  { type: 'p', text: 'The Controller does not sell data or share it for marketing.' },

  { type: 'h2', id: 'outside-eea', text: '6. Transfers outside the European Economic Area' },
  {
    type: 'p',
    text: 'Cloudflare, Stripe and Google may process data in the United States. This includes data from Google Analytics (section 3.2). According to Google (its data transfer frameworks page, linked below), Google LLC is certified under the EU-US Data Privacy Framework, and where an adequacy decision does not apply Google relies on standard contractual clauses. Transfers rely on the European Commission\'s adequacy decision for the EU-US Data Privacy Framework, for companies certified under it, or on standard contractual clauses adopted by the European Commission. Buy Me a Coffee processes data in the USA as a separate controller, as described in its privacy policy.',
  },
  {
    type: 'p',
    text: 'These safeguards are publicly available: the [Data Privacy Framework list of certified organisations](https://www.dataprivacyframework.gov/list), the [Cloudflare Data Processing Addendum](https://www.cloudflare.com/cloudflare-customer-dpa/), the [Stripe Data Processing Agreement](https://stripe.com/legal/dpa), [Google\'s data transfer frameworks](https://policies.google.com/privacy/frameworks) and the [standard contractual clauses](https://eur-lex.europa.eu/eli/dec_impl/2021/914/oj) adopted by Commission Implementing Decision (EU) 2021/914.',
  },

  { type: 'h2', id: 'rights', text: '7. Users\' rights' },
  { type: 'p', text: 'Everyone whose data is processed has the right to:' },
  {
    type: 'ul',
    items: [
      'access their data and get a copy (Art. 15 GDPR);',
      'have their data corrected (Art. 16 GDPR);',
      'have their data erased (Art. 17 GDPR), except data the Controller must keep under tax law and the rows of the consent log, which prove consent and serve the defence of claims (section 3.12);',
      'restrict processing (Art. 18 GDPR);',
      'data portability for data processed to perform a contract (Art. 20 GDPR), that is, the data in sections 3.4 and 3.5;',
      'object to processing based on the Controller\'s legitimate interest (Art. 21 GDPR);',
      'withdraw consent at any time (Art. 7(3) GDPR) in the cookie settings, the “Cookie settings” link in the footer of the Site, without affecting the lawfulness of processing carried out before the withdrawal;',
      'lodge a complaint with a supervisory authority. The authority competent for the Controller is the President of the Personal Data Protection Office in Poland (Prezes UODO, ul. Stanisława Moniuszki 1A, 00-014 Warsaw, [uodo.gov.pl](https://uodo.gov.pl)); a complaint can also be lodged with the supervisory authority in the country where the person lives, works or where the infringement took place.',
    ],
  },
  {
    type: 'p',
    text: `Requests should be sent to ${MAIL}. The Controller replies within one month. In exceptional cases this can be extended by two more months, and the requester will be told if that happens.`,
  },
  {
    type: 'p',
    text: 'These rights concern data the Controller can link to a specific person: email correspondence (writing from the same address is enough) and payment data (the email address or the name or nickname used for the payment in Buy Me a Coffee must be given). Entries in the “Recently heard” feed, radio sharing sessions, Google Analytics data, error reports, problem reports and technical logs contain nothing that identifies whom they concern, so under Art. 11 GDPR the rights in Arts. 15–20 GDPR can be exercised for them only once information that identifies the data is provided, for example the time and frequency of the entry to be deleted. The rows of the consent log can be found by the consent ID shown in the cookie settings (section 3.12).',
  },

  { type: 'h2', id: 'providing-data', text: '8. Is providing data required' },
  {
    type: 'p',
    text: 'Providing data is voluntary, and consent to analytics is not a condition of using the Site. Without an IP address a page cannot technically be delivered. Without the details Buy Me a Coffee and Stripe require, a payment cannot be made, and without an email address no reply to a message can be sent.',
  },

  { type: 'h2', id: 'automated-decisions', text: '9. Automated decisions' },
  {
    type: 'p',
    text: 'The Controller makes no decisions based solely on automated processing that would produce legal effects or similarly significantly affect the user, and does not build advertising profiles. Some things do run automatically: Cloudflare\'s security features, which can block suspicious traffic; a rule that blocks the Sponsors page in some countries, based on the country derived from the IP address; and Stripe\'s payment risk assessment, which can decline a payment. Anyone who believes they were blocked by mistake can contact the Controller.',
  },

  { type: 'h2', id: 'changes', text: '10. Changes to this policy' },
  {
    type: 'p',
    text: 'The policy is updated when the Site\'s features, the services the Controller uses or the law change. The current version is always available on this page, with the date of the last change.',
  },
];
