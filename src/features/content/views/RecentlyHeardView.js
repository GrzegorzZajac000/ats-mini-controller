import { MapPin } from 'lucide-react';
import { useTranslations } from 'next-intl';
import AffiliateDisclosure from '@/components/AffiliateDisclosure/AffiliateDisclosure';
import JsonLd from '@/components/JsonLd/JsonLd';
import RecentlyHeard from '@/components/RecentlyHeard/RecentlyHeard';
import Callout from '@/features/content/Callout/Callout';
import ContentPage from '@/features/content/ContentPage/ContentPage';
import PageHeader from '@/features/content/PageHeader/PageHeader';

/**
 * The community feed in the redesign: the page frame,
 * the opt-in and location copy (the contract in
 * src/app/api/heard/route.js), and the feed itself, the current UI's
 * component in the redesign's colours.
 */
export default function RecentlyHeardView({ feedGear, retentionDays, structuredData }) {
  const t = useTranslations('RecentlyHeardPage');
  const tb = useTranslations('metadata.breadcrumbs');
  const tn = useTranslations('AppShell.nav');
  return (
    <ContentPage>
      <JsonLd data={structuredData} />
      <PageHeader
        breadcrumb={[{ label: tb('home'), href: '/' }, { label: tn('tools') }, { label: tb('recentlyHeard') }]}
        eyebrow={tn('tools')}
        title={t('heading')}
        lead={t('intro')}
      />
      <Callout icon={MapPin} role="note"><p>{t('privacyNote', { days: retentionDays })}</p></Callout>
      <AffiliateDisclosure />
      <RecentlyHeard feedGear={feedGear} />
    </ContentPage>
  );
}
