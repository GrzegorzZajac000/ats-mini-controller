import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import JsonLd from '@/components/JsonLd/JsonLd';
import { renderBlock, proseClassName } from '@/components/ProseBlocks/ProseBlocks';
import { contentLang } from '@/content/contentLocale';
import { breadcrumbLd } from '@/functions/jsonLd';
import { localeAlternates, pageSocialMetadata } from '@/functions/pageMetadata';
import { LEGAL_UPDATED, SITE_NAME } from '@/const/site';
import S from './DocumentPage.module.scss';

/** Metadata for a page rendered with DocumentPage (`namespace` holds title + description). */
export async function documentPageMetadata(locale, namespace, path) {
  const t = await getTranslations({ locale, namespace });
  const title = t('title');
  const description = t('description');
  return {
    title,
    description,
    alternates: localeAlternates(locale, path),
    ...pageSocialMetadata({
      type: 'website',
      url: `/${locale}${path}`,
      title: `${title} | ${SITE_NAME}`,
      description,
      locale,
    }),
  };
}

/**
 * Long-form text page: /privacy-policy, /terms-of-service and /support.
 *
 * The body comes from that page's own module in src/content/{pl,en}; the
 * chrome around it (heading, date, contents label) from the page's own
 * messages namespace, so on /it and /de the chrome is Italian/German and the
 * body is English, marked with `lang`.
 *
 * @param {object} props
 * @param {string} props.locale
 * @param {string} props.namespace      messages namespace, e.g. 'PrivacyPolicyPage'
 * @param {string} props.breadcrumbKey  key under metadata.breadcrumbs
 * @param {string} props.path           route path without the locale prefix
 * @param {Array}  props.blocks         ProseBlocks blocks
 * @param {boolean} [props.binding]     true for documents whose Polish version is
 *        binding: shows the effective date and, outside /pl, the translation note
 */
export default async function DocumentPage({ locale, namespace, breadcrumbKey, path, blocks, binding = false }) {
  const t = await getTranslations(namespace);
  const tMeta = await getTranslations('metadata');
  const lang = contentLang(locale);
  const toc = blocks.filter((block) => block.type === 'h2' && block.id);
  // The lead-in before the first section reads above the contents list.
  const firstSection = blocks.findIndex((block) => block.type === 'h2');
  const introEnd = firstSection === -1 ? 0 : firstSection;
  const effective = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(
    new Date(`${LEGAL_UPDATED}T00:00:00Z`)
  );

  return (
    <main className={S.wrap}>
      <JsonLd
        data={breadcrumbLd([
          { name: tMeta('breadcrumbs.home'), path: `/${locale}` },
          { name: tMeta(`breadcrumbs.${breadcrumbKey}`), path: `/${locale}${path}` },
        ])}
      />
      <p className={S.backLink}>
        <Link href="/">{t('backLink')}</Link>
      </p>

      <h1>{t('heading')}</h1>
      {binding ? (
        <p className={S.meta}>
          <time dateTime={LEGAL_UPDATED}>{t('effective', { date: effective })}</time>
        </p>
      ) : null}
      {binding && locale !== 'pl' ? (
        <p className={S.meta}>
          {t.rich('bindingNote', {
            link: (chunks) => (
              <Link href={path} locale="pl" hrefLang="pl">
                {chunks}
              </Link>
            ),
          })}
        </p>
      ) : null}

      {introEnd > 0 ? (
        <div className={proseClassName} lang={lang}>
          {blocks.slice(0, introEnd).map((block, i) => renderBlock(block, i))}
        </div>
      ) : null}

      {toc.length > 1 ? (
        <nav className={S.toc} aria-labelledby="document-toc-label">
          <p id="document-toc-label" className={S.tocLabel}>
            {t('tocLabel')}
          </p>
          <ol lang={lang}>
            {toc.map((block) => (
              <li key={block.id}>
                <a href={`#${block.id}`}>{block.text}</a>
              </li>
            ))}
          </ol>
        </nav>
      ) : null}

      <div className={proseClassName} lang={lang}>
        {blocks.slice(introEnd).map((block, i) => renderBlock(block, introEnd + i))}
      </div>
    </main>
  );
}
