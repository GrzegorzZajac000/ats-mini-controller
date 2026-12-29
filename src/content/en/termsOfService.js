// Terms of service (/terms-of-service).
//
// THIS IS A TRANSLATION. src/content/pl/termsOfService.js is binding, and this
// file must mirror it block for block. Change both together and bump
// LEGAL_UPDATED in src/const/site.js on any material change.
//
// Written in the third person ("the Provider"), never "I" or "we".
// Rendered by src/components/DocumentPage via ProseBlocks.
import { CONTACT_EMAIL, LEGAL_ENTITY } from '../../const/site.js';

const MAIL = `[${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL})`;
const ADDRESS = `${LEGAL_ENTITY.street}, ${LEGAL_ENTITY.postalCode} ${LEGAL_ENTITY.city}, Poland`;

export const TERMS_OF_SERVICE = [
  {
    type: 'p',
    text: 'These terms set out the rules for using atsminiradio.com, including the ATS Mini Controller app. They are the terms of service required by Art. 8 of the Polish Act of 18 July 2002 on providing services by electronic means. They can be read, saved and printed free of charge at any time.',
  },

  { type: 'h2', id: 'provider', text: '1. Service provider and definitions' },
  {
    type: 'p',
    text: `The Site is run by ${LEGAL_ENTITY.owner}, a sole trader trading as ${LEGAL_ENTITY.name}, ${ADDRESS}, tax ID (NIP) ${LEGAL_ENTITY.nip}, registered in the Polish Central Registration and Information on Business (CEIDG). Email: ${MAIL}.`,
  },
  {
    type: 'p',
    text: '“Provider” means the entity named above, “User” means anyone using the Site, and “Site” means atsminiradio.com with all its pages and the app.',
  },

  { type: 'h2', id: 'services', text: '2. Services' },
  {
    type: 'p',
    text: 'All services are free and require no account. The Provider offers the following services by electronic means:',
  },
  {
    type: 'ol',
    items: [
      '**The ATS Mini Controller app:** controlling an ATS Mini receiver from the browser over USB or Bluetooth, including tuning, memory channels, screenshots, the spectrum scanner, the logbook and audio decoding.',
      '**RTL-SDR mode:** receiving radio signals with an RTL-SDR receiver connected over USB or from an IQ file, including the spectrum, tuning, recording, the scanner and signal decoders.',
      '**The firmware installer:** writing software to the receiver over USB.',
      '**Information content:** guides, resources, the Gear section and the About page.',
      '**Supporting data** from third parties: the EiBi station schedule, propagation and solar data, weather, and POTA, DX Cluster and PSK Reporter spots.',
      '**The “Recently heard” feed:** publishing logbook entries that the User chooses to share.',
      '**Sharing a radio:** letting people the User invites listen to the User\'s receiver in their own browsers and, if the User allows it, tune it, for one sharing session at a time.',
    ],
  },
  {
    type: 'p',
    text: 'The Site contains labelled AliExpress affiliate links. They appear next to products in the Gear section, which gear recommendations in the guides, on the resources page and next to the “Recently heard” feed also lead to. If the User buys something after clicking such a link, the Provider may earn a commission. This does not change the price the User pays.',
  },
  {
    type: 'p',
    text: 'The Site is not an official product of the ATS Mini manufacturer or of the authors of its firmware.',
  },

  { type: 'h2', id: 'requirements', text: '3. Technical requirements' },
  {
    type: 'ul',
    items: [
      'a device with internet access and an up-to-date browser with JavaScript enabled;',
      'to control a radio: a browser that supports Web Serial or Web Bluetooth, that is Chrome, Edge or Opera on a computer, Firefox 151 or newer on a computer (USB only), or Chrome on Android (Bluetooth only); Safari is not supported;',
      'an ATS Mini receiver with compatible firmware, and a USB cable or Bluetooth;',
      'for the firmware installer: a computer, a browser that supports Web Serial, and a USB connection;',
      'to share a radio: Chrome, Edge or Opera on a computer, with the radio connected to it and the radio\'s headphone output connected to an audio input of the computer; to listen to a shared radio and, if the sharing person allows it, tune it: an up-to-date browser that supports WebRTC;',
      'to remember settings: a browser that allows sites to store data.',
    ],
  },

  { type: 'h2', id: 'agreement', text: '4. Start and end of the agreement' },
  {
    type: 'p',
    text: 'The agreement for the services starts when the User begins using the Site and lasts for as long as they use it. The User can end it at any time, without giving a reason and at no cost, simply by no longer using the Site. The service of publishing an entry in the “Recently heard” feed is performed when the entry is published.',
  },
  {
    type: 'p',
    text: 'The Provider may stop providing a particular service or the whole Site, for example for technical or legal reasons. Where possible, a planned shutdown of the Site will be announced on the Site in advance.',
  },

  { type: 'h2', id: 'rules', text: '5. Rules of use' },
  { type: 'p', text: 'When using the Site, the User must not:' },
  {
    type: 'ul',
    items: [
      'provide unlawful content;',
      'publish false, invented or bulk entries in the “Recently heard” feed;',
      'disrupt the Site, get around its security measures or limits, or overload it with automated requests;',
      'use radio sharing to make broadcast programmes available to an indeterminate number of people, for example by publishing a share link together with its password;',
      'infringe the rights of others.',
    ],
  },

  { type: 'h2', id: 'moderation', text: '6. The “Recently heard” feed and content moderation' },
  {
    type: 'p',
    text: 'Publishing to the feed is voluntary. Sharing stays off until the User turns it on in the logbook or publishes a single entry.',
  },
  {
    type: 'p',
    text: 'Before an entry is saved it is checked automatically: data format, reception time (not later than the present moment and not older than 30 days), mode (AM, LSB, USB or FM) and minimum signal level. The station name is stored only if it matches the public EiBi list; otherwise the entry is published without a name. Cloudflare limits the number of requests from a single IP address. Entries are shown newest first, with no algorithmic selection or promotion.',
  },
  {
    type: 'p',
    text: 'The Provider may remove an entry that breaks the law or these terms, for example one that is false or spam. The decision is made by a person after reviewing the entry. All entries are deleted automatically after 30 days. Entries are not linked to any account or email address, so the Provider will usually have no way to tell the author that an entry was removed.',
  },

  { type: 'h2', id: 'notices', text: '7. Reporting illegal content and point of contact' },
  {
    type: 'p',
    text: `The point of contact for Users and for the authorities of EU Member States, the European Commission and the European Board for Digital Services (Arts. 11 and 12 of Regulation (EU) 2022/2065, the Digital Services Act) is ${MAIL}. Correspondence is handled in Polish and English.`,
  },
  { type: 'p', text: 'Anyone who believes the Site contains illegal content can send a report to that address. It should include:' },
  {
    type: 'ul',
    items: [
      'an explanation of why the reporter considers the content illegal;',
      'the exact location of the content: the page address and, for the “Recently heard” feed, the time and frequency of the entry;',
      'the reporter\'s name and email address (not required if the report concerns child sexual abuse offences);',
      'a statement that the reporter is acting in good faith and that the information in the report is accurate and complete.',
    ],
  },
  {
    type: 'p',
    text: 'The Provider confirms receipt, handles the report promptly, carefully and objectively, and emails its decision to the reporter. The reporter can ask for the matter to be reconsidered by writing to the same address, and can pursue their rights in court.',
  },

  { type: 'h2', id: 'risks', text: '8. Specific risks' },
  { type: 'p', text: 'As required by Art. 6 of the Act on providing services by electronic means, the Provider gives notice of the risks connected with using the Site:' },
  {
    type: 'ul',
    items: [
      '**The firmware installer writes to the receiver\'s memory.** A wrong file, a disconnected cable or a power loss during writing can leave the radio unable to start. Before writing, make the backup the installer offers and follow the guides on [installing](/guides/installing-firmware) and [backing up and recovering](/guides/firmware-backup-recovery) firmware.',
      '**Serial port and Bluetooth access** is granted by the browser only to the device the User picks. Devices the User does not recognise should not be picked.',
      '**Sharing a radio** gives anyone who has the link and the password the radio\'s sound, its readings and, if the User allows it, control of its tuning. The link lets people join until the User stops sharing or the User\'s browser stays without a connection to the Site for 2 minutes; people who have already joined keep access until the User stops sharing or closes the page, or until the session expires after those 2 minutes without a connection. The User\'s browser and the browser of each person who joins see each other\'s IP addresses. The User decides whom to give the link and the password to.',
      '**Supporting data** (schedules, propagation, weather, spots) comes from third parties. It may be incomplete or out of date and is not suitable for anything on which someone\'s safety depends.',
      '**External links** lead to other companies\' sites, which operate under their own rules.',
      '**General internet risks**, such as malware and impersonation of well-known sites (phishing). The Site never asks for account passwords or card details (it has no accounts; the only password it asks for is the one a person sharing a radio gives to their guests), and support payments are accepted only through Buy Me a Coffee.',
    ],
  },
  {
    type: 'p',
    text: 'The Site stores data on the User\'s device that it needs to work: a language cookie, app settings and a cache. Their function and purpose are described in the [privacy policy](/privacy-policy).',
  },

  { type: 'h2', id: 'liability', text: '9. Liability' },
  {
    type: 'p',
    text: 'The Site is free. The Provider takes care that it works properly but does not guarantee uninterrupted availability, compatibility with every receiver version and firmware, or the accuracy of third-party data.',
  },
  {
    type: 'p',
    text: 'The Site provides tools for receiving and decoding radio signals. The User alone is responsible for making sure that receiving, recording, exporting, sharing or otherwise using a given signal or its content is lawful where they are and in the circumstances. The Provider does not control how Users use these tools or the content they receive, and is not responsible for it.',
  },
  {
    type: 'p',
    text: 'The Provider is not liable for damage resulting from use of the Site contrary to these terms or its instructions, for the operation of third-party sites and services, or for interruptions to the Site that the Provider could not prevent. These provisions do not exclude or limit the Provider\'s liability for damage caused intentionally, or liability towards consumers to the extent the law does not allow it to be excluded or limited.',
  },

  { type: 'h2', id: 'complaints', text: '10. Complaints' },
  {
    type: 'p',
    text: `A complaint about the Site can be submitted by email to ${MAIL}. It should describe the problem. The Provider replies within 14 days of receiving the complaint, to the email address it was sent from.`,
  },
  {
    type: 'p',
    text: 'A consumer can also use out-of-court dispute resolution, for example ask a consumer organisation or the competent consumer ombudsman for help, or, in a dispute with a trader from another EU country, the European Consumer Centre.',
  },

  { type: 'h2', id: 'support', text: '11. Voluntary support' },
  {
    type: 'p',
    text: 'A User who finds the Site useful can leave a voluntary tip through Buy Me a Coffee. A tip is a thank-you for the Site, which is provided free of charge, not the price of any service. It gives no access to extra features or other benefits, and the Site works the same for everyone.',
  },
  {
    type: 'p',
    text: 'The payment is handled by Buy Me a Coffee (Publisherr Inc) and Stripe under their own terms. The Provider does not store payment card details.',
  },
  {
    type: 'p',
    text: '**Refunds.** Within 14 days of a payment, a refund can be requested without giving a reason. A payment made by mistake (for example the wrong amount or twice) or without the cardholder\'s consent is refunded after that period too. The full amount is refunded to the card or account used for the payment, within 14 days of the request. The [support page](/support) explains how to ask for a refund.',
  },
  {
    type: 'p',
    text: 'These rules do not limit the payer\'s rights towards their bank or card issuer, or any other rights they have under the law.',
  },
  {
    type: 'p',
    text: 'The Sponsors page shows an anonymous summary of payments from the last 30 days: their total and number, and the day and amount of each payment, with no supporter details. The Sponsors page and the link to it may be unavailable in some countries.',
  },

  { type: 'h2', id: 'copyright', text: '12. Copyright' },
  {
    type: 'p',
    text: 'The Site\'s content, including text, graphics and the app\'s code, is protected by copyright. It may be used within the limits of permitted use under copyright law. Other parties\' names and trademarks belong to their owners. Licences of the open-source components used are listed on the [About page](/about).',
  },
  {
    type: 'p',
    text: 'By publishing an entry in the “Recently heard” feed, the User agrees that it may be displayed on the Site and made available through the public API free of charge for as long as the entry is kept.',
  },

  { type: 'h2', id: 'personal-data', text: '13. Personal data' },
  { type: 'p', text: 'How personal data is processed is described in the [privacy policy](/privacy-policy).' },

  { type: 'h2', id: 'changes', text: '14. Changes to these terms' },
  {
    type: 'p',
    text: 'The Provider may change these terms for good reason, such as a change in the law, a change to or addition of Site features, or security. A new version applies from the day it is published on this page. Entries published and payments made earlier are governed by the version in force when they were made.',
  },

  { type: 'h2', id: 'final', text: '15. Final provisions' },
  {
    type: 'p',
    text: 'These terms are governed by Polish law. A consumer living in another country keeps the protection given by the mandatory laws of that country. Disputes with consumers are settled by the court with jurisdiction under general rules, and disputes with businesses by the court with jurisdiction over the Provider\'s registered address.',
  },
  {
    type: 'p',
    text: 'These terms are available in Polish and English. If the versions differ, the Polish version prevails. The terms apply from the date shown at the top of this page.',
  },
];
