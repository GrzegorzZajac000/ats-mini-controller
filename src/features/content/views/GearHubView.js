import { Fragment } from 'react';
import { useTranslations } from 'next-intl';
import AffiliateDisclosure from '@/components/AffiliateDisclosure/AffiliateDisclosure';
import JsonLd from '@/components/JsonLd/JsonLd';
import { DEVICE_LABELS, gearItemDevices } from '@/content/devices';
import { getGearContent } from '@/content/gear';
import ContentPage from '@/features/content/ContentPage/ContentPage';
import { GEAR_ICONS } from '@/features/content/GearRecommendations/GearRecommendations';
import PageHeader from '@/features/content/PageHeader/PageHeader';
import { Link } from '@/i18n/navigation';
import Badge from '@/ui/Badge/Badge';
import ToolCard from '@/ui/ToolCard/ToolCard';
import S from './GearHubView.module.scss';

// The hub's two sections, in page order: the receivers, then the rest. The
// second takes every other category, so a new one can never fall off the hub.
const GROUPS = [
  { id: 'receivers', has: category => category === 'radio' },
  { id: 'accessories', has: category => category !== 'radio' },
];

/**
 * The gear hub in the redesign: the page frame of the Learn pages,
 * the affiliate disclosure, and one tool card per buying
 * guide, its device tags (ATS Mini, RTL-SDR) above the description. The
 * cards sit under two headings: the receivers themselves, then everything
 * else (antennas, adapters, accessories). Static: prices live on the guides
 * themselves.
 */
export default function GearHubView({ locale, lang, structuredData }) {
  const t = useTranslations('GearPage');
  const tc = useTranslations('Content');
  const tb = useTranslations('metadata.breadcrumbs');
  const { GEAR_ITEMS, GEAR_CATEGORIES } = getGearContent(locale);
  return (
    <ContentPage>
      <JsonLd data={structuredData} />
      <PageHeader
        breadcrumb={[{ label: tb('home'), href: '/' }, { label: tb('gear') }]}
        eyebrow={tb('gear')}
        title={t('heading')}
        lead={<p>{t.rich('intro', { guides: chunks => <Link href="/guides">{chunks}</Link> })}</p>}
      />
      <AffiliateDisclosure />
      {GROUPS.map(group => {
        const items = GEAR_ITEMS.filter(item => group.has(item.category));
        if (items.length === 0) return null;
        const headingId = `gear-${group.id}`;
        return (
          <section key={group.id} className={S.section} aria-labelledby={headingId}>
            <h2 id={headingId} className={S.sectionTitle}>{t(`sections.${group.id}`)}</h2>
            <ul className={S.grid} lang={lang}>
              {items.map(item => (
                <li key={item.slug}>
                  <ToolCard
                    href={`/gear/${item.slug}`}
                    icon={GEAR_ICONS[item.category]}
                    title={item.title}
                    description={(
                      <>
                        <span className={S.tags}>
                          <span className={S.srOnly}>{tc('devices.label')}: </span>
                          {gearItemDevices(item).map(id => <Fragment key={id}><Badge tone="accent">{DEVICE_LABELS[id]}</Badge>{' '}</Fragment>)}
                        </span>
                        {`${GEAR_CATEGORIES[item.category]} · ${item.description}`}
                      </>
                    )}
                  />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </ContentPage>
  );
}
