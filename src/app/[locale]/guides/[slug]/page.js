import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import GuideArticleView from '@/features/content/views/GuideArticleView';
import { GUIDE_ARTICLES, getGuideContent, getLocalizedArticle } from '@/content/guide';
import { contentLang } from '@/content/contentLocale';
import { breadcrumbLd, faqPageLd, guideArticleLd } from '@/functions/jsonLd';
import { localeAlternates, pageSocialMetadata } from '@/functions/pageMetadata';

// Pre-render every article at build time. Slugs are identical across locales,
// so the locale-independent English list is the source of truth here; the
// parent [locale] segment multiplies these params by locale.
export function generateStaticParams() {
  return GUIDE_ARTICLES.map((article) => ({ slug: article.slug }));
}

// The slug set is finite and fully known from generateStaticParams, so an
// unknown slug is a 404 WITHOUT rendering the App Router on the Worker. Without
// this, crawler/fuzzer hits on bogus slugs each re-render server-side (the same
// CPU vector the incremental-cache fix closes) and spam "Failed to set to
// read-only cache" in the logs. Prefer this on any future dynamic route whose
// valid params are statically enumerable.
export const dynamicParams = false;

/** @type {(props: { params: Promise<{ locale: string, slug: string }> }) => Promise<import("next").Metadata>} */
export async function generateMetadata({ params }) {
  const { locale, slug } = await params;
  const article = getLocalizedArticle(locale, slug);
  if (!article) return {};
  const path = `/guides/${article.slug}`;
  return {
    // Absolute: the layout's " | ATS Mini Controller" suffix pushed long guide
    // titles past what search results show.
    title: { absolute: article.title },
    description: article.description,
    alternates: localeAlternates(locale, path),
    ...pageSocialMetadata({
      type: 'article',
      url: `/${locale}${path}`,
      title: article.title,
      description: article.description,
      locale,
    }),
  };
}

export default async function GuideArticlePage({ params }) {
  const { locale, slug } = await params;
  setRequestLocale(locale);
  const { SOURCE_LABELS } = getGuideContent(locale);
  const article = getLocalizedArticle(locale, slug);
  if (!article) notFound();
  const t = await getTranslations('GuidesPage');
  const tMeta = await getTranslations('metadata');
  // src/content/ ships EN + PL only, so on /it and /de the article text below
  // is English inside an it/de document — mark it (WCAG 2.2 SC 3.1.2). The back
  // links and the RecommendedGear heading stay in the page's own locale. A
  // translated article is in the page's language; the gear cards and the pager
  // it links to are not.
  const linkedLang = contentLang(locale);
  const lang = article.contentLocale === locale ? undefined : linkedLang;

  const structuredData = [
    guideArticleLd(article, { locale, t: tMeta }),
    breadcrumbLd([
      { name: tMeta('breadcrumbs.home'), path: `/${locale}` },
      { name: tMeta('breadcrumbs.guides'), path: `/${locale}/guides` },
      { name: article.title, path: `/${locale}/guides/${article.slug}` },
    ]),
  ];
  // FAQPage rich-result markup for articles that carry a `faqs` list. The same
  // data renders as the visible FAQ section below, so markup and page content
  // cannot drift apart (a Google requirement for FAQ rich results).
  const faqs = article.faqs || [];
  if (faqs.length > 0) structuredData.push(faqPageLd(faqs));

  return (
    <GuideArticleView
      locale={locale}
      article={article}
      sourceLabel={article.sourceLabel ?? SOURCE_LABELS[article.source]}
      lang={lang}
      linkedLang={linkedLang}
      faqs={faqs}
      structuredData={structuredData}
      backLabel={t('backToGuides')}
      faqHeading={t('faqHeading')}
    />
  );
}
