import { TriangleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';
import AffiliateDisclosure from '@/components/AffiliateDisclosure/AffiliateDisclosure';
import GearBody from '@/components/GearBody/GearBody';
import JsonLd from '@/components/JsonLd/JsonLd';
import { DEVICE_LABELS, gearItemDevices } from '@/content/devices';
import Callout from '@/features/content/Callout/Callout';
import ContentPage from '@/features/content/ContentPage/ContentPage';
import PageHeader from '@/features/content/PageHeader/PageHeader';
import Badge from '@/ui/Badge/Badge';

/**
 * A gear buying guide in the redesign: the article frame (breadcrumb,
 * device tags, category badge, H1, lead), the affiliate disclosure, the item's warning
 * as a callout, then the guide and its product cards (the current UI's
 * GearBody, in the redesign's colours through the token bridge).
 */
export default function GearArticleView({ item, categoryLabel, snapshotById, lang, structuredData }) {
  const tb = useTranslations('metadata.breadcrumbs');
  return (
    <ContentPage width="reading">
      <JsonLd data={structuredData} />
      <PageHeader
        breadcrumb={[{ label: tb('home'), href: '/' }, { label: tb('gear'), href: '/gear' }, { label: item.title }]}
        badges={(
          <>
            {gearItemDevices(item).map(id => <Badge key={id} tone="accent">{DEVICE_LABELS[id]}</Badge>)}
            <Badge lang={lang}>{categoryLabel}</Badge>
          </>
        )}
        title={item.title}
        lead={item.lead || item.description}
        lang={lang}
      />
      <AffiliateDisclosure />
      {item.note && <Callout icon={TriangleAlert} tone="warning" role="note"><p lang={lang}>{item.note}</p></Callout>}
      <GearBody blocks={item.body} products={item.products} snapshotById={snapshotById} lang={lang} />
    </ContentPage>
  );
}
