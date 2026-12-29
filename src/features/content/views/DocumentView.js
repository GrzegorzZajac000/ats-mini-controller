import { Globe } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import JsonLd from '@/components/JsonLd/JsonLd';
import { LEGAL_UPDATED } from '@/const/site';
import { contentLang } from '@/content/contentLocale';
import ContentPage from '@/features/content/ContentPage/ContentPage';
import PageHeader from '@/features/content/PageHeader/PageHeader';
import PrintButton from '@/features/content/PrintButton/PrintButton';
import Prose from '@/features/content/Prose/Prose';
import TableOfContents from '@/features/content/TableOfContents/TableOfContents';
import { breadcrumbLd } from '@/functions/jsonLd';
import { withHeadingIds } from '@/functions/headingId';
import { Link } from '@/i18n/navigation';
import S from './DocumentView.module.scss';

/**
 * A long-form document in the redesign:
 * breadcrumb, title, effective date and, for
 * the binding documents outside /pl, the translation note; the text; beside
 * it the contents with scroll-spy and "Print or save as PDF". Same props as
 * the current UI's DocumentPage.
 */
export default async function DocumentView({ locale, namespace, breadcrumbKey, path, blocks, binding = false }) {
  const t = await getTranslations(namespace);
  const tb = await getTranslations('metadata.breadcrumbs');
  const tf = await getTranslations('AppShell.footer');
  const tc = await getTranslations('Content');
  const lang = contentLang(locale);
  const { blocks: anchored, toc } = withHeadingIds(blocks);
  const effective = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${LEGAL_UPDATED}T00:00:00Z`));
  const group = breadcrumbKey === 'support' ? tf('project') : tf('legal');

  return (
    <ContentPage>
      <JsonLd
        data={breadcrumbLd([
          { name: tb('home'), path: `/${locale}` },
          { name: tb(breadcrumbKey), path: `/${locale}${path}` },
        ])}
      />
      <div className={S.layout}>
        <div className={S.main}>
          <PageHeader
            breadcrumb={[{ label: tb('home'), href: '/' }, { label: group }, { label: t('heading') }]}
            title={t('heading')}
          >
            {binding && <p className={S.meta}><time dateTime={LEGAL_UPDATED}>{t('effective', { date: effective })}</time></p>}
            {binding && locale !== 'pl' && (
              <p className={S.note}>
                <Globe className={S.noteIcon} aria-hidden="true" />
                <span>{t.rich('bindingNote', { link: chunks => <Link href={path} locale="pl" hrefLang="pl">{chunks}</Link> })}</span>
              </p>
            )}
          </PageHeader>
          {toc.length > 1 && (
            <TableOfContents variant="inline" items={toc} title={t('tocLabel')} mobileLabel={tc('contentsCount', { count: toc.length })} />
          )}
          <Prose blocks={anchored} lang={lang} className={S.prose} />
        </div>
        <div className={S.aside}>
          {toc.length > 1 && (
            <TableOfContents items={toc} title={t('tocLabel')}>
              <PrintButton label={tc('document.print')} />
            </TableOfContents>
          )}
        </div>
      </div>
    </ContentPage>
  );
}
