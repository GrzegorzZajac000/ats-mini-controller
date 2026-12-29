import NotFoundView from '@/features/content/views/NotFoundView';
import { getTranslations } from 'next-intl/server';

// Custom 404. Its main job (beyond the friendlier page) is METADATA: the root
// layout declares a self-referencing canonical to `/` and index:true robots,
// both of which the not-found route would otherwise inherit — so the built
// _not-found.html pointed its canonical at the home page and carried a
// contradictory index directive. Overriding here removes the canonical and marks
// the 404 noindex.
export async function generateMetadata() {
  const t = await getTranslations('NotFoundPage');

  return {
    title: t('metaTitle'),
    robots: { index: false, follow: false },
    alternates: { canonical: null },
  };
}

export default function NotFound() {
  return <NotFoundView />;
}
