import { notFound } from 'next/navigation';

// Catch-all for unknown paths under a valid locale (/en/xyz, /pl/xyz): renders
// the localized [locale]/not-found.js instead of Next's bare default 404. The
// render is a tiny static tree (three strings, no data fetching), so bogus-URL
// hits stay cheap on the Worker — unlike the heavy page trees the
// dynamicParams=false guards protect.
export default function CatchAllNotFound() {
  notFound();
}
