'use client';

import { ArrowRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import TrackedLink from '@/analytics/TrackedLink';
import S from './RecentlyHeard.module.scss';

// One affiliate card in the community feed.
//
// WHY THIS IS NOT A <ProductCard /> — decided explicitly, not discovered.
//
// ProductCard is an `async` server component that RENDERS a snapshot passed to
// it; the KV read itself happens in /gear/[slug]/page.js's loadSnapshotMap(),
// at REQUEST time, which is why that page carries
// `export const dynamic = 'force-dynamic'`. This page must stay prerendered
// (see the header of ../../app/[locale]/recently-heard/page.js: a dynamic page
// here re-renders on the Worker for every visitor, the project's documented
// exceededCpu vector), so no request-time read is available to feed it.
//
// A build-time read is not an escape either: MEASURED — a probe build logged
// `kv=null` for all four locales, because getGearKv() resolves the binding off
// the Cloudflare request context. At build time the snapshot is not stale, it
// is absent.
//
// Composition is the second, independent blocker, and it is narrower than
// "server components cannot appear under a client component" — they can, when
// a SERVER parent passes them down as children or props. What cannot happen is
// what this feed needs: the cards are placed at positions computed IN THE
// BROWSER from the filtered row set, so the server cannot know how many to
// render or where, and a client component may not import and render an async
// server component itself.
//
// So this follows the RecommendedGear precedent instead, whose own comment says
// it plainly: "No prices, no images and no KV reads here — the guide pages stay
// fully static." The card names the product and links to `#product-<id>` on
// /gear/<slug>, the anchor ProductCard renders, so the reader lands on the real
// card with the live price, the image and the affiliate link — which is also
// where the commission is. Linking straight to the plain `sourceUrl` from here
// would be outbound, static-safe and worth nothing: without the KV snapshot
// there is no `promotion_link`, so it would send the reader to AliExpress with
// no affiliate attribution at all.
//
// TWO CONSEQUENCES OF THAT CHOICE, both deliberate:
//   - NO `rel="sponsored nofollow"`. An outbound affiliate link would need
//     it; this link is INTERNAL, to our own /gear page.
//     `nofollow` on an internal link asks crawlers not to follow us to our own
//     content, which fights the site's own SEO, and `sponsored` marks a link as
//     the paid one when the paid one is on the destination card — where
//     ProductCard already carries `rel="sponsored nofollow noopener noreferrer"`.
//     RecommendedGear links the same way with no rel.
//   - NO `referrerPolicy="no-referrer"`, because there is no image: that
//     hardening exists for hotlinked *.alicdn.com URLs, which only come from
//     the KV snapshot this card does not read.
//
// The visible "Sponsored" badge stays regardless, and it is a WORD rather than
// a colour or an icon (WCAG 1.4.1). The material connection is what has to be
// disclosed, and it exists whether the click leaves the site here or one page
// later. It sits INSIDE the link and first, so a screen reader announces
// "Sponsored, <product>" in reading order without needing a landmark. The
// page-level <AffiliateDisclosure /> carries the full statement.
export default function FeedGearCard({ gear }) {
  const t = useTranslations('RecentlyHeardPage');

  return (
    // `prefetch={false}` IS LOAD-BEARING and is the one place this component
    // departs from the RecommendedGear precedent cited above, which does not
    // set it. The destination is /gear/[slug], a force-dynamic route: a
    // prefetch is an uncached RSC render on the Worker. RecommendedGear can
    // afford that because a guide page shows a handful of cards once; a
    // saturated 200-row feed carries twenty, so leaving it on would fire up to
    // twenty Worker renders during a single scroll — the exact CPU vector the
    // rest of this file's header argues about. Do not remove it to "match the
    // precedent".
    <TrackedLink internal event="gear_nav_click" params={{ placement: 'recently_heard' }} className={S.gearCard} href={gear.href} prefetch={false}>
      <span className={S.gearBadge}>{t('gear.sponsored')}</span>
      {/* `lang` only on the content-derived parts: the badge above comes from
          src/i18n/messages and is genuinely in the page's locale, while
          src/content ships EN + PL only, so DE/IT render English here
          (WCAG 3.1.2 — the same split RecommendedGear makes). */}
      <span className={S.gearName} lang={gear.lang}>
        {gear.label}
        <ArrowRight className={S.gearArrow} size={14} aria-hidden='true' />
      </span>
      <span className={S.gearDesc} lang={gear.lang}>
        {gear.description}
      </span>
    </TrackedLink>
  );
}
