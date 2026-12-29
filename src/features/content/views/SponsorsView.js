import { BookOpen, Coffee, Heart, Info, Lock, Undo2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import JsonLd from '@/components/JsonLd/JsonLd';
import { BUY_ME_A_COFFEE_URL, STATEMENT_DESCRIPTOR } from '@/const/site';
import ContentPage from '@/features/content/ContentPage/ContentPage';
import PageHeader from '@/features/content/PageHeader/PageHeader';
import SupportSummary from '@/features/content/SupportSummary/SupportSummary';
import { Link } from '@/i18n/navigation';
import Button from '@/ui/Button/Button';
import S from './SponsorsView.module.scss';

/**
 * Sponsors in the redesign:
 * the ask and the Buy me a coffee button, the anonymous 30-day summary, and
 * what to know before paying. Geo-gated by a Cloudflare WAF rule.
 */
export default function SponsorsView({ structuredData }) {
  const t = useTranslations('SponsorsPage');
  const tb = useTranslations('metadata.breadcrumbs');
  const tf = useTranslations('AppShell.footer');
  const facts = [
    [Heart, t('facts.voluntary')],
    [Lock, t('facts.anonymous')],
    [Undo2, t.rich('facts.refunds', { support: chunks => <Link href="/support">{chunks}</Link> })],
    [Info, t('facts.statement', { descriptor: STATEMENT_DESCRIPTOR })],
    [BookOpen, t.rich('facts.policies', {
      terms: chunks => <Link href="/terms-of-service">{chunks}</Link>,
      privacy: chunks => <Link href="/privacy-policy">{chunks}</Link>,
    })],
  ];

  return (
    <ContentPage>
      <JsonLd data={structuredData} />
      <PageHeader
        breadcrumb={[{ label: tb('home'), href: '/' }, { label: tf('project') }, { label: tb('sponsors') }]}
        eyebrow={tb('sponsors')}
        eyebrowTone="support"
        title={t('heading')}
        lead={t('intro')}
      >
        <div className={S.cta}>
          <Button as="a" href={BUY_ME_A_COFFEE_URL} rel="noopener" variant="support" icon={Coffee}>{t('cta')}</Button>
          <p className={S.ctaNote}>{t('ctaNote')}</p>
        </div>
      </PageHeader>

      <div className={S.columns}>
        <SupportSummary />
        <section className={S.facts} aria-labelledby="sponsors-facts">
          <h2 id="sponsors-facts" className={S.factsTitle}>{t('factsHeading')}</h2>
          <ul className={S.factList}>
            {facts.map(([Icon, text], i) => (
              <li key={i}><Icon className={S.factIcon} aria-hidden="true" /><span>{text}</span></li>
            ))}
          </ul>
        </section>
      </div>
    </ContentPage>
  );
}
