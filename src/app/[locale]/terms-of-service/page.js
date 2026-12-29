import { setRequestLocale } from 'next-intl/server';
import DocumentPage from '@/features/content/views/DocumentView';
import { documentPageMetadata } from '@/components/DocumentPage/DocumentPage';
import { getTermsOfServiceContent } from '@/content/termsOfService';

const PATH = '/terms-of-service';

/** @type {(props: { params: Promise<{ locale: string }> }) => Promise<import("next").Metadata>} */
export async function generateMetadata({ params }) {
  const { locale } = await params;
  return documentPageMetadata(locale, 'TermsOfServicePage', PATH);
}

export default async function TermsOfServicePage({ params }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { TERMS_OF_SERVICE } = getTermsOfServiceContent(locale);
  return (
    <DocumentPage
      locale={locale}
      namespace="TermsOfServicePage"
      breadcrumbKey="termsOfService"
      path={PATH}
      blocks={TERMS_OF_SERVICE}
      binding
    />
  );
}
