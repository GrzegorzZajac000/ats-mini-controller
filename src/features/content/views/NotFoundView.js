import { ArrowRight, BookOpen, CircuitBoard, GraduationCap, Info, Layers } from 'lucide-react';
import { useTranslations } from 'next-intl';
import ContentPage from '@/features/content/ContentPage/ContentPage';
import OffAirDisplay from '@/features/content/StatusPage/OffAirDisplay';
import SearchSiteButton from '@/features/content/StatusPage/SearchSiteButton';
import { Link } from '@/i18n/navigation';
import Button from '@/ui/Button/Button';
import ListRow from '@/ui/ListRow/ListRow';
import S from '@/features/content/StatusPage/StatusPage.module.scss';

/**
 * 404 in the redesign: a radio
 * display tuned to 404.000 kHz with no signal (decorative), what happened,
 * three ways on (controller, guides, search) and four popular pages.
 */
export default function NotFoundView() {
  const t = useTranslations('NotFoundPage');
  const tc = useTranslations('Content.notFound');
  const tn = useTranslations('AppShell.nav');
  const popular = [
    ['/guides/connecting-usb-bluetooth', GraduationCap, tc('gettingStarted')],
    ['/firmware', CircuitBoard, tn('firmware')],
    ['/resources', Layers, tn('resources')],
    ['/about', Info, tn('about')],
  ];
  return (
    <ContentPage width="wide" className={S.page}>
      <OffAirDisplay />
      <h1 className={S.title}>{t('heading')}</h1>
      <p className={S.text}>{t('description')}</p>
      <div className={S.actions}>
        <Button as={Link} href="/" variant="primary" icon={ArrowRight}>{tc('home')}</Button>
        <Button as={Link} href="/guides" icon={BookOpen}>{tc('guides')}</Button>
        <SearchSiteButton label={tc('search')} />
      </div>
      <nav className={S.popular} aria-labelledby="not-found-popular">
        <h2 id="not-found-popular" className={S.popularTitle}>{tc('popular')}</h2>
        <ul className={S.popularList}>
          {popular.map(([href, icon, label]) => <li key={href}><ListRow href={href} icon={icon} label={label} /></li>)}
        </ul>
      </nav>
    </ContentPage>
  );
}
