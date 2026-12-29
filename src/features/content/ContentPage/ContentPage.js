import cx from '@/ui/cx';
import S from './ContentPage.module.scss';

/**
 * The frame of a content page: the
 * page's one <main> (the skip link's target), centred, 32 px from the header.
 * `width`: 'wide' 960 (hubs, articles with their aside), 'reading' 680, 'full'
 * 1200 (galleries).
 */
export default function ContentPage({ width = 'wide', className, children }) {
  return (
    <main id="main-content" tabIndex={-1} className={cx(S.page, S[width], className)}>
      {children}
    </main>
  );
}
