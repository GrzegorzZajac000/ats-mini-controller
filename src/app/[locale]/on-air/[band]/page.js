import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { getOnAirBand, getOnAirContent } from '@/content/onAir';
import { ON_AIR_BANDS } from '@/content/onAir/bands';
import OnAirView from '@/features/content/views/OnAirView';
import { breadcrumbLd } from '@/functions/jsonLd';
import { localeAlternates, pageSocialMetadata } from '@/functions/pageMetadata';

export const generateStaticParams = () => ON_AIR_BANDS.map(({ slug }) => ({ band: slug }));

// A known set: any other slug is a 404 without rendering on the Worker.
export const dynamicParams = false;

// "Mw": mediumwave is not "a band of N metres" in every language's grammar.
function bandText(locale, band) {
  const content = getOnAirContent(locale);
  const pick = key => (band.slug === 'mw' && content[`${key}Mw`]) || content[key];
  const fill = text => text.replace('{band}', band.name).replace('{from}', band.from).replace('{to}', band.to);
  return { title: fill(pick('bandTitle')), metaTitle: fill(pick('bandMeta')), description: fill(pick('bandDescription')) };
}

/** @type {(props: { params: Promise<{ locale: string, band: string }> }) => Promise<import("next").Metadata>} */
export async function generateMetadata({ params }) {
  const { locale, band: slug } = await params;
  const band = getOnAirBand(locale, slug);
  if (!band) return {};
  const { metaTitle: title, description } = bandText(locale, band);
  const path = `/on-air/${slug}`;
  return {
    title: { absolute: title },
    description,
    alternates: localeAlternates(locale, path),
    ...pageSocialMetadata({ type: 'website', url: `/${locale}${path}`, title, description, locale }),
  };
}

export default async function OnAirBandPage({ params }) {
  const { locale, band: slug } = await params;
  setRequestLocale(locale);
  const band = getOnAirBand(locale, slug);
  if (!band) notFound();
  const content = getOnAirContent(locale);
  const { title } = bandText(locale, band);
  const tMeta = await getTranslations('metadata');
  return (
    <OnAirView
      content={content}
      band={band}
      title={title}
      lead={band.about[0]}
      locale={locale}
      structuredData={[breadcrumbLd([
        { name: tMeta('breadcrumbs.home'), path: `/${locale}` },
        { name: content.title, path: `/${locale}/on-air` },
        { name: band.name, path: `/${locale}/on-air/${slug}` },
      ])]}
    />
  );
}
