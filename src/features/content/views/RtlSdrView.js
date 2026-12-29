import { ArrowRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import JsonLd from '@/components/JsonLd/JsonLd';
import ContentPage from '@/features/content/ContentPage/ContentPage';
import Faq from '@/features/content/Faq/Faq';
import PageHeader from '@/features/content/PageHeader/PageHeader';
import Prose from '@/features/content/Prose/Prose';
import { withHeadingIds } from '@/functions/headingId';
import { Link } from '@/i18n/navigation';
import Button from '@/ui/Button/Button';

/** What the RTL-SDR mode does, in text a search engine can read without the app. */
export default function RtlSdrView({ content, structuredData }) {
  const tb = useTranslations('metadata.breadcrumbs');
  const tn = useTranslations('AppShell.nav');
  const { blocks } = withHeadingIds(content.body);

  return (
    <ContentPage width="reading">
      <JsonLd data={structuredData} />
      <PageHeader
        breadcrumb={[{ label: tb('home'), href: '/' }, { label: tn('learn') }, { label: content.heading }]}
        eyebrow={content.eyebrow}
        title={content.heading}
        lead={content.lead}
      >
        <div>
          <Button as={Link} href="/" variant="primary" icon={ArrowRight}>{content.cta}</Button>
        </div>
      </PageHeader>
      <Prose blocks={blocks} />
      <h2 id="rtl-sdr-faq">{content.faqHeading}</h2>
      <Faq items={content.faqs} />
    </ContentPage>
  );
}
