import { getTranslations } from 'next-intl/server';
import CookieSettingsLink from '@/consent/ui/CookieSettingsLink';
import { analyticsAvailable } from '@/consent/vendors';
import { CONTACT_EMAIL, FIRMWARE_DOCS_URL, FIRMWARE_URL, REPO_URL, SITE_NAME } from '@/const/site';
import { Link } from '@/i18n/navigation';
import ReportLink from '@/reporting/ui/ReportLink';
import ExternalLink from '@/ui/ExternalLink/ExternalLink';
import AppearanceSegmented from '../AppearanceSegmented/AppearanceSegmented';
import LanguageMenu from '../LanguageMenu/LanguageMenu';
import Logo from '../Logo/Logo';
import { LEARN, TOOLS } from '../navConfig';
import SponsorBanner from '../SponsorBanner/SponsorBanner';
import SponsorsFooterLink from '../SponsorBanner/SponsorsFooterLink';
import S from './AppFooter.module.scss';

/**
 * Site footer of the redesign. A server component,
 * like the previous footer, so the description and every link are in the
 * prerendered HTML that crawlers read (AI crawlers read only the initial
 * HTML; the long "About" text is carried over from that footer for them);
 * the sponsor pieces, appearance and language controls are client islands.
 */
export default async function AppFooter() {
  const t = await getTranslations('AppShell');
  const tc = await getTranslations('Consent');
  const tr = await getTranslations('Report');
  const year = new Date().getUTCFullYear();
  const column = (title, links) => (
    <div className={S.column}>
      <h2 className={S.columnTitle}>{title}</h2>
      <ul className={S.links}>{links}</ul>
    </div>
  );
  const link = (href, label) => <li key={href}><Link href={href} className={S.link}>{label}</Link></li>;

  return (
    <footer className={S.footer}>
      <div className={S.inner}>
        <SponsorBanner />
        <nav aria-label={t('footer.label')} className={S.columns}>
          <div className={S.about}>
            <p className={S.brand}><Logo size={28} /><span>{SITE_NAME}</span></p>
            <p className={S.aboutText}>{t('footer.about')}</p>
          </div>
          {column(t('footer.controller'), [
            link('/', t('footer.radio')),
            ...TOOLS.map(item => link(item.href, t(`nav.${item.key}`))),
            link('/gear', t('footer.gear')),
          ])}
          {column(t('footer.learn'), LEARN.map(item => link(item.href, t(`nav.${item.key}`))))}
          {column(t('footer.project'), [
            <SponsorsFooterLink key="sponsors" className={S.link} label={t('footer.sponsors')} />,
            link('/support', t('footer.support')),
            <li key="contact"><a href={`mailto:${CONTACT_EMAIL}`} className={S.link}>{t('footer.contact')}</a></li>,
            // For everyone, with or without a measurement ID: a report needs no consent.
            <li key="report"><ReportLink className={S.link} label={tr('footerLink')} source="footer" /></li>,
            <li key="source"><ExternalLink href={REPO_URL} bare className={S.link}>{t('footer.sourceCode')}</ExternalLink></li>,
            <li key="fw"><ExternalLink href={FIRMWARE_URL} bare className={S.link}>{t('footer.firmwareRepo')}</ExternalLink></li>,
            <li key="fw-docs"><ExternalLink href={FIRMWARE_DOCS_URL} bare className={S.link}>{t('footer.firmwareDocs')}</ExternalLink></li>,
          ])}
          {column(t('footer.legal'), [
            link('/privacy-policy', t('footer.privacy')),
            link('/terms-of-service', t('footer.terms')),
            // Nothing without a measurement ID: then there is nothing to choose.
            ...(analyticsAvailable() ? [<li key="cookies"><CookieSettingsLink className={S.link} label={tc('settingsLink')} /></li>] : []),
          ])}
        </nav>
        <section className={S.siteAbout} aria-labelledby="footer-about">
          <h2 id="footer-about" className={S.siteAboutHeading}>{t('footer.aboutHeading', { siteName: SITE_NAME })}</h2>
          <p className={S.siteAboutText}>
            {t.rich('footer.intro', {
              siteName: SITE_NAME,
              a: chunks => <ExternalLink href={FIRMWARE_DOCS_URL}>{chunks}</ExternalLink>,
            })}
          </p>
        </section>
        <div className={S.bottom}>
          <p className={S.copyright}>{t('footer.copyright', { year, siteName: SITE_NAME })}</p>
          <div className={S.settings}>
            <AppearanceSegmented />
            <LanguageMenu variant="name" placement="above" />
          </div>
        </div>
      </div>
    </footer>
  );
}
