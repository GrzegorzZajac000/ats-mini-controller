import { setRequestLocale } from 'next-intl/server';
import DocumentPage from '@/features/content/views/DocumentView';
import { documentPageMetadata } from '@/components/DocumentPage/DocumentPage';
import { getPrivacyPolicyContent } from '@/content/privacyPolicy';

const PATH = '/privacy-policy';

/** @type {(props: { params: Promise<{ locale: string }> }) => Promise<import("next").Metadata>} */
export async function generateMetadata({ params }) {
  const { locale } = await params;
  return documentPageMetadata(locale, 'PrivacyPolicyPage', PATH);
}

export default async function PrivacyPolicyPage({ params }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { PRIVACY_POLICY } = getPrivacyPolicyContent(locale);
  return (
    <DocumentPage
      locale={locale}
      namespace="PrivacyPolicyPage"
      breadcrumbKey="privacyPolicy"
      path={PATH}
      blocks={PRIVACY_POLICY}
      binding
    />
  );
}
