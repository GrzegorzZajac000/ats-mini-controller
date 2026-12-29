import { notFound } from 'next/navigation';
import UiGallery from '@/features/dev/UiGallery/UiGallery';

// Design QA page for the primitives: served by `next dev` and by the
// Playwright build (NEXT_PUBLIC_UI_GALLERY=1 in `yarn e2e:build`), a 404 in
// production; never indexed.
export const metadata = {
  title: 'UI gallery',
  robots: { index: false, follow: false },
};

export default function UiGalleryPage() {
  if (process.env.NODE_ENV === 'production' && process.env.NEXT_PUBLIC_UI_GALLERY !== '1') notFound();
  return <UiGallery />;
}
