import { ArrowRight, Cable, Radio, RadioTower, Wrench } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { getGearContent } from '@/content/gear';
import TrackedLink from '@/analytics/TrackedLink';
import Badge from '@/ui/Badge/Badge';
import S from './GearRecommendations.module.scss';

export const GEAR_ICONS = { radio: Radio, antenna: RadioTower, adapter: Cable, accessory: Wrench };

/**
 * "Recommended gear" under a guide: one card
 * per product the article names, each one link to that product on its gear
 * page. No prices and no KV reads, so guides stay static. The card text comes
 * from src/content (EN + PL), hence `lang` on the list.
 */
export default function GearRecommendations({ items, locale, lang, heading }) {
  const t = useTranslations('GuidesPage');
  if (!items?.length) return null;
  const { getGearItem, GEAR_CATEGORIES } = getGearContent(locale);
  const cards = items
    .map(({ gearSlug, productId, blurb }) => {
      const entry = getGearItem(gearSlug);
      const product = entry?.products.find(p => p.productId === productId);
      if (!product) return null;
      return { key: `${entry.slug}-${productId}`, href: `/gear/${entry.slug}#product-${productId}`, name: product.label, blurb, category: entry.category, categoryLabel: GEAR_CATEGORIES[entry.category] };
    })
    .filter(Boolean);
  if (!cards.length) return null;

  return (
    <section className={S.section} aria-labelledby="gear-heading">
      <h2 id="gear-heading" className={S.heading}>{heading ?? t('recommendedGear')}</h2>
      <ul className={S.list} lang={lang}>
        {cards.map(card => {
          const Icon = GEAR_ICONS[card.category] ?? Wrench;
          return (
            <li key={card.key} className={S.card}>
              <span className={S.iconTile} aria-hidden="true"><Icon className={S.icon} /></span>
              <span className={S.text}>
                <span className={S.titleRow}>
                  <TrackedLink internal event="gear_nav_click" params={{ placement: 'guide' }} href={card.href} className={S.link}>{card.name}</TrackedLink>
                  <Badge>{card.categoryLabel}</Badge>
                </span>
                <span className={S.blurb}>{card.blurb}</span>
              </span>
              <ArrowRight className={S.arrow} aria-hidden="true" />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
