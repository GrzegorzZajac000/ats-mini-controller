// Canonical site identity, shared by layout metadata, robots/sitemap/manifest,
// JSON-LD and the OG image so every surface tells search engines and AI
// crawlers the same story (inconsistent descriptions hurt entity recognition).
// Note: the translatable title/description/keywords copy lives in the
// `metadata` i18n namespace (src/i18n/messages/en/metadata.json) since every
// importer is within the layout/manifest i18n unit.
export const SITE_URL = 'https://atsminiradio.com';
export const SITE_NAME = 'ATS Mini Controller';
// The app's source code. The licence (AGPL-3.0, section 13) asks every
// deployment to offer its users the source of the version they are using, so
// the footer and the About page link here. A modified copy must point at its
// own source instead.
export const REPO_URL = 'https://github.com/GrzegorzZajac000/ats-mini-controller';
export const AUTHOR = { name: 'Grzegorz Zajac', url: 'https://github.com/GrzegorzZajac000' };
// Public contact address. Cloudflare Email Routing forwards it to a private
// inbox (forwarding-only, with no Cloudflare-hosted mailbox behind it).
export const CONTACT_EMAIL = 'contact@atsminiradio.com';
// Voluntary support (/sponsors). Payments go through Buy Me a Coffee + Stripe.
export const BUY_ME_A_COFFEE_URL = 'https://buymeacoffee.com/gregzajac';
// The statement descriptor set in the Stripe Dashboard (Settings → Business
// details), quoted on /support and /sponsors so a supporter recognises the
// charge. Must match the Dashboard exactly; change both together.
export const STATEMENT_DESCRIPTOR = 'ATSMINIRADIO TIPS';
// Service provider and data controller named on /privacy-policy,
// /terms-of-service and /support. Polish law requires these details to be
// published (UŚUDE art. 5 ust. 2, GDPR art. 13(1)(a)); the business is
// registered in CEIDG. Stripe's account settings link to those three pages.
export const LEGAL_ENTITY = {
  name: 'WebUncle Grzegorz Zając',
  owner: 'Grzegorz Zając',
  street: 'ul. gen. Kazimierza Pułaskiego 27A/2',
  postalCode: '40-276',
  city: 'Katowice',
  nip: '9542783954',
};
// Effective date of the current privacy policy and terms of service. Bump it
// on every material change to either document.
export const LEGAL_UPDATED = '2026-12-29';
export const FIRMWARE_URL = 'https://github.com/esp32-si4732/ats-mini';
export const FIRMWARE_DOCS_URL = 'https://esp32-si4732.github.io/ats-mini/';
