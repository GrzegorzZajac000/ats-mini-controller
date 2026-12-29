import { ArrowRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import TrackedLink from '@/analytics/TrackedLink';
import ToolCard from '@/ui/ToolCard/ToolCard';
import { GEAR_ICONS } from '../GearRecommendations/GearRecommendations';
import S from './GearTeaserCard.module.scss';

// The four gear guides (mirrors src/content/gear.js GEAR_ITEMS).
const ITEMS = [
  { slug: 'antennas', key: 'antennas', category: 'antenna' },
  { slug: 'adapters', key: 'adapters', category: 'adapter' },
  { slug: 'accessories', key: 'accessories', category: 'accessory' },
  { slug: 'ats-mini-radio', key: 'radio', category: 'radio' },
];

/** "Radio gear we recommend": four tool cards and a link to all gear. Static, no KV. */
export default function GearTeaserCard() {
  const t = useTranslations('GearTeaser');
  const tc = useTranslations('Content.gear');
  return (
    <section className={S.card} aria-labelledby="gear-teaser">
      <h2 id="gear-teaser" className={S.heading}>{t('heading')}</h2>
      <p className={S.intro}>{t('intro')}</p>
      <ul className={S.grid}>
        {ITEMS.map(item => (
          <li key={item.slug}>
            <ToolCard href={`/gear/${item.slug}`} icon={GEAR_ICONS[item.category]} title={t(`items.${item.key}.title`)} description={t(`items.${item.key}.blurb`)} prefetch={false} trackEvent="gear_nav_click" trackParams={{ placement: 'resources' }} />
          </li>
        ))}
      </ul>
      <TrackedLink internal event="gear_nav_click" params={{ placement: 'resources' }} href="/gear" className={S.all} prefetch={false}><ArrowRight className={S.allIcon} aria-hidden="true" />{tc('browseAll')}</TrackedLink>
    </section>
  );
}
