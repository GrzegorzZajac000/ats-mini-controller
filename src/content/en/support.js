// Support page (/support): contact, app help, refunds.
//
// Translation of src/content/pl/support.js (must mirror it block for block).
// The refund rules restate section 11 of the terms of service; keep them in
// step.
//
// Written impersonally or in the third person ("the Provider"), never "I".
// Rendered by src/components/DocumentPage via ProseBlocks.
import { CONTACT_EMAIL, LEGAL_ENTITY, STATEMENT_DESCRIPTOR } from '../../const/site.js';

const MAIL = `[${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL})`;
const ADDRESS = `${LEGAL_ENTITY.street}, ${LEGAL_ENTITY.postalCode} ${LEGAL_ENTITY.city}, Poland`;

export const SUPPORT_PAGE = [
  {
    type: 'p',
    text: 'Help with the app, the refund policy for support payments, and contact details.',
  },

  { type: 'h2', id: 'contact', text: 'Contact' },
  {
    type: 'p',
    text: `Contact address: ${MAIL}. Replies are given in English and Polish. Complaints and refund requests get a reply within 14 days at the latest.`,
  },
  {
    type: 'p',
    text: `The Site is run by ${LEGAL_ENTITY.name}, ${ADDRESS}, tax ID (NIP) ${LEGAL_ENTITY.nip}.`,
  },

  { type: 'h2', id: 'app-help', text: 'Help with the app' },
  {
    type: 'ul',
    items: [
      '[Guides](/guides): connecting over USB and Bluetooth, tuning, memory channels, the EiBi schedule, installing and recovering firmware.',
      '[About & FAQ](/about): requirements and answers to common questions.',
    ],
  },
  {
    type: 'p',
    text: 'A problem report is most useful with: the browser and operating system, the connection type (USB or Bluetooth), the radio\'s firmware version, the steps that lead to the problem, and the error message or a screenshot. Bugs in the radio firmware itself should be reported to the authors of the [ATS Mini project](https://github.com/esp32-si4732/ats-mini).',
  },

  { type: 'h2', id: 'payments', text: 'Payments and refunds' },
  {
    type: 'p',
    text: 'Support is accepted through Buy Me a Coffee, and card payments are processed by Stripe. The Provider has no access to the full card number.',
  },
  { type: 'h3', text: 'Getting a refund' },
  {
    type: 'ul',
    items: [
      'Within 14 days of a payment, it is refunded without any reason being needed.',
      'A payment of the wrong amount, a duplicate payment or one made without the cardholder\'s consent is refunded later too.',
    ],
  },
  {
    type: 'p',
    text: `A refund request should be sent to ${MAIL} with the date and amount of the payment and the name or nickname and email address used. The refund is issued within 14 days of the request, to the card or account used for the payment. Banks usually post it within 5–10 business days.`,
  },
  { type: 'h3', text: 'Unrecognised payment' },
  {
    type: 'p',
    text: `On a statement the payment usually appears as ${STATEMENT_DESCRIPTOR}. For a payment the cardholder does not recognise, writing to the contact address is enough. The payment will be checked and, if the cardholder did not make it, refunded. Contacting the bank straight away is also an option.`,
  },
  { type: 'h3', text: 'Buy Me a Coffee account' },
  {
    type: 'p',
    text: 'For anything about a Buy Me a Coffee account, such as logging in, notifications or supporting other creators, contact [Buy Me a Coffee help](https://help.buymeacoffee.com).',
  },

  { type: 'h2', id: 'policies', text: 'Privacy and terms' },
  {
    type: 'ul',
    items: [
      '[Privacy policy](/privacy-policy): what data is processed and what rights users have.',
      '[Terms of service](/terms-of-service): rules for using the Site, complaints and reporting illegal content.',
    ],
  },
];
