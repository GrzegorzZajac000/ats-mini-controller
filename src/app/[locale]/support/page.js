import { setRequestLocale } from 'next-intl/server';
import DocumentPage from '@/features/content/views/DocumentView';
import { documentPageMetadata } from '@/components/DocumentPage/DocumentPage';
import { getSupportContent } from '@/content/support';

const PATH = '/support';

/** @type {(props: { params: Promise<{ locale: string }> }) => Promise<import("next").Metadata>} */
export async function generateMetadata({ params }) {
  const { locale } = await params;
  return documentPageMetadata(locale, 'SupportPage', PATH);
}

export default async function SupportPage({ params }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { SUPPORT_PAGE } = getSupportContent(locale);
  return (
    <DocumentPage
      locale={locale}
      namespace="SupportPage"
      breadcrumbKey="support"
      path={PATH}
      blocks={SUPPORT_PAGE}
    />
  );
}
