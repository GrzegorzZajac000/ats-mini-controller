import { createNavigation } from 'next-intl/navigation';
import { routing } from './routing';

// Locale-aware wrappers around Next's navigation APIs. Use these (not
// next/link / next/navigation) for every INTERNAL link or redirect so the
// active locale prefix is applied automatically. External URLs and /api/*
// keep plain <a>/fetch.
const {
  Link: IntlLink,
  redirect,
  usePathname,
  useRouter,
  getPathname,
} = createNavigation(routing);

// Prefetch is OFF by default, deliberately — do not "fix" this back to Next's
// default. Next 16 re-schedules a prefetch for every VISIBLE <Link> whenever
// the router cache is invalidated (`pingVisibleLinks` → `isPrefetchTaskDirty`,
// vercel/next.js#93210; lazy in v15, eager since #71567). SiteHeader alone puts
// five links in the viewport of every page, so the invalidation loop never
// settles. Measured against production: ONE open tab issued 4547
// `?_rsc=` requests in 45 s (~100/s), which is the whole Workers free-plan
// 100k/day allowance in under 20 minutes — and every one of them is an RSC
// render on the Worker, billed and CPU-bound, never served from the zone cache
// (the Worker runs before it).
//
// Pass `prefetch` explicitly to opt a specific link back in, and only for a
// link that is NOT permanently in the viewport.
function Link({ prefetch = false, ...props }) {
  return <IntlLink prefetch={prefetch} {...props} />;
}

export { Link, redirect, usePathname, useRouter, getPathname };
