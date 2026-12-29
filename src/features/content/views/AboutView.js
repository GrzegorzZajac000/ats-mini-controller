import {
  Activity, Bookmark, Camera, Headphones, ListMusic, Lock, Palette, Radio, SatelliteDish, SlidersHorizontal,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import JsonLd from '@/components/JsonLd/JsonLd';
import { AUTHOR, CONTACT_EMAIL, FIRMWARE_DOCS_URL, FIRMWARE_URL, REPO_URL, SITE_NAME } from '@/const/site';
import {
  APP_LICENCE_URL, ESPTOOL_LICENCE_URL, ESPTOOL_URL, FIRMWARE_LICENCE_URL, GPL_URL, LAMEJS_SOURCE_URL, LAME_URL, THIRD_PARTY,
  THIRD_PARTY_NOTICES_URL,
} from '@/content/about';
import Callout from '@/features/content/Callout/Callout';
import ContentPage from '@/features/content/ContentPage/ContentPage';
import Faq from '@/features/content/Faq/Faq';
import PageHeader from '@/features/content/PageHeader/PageHeader';
import { Link } from '@/i18n/navigation';
import ExternalLink from '@/ui/ExternalLink/ExternalLink';
import S from './AboutView.module.scss';

const FEATURES = [
  ['tune', Radio], ['control', SlidersHorizontal], ['memory', Bookmark],
  ['eibi', ListMusic], ['spectrum', Activity], ['screenshots', Camera],
  ['themes', Palette], ['audio', Headphones], ['propagation', SatelliteDish],
];

// The RTL-SDR mode in two lists: what it does and what it deliberately does not.
const SDR_DOES = ['spectrum', 'recording', 'scanner', 'decoders', 'dock'];
const SDR_DOES_NOT = ['network', 'transmit', 'decrypt', 'voice'];

// A rich-text renderer for an off-site link (says it opens a new tab).
function ext(href) {
  return function ExternalChunk(chunks) {
    return <ExternalLink href={href} showIcon={false}>{chunks}</ExternalLink>;
  };
}

/**
 * About & FAQ in the redesign: the
 * intro, the features as cards, the RTL-SDR receiver mode (what it does and
 * does not, the user's responsibility), requirements and how to connect side by side,
 * the privacy summary, the FAQ, the third-party licences and the author.
 * Same copy as the current UI (AboutPage messages); the licence list and
 * links come from src/content/about.js.
 */
export default function AboutView({ faqs, structuredData }) {
  const t = useTranslations('AboutPage');
  const tb = useTranslations('metadata.breadcrumbs');
  const tn = useTranslations('AppShell.nav');
  const strong = chunks => <strong>{chunks}</strong>;

  const notes = {
    lucide: t('licences.notes.lucide'),
    lame: t.rich('licences.notes.lame', { link: ext(LAME_URL), source: ext(LAMEJS_SOURCE_URL), gpl: ext(GPL_URL) }),
    ft8: t('licences.notes.ft8'),
    esptoolDeps: t('licences.notes.esptoolDeps'),
    rtlsdr: t('licences.notes.rtlsdr'),
    radioreceiver: t('licences.notes.radioreceiver'),
    signals: t('licences.notes.signals'),
  };

  return (
    <ContentPage>
      <JsonLd data={structuredData} />
      <PageHeader
        breadcrumb={[{ label: tb('home'), href: '/' }, { label: tn('learn') }, { label: tn('about') }]}
        eyebrow={tb('about')}
        title={t('title', { siteName: SITE_NAME })}
        lead={(
          <p>
            {t.rich('intro', {
              siteName: SITE_NAME,
              docsLink: ext(FIRMWARE_DOCS_URL),
              firmwareLink: ext(FIRMWARE_URL),
            })}
          </p>
        )}
      />

      <section className={S.section} aria-labelledby="about-features">
        <h2 id="about-features" className={S.h2}>{t('featuresHeading')}</h2>
        <ul className={S.features}>
          {FEATURES.map(([key, Icon]) => (
            <li key={key} className={S.feature}>
              <span className={S.iconTile} aria-hidden="true"><Icon className={S.icon} /></span>
              <p className={S.featureText}>{t.rich(`features.${key}`, { strong: chunks => <strong className={S.featureTitle}>{chunks}</strong> })}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className={S.section} aria-labelledby="about-rtl-sdr">
        <h2 id="about-rtl-sdr" className={S.h2}>{t('sdrHeading')}</h2>
        <p className={S.muted}>{t.rich('sdr.intro', { strong })}</p>
        <div className={S.pair}>
          <section className={S.card} aria-labelledby="about-rtl-sdr-does">
            <h3 id="about-rtl-sdr-does" className={S.h3}>{t('sdr.doesHeading')}</h3>
            <ul className={S.bullets}>
              {SDR_DOES.map(key => <li key={key}>{t(`sdr.does.${key}`)}</li>)}
            </ul>
          </section>
          <section className={S.card} aria-labelledby="about-rtl-sdr-not">
            <h3 id="about-rtl-sdr-not" className={S.h3}>{t('sdr.doesNotHeading')}</h3>
            <ul className={S.bullets}>
              {SDR_DOES_NOT.map(key => <li key={key}>{t(`sdr.doesNot.${key}`)}</li>)}
            </ul>
          </section>
        </div>
        <p className={S.muted}>{t('sdr.v4l')}</p>
        <p className={S.muted}>{t('sdr.responsibility')}</p>
        <p className={S.small}>
          {t.rich('sdr.guideLink', {
            link: chunks => <Link href="/guides/rtl-sdr-getting-started">{chunks}</Link>,
            gear: chunks => <Link href="/gear/rtl-sdr-receivers">{chunks}</Link>,
          })}
        </p>
      </section>

      <div className={S.pair}>
        <section className={S.card} aria-labelledby="about-requirements">
          <h2 id="about-requirements" className={S.h3}>{t('requirementsHeading')}</h2>
          <ul className={S.bullets}>
            <li>{t.rich('requirements.device', { strong })}</li>
            <li>{t('requirements.browser')}</li>
            <li>{t.rich('requirements.radioSettings', { em: chunks => <code>{chunks}</code> })}</li>
            <li>{t('requirements.sdr')}</li>
          </ul>
        </section>
        <section className={S.card} aria-labelledby="about-connect">
          <h2 id="about-connect" className={S.h3}>{t('connectHeading')}</h2>
          <ol className={S.steps}>
            {/* One span per step: the number is the item's ::before flex box. */}
            <li><span>{t('connect.step1')}</span></li>
            <li><span>{t.rich('connect.step2', { strong })}</span></li>
            <li><span>{t.rich('connect.step3', { kbd: chunks => <kbd>{chunks}</kbd> })}</span></li>
          </ol>
          <p className={S.small}>
            {t.rich('connect.guideLink', {
              link: chunks => <Link href="/guides/connecting-usb-bluetooth">{chunks}</Link>,
              em: chunks => <em>{chunks}</em>,
            })}
          </p>
        </section>
      </div>

      <Callout icon={Lock} title={t('privacyHeading')}>
        <p>{t.rich('privacy', { link: chunks => <Link href="/privacy-policy">{chunks}</Link> })}</p>
      </Callout>

      <section className={S.section} aria-labelledby="about-faq">
        <h2 id="about-faq" className={S.h2}>{t('faqHeading')}</h2>
        <Faq items={faqs} />
      </section>

      <section className={S.section} aria-labelledby="about-licences">
        <h2 id="about-licences" className={S.h2}>{t('licencesHeading')}</h2>
        <p className={S.muted}>{t('licences.intro')}</p>
        <ul className={S.licences}>
          {THIRD_PARTY.map(pkg => (
            <li key={pkg.name} className={S.licence}>
              <span className={S.licenceTop}>
                <ExternalLink href={pkg.url} showIcon={false} className={S.pkg}>{pkg.name}</ExternalLink>
                <ExternalLink href={pkg.licenceUrl} showIcon={false} className={S.licenceName}>{pkg.licence}</ExternalLink>
              </span>
              <span className={S.holder}>{pkg.holder}</span>
              {pkg.note && <span className={S.note}>{notes[pkg.note]}</span>}
            </li>
          ))}
        </ul>
        <p className={S.small}>{t.rich('licences.sourceCode', { siteName: SITE_NAME, link: ext(REPO_URL), licenceLink: ext(APP_LICENCE_URL) })}</p>
        <p className={S.small}>
          {t.rich('licences.fullTexts', { link: chunks => <a href={THIRD_PARTY_NOTICES_URL}>{chunks}</a> })}
        </p>
        <p className={S.small}>{t.rich('licences.esptool', { link: ext(ESPTOOL_URL), licenceLink: ext(ESPTOOL_LICENCE_URL) })}</p>
        <p className={S.small}>{t.rich('licences.firmware', { link: ext(FIRMWARE_URL), licenceLink: ext(FIRMWARE_LICENCE_URL) })}</p>
        <p className={S.small}>{t('licences.noEndorsement')}</p>
      </section>

      <section className={S.card} aria-labelledby="about-author">
        <h2 id="about-author" className={S.h3}>{t('authorHeading')}</h2>
        <p>{t.rich('author.intro', { authorName: AUTHOR.name, siteName: SITE_NAME, authorLink: ext(AUTHOR.url) })}</p>
        <p>{t.rich('author.contact', { email: CONTACT_EMAIL, emailLink: chunks => <a href={`mailto:${CONTACT_EMAIL}`}>{chunks}</a> })}</p>
      </section>
    </ContentPage>
  );
}
