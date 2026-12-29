'use client';

import { Check, ChevronDown, Copy, Cookie, Lock } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import Button from '@/ui/Button/Button';
import cx from '@/ui/cx';
import Dialog from '@/ui/Dialog/Dialog';
import IconButton from '@/ui/IconButton/IconButton';
import SwitchS from '@/ui/Switch/Switch.module.scss';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { VENDORS } from '../vendors';
import S from './CookieSettingsDialog.module.scss';

// What is stored under one purpose: a table on desktop, one list of terms per
// item on phones (CSS shows one), then notes. `rows`: { key, name, kind,
// purpose, kept }. Same disclosure for every purpose (aria-expanded +
// aria-controls, named "Show details: <purpose>").
function CategoryDetails({ title, caption, rows, notes = [] }) {
  const t = useTranslations('Consent');
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <button
        type="button"
        className={S.disclosure}
        aria-expanded={expanded}
        aria-controls={id}
        aria-label={t(expanded ? 'dialog.hideDetailsFor' : 'dialog.showDetailsFor', { name: title })}
        onClick={() => setExpanded(value => !value)}
      >
        {t(expanded ? 'dialog.hideDetails' : 'dialog.showDetails')}
        <ChevronDown className={cx(S.chevron, expanded && S.chevronOpen)} aria-hidden="true" />
      </button>
      <div id={id} className={S.details} hidden={!expanded}>
        <table className={S.table}>
          <caption className={S.caption}>{caption}</caption>
          <thead>
            <tr>
              <th scope="col">{t('dialog.columnName')}</th>
              <th scope="col">{t('dialog.columnPurpose')}</th>
              <th scope="col">{t('dialog.columnKept')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.key}>
                <td><span className={S.cookieName}>{row.name}</span><span className={S.cookieKind}>{row.kind}</span></td>
                <td>{row.purpose}</td>
                <td>{row.kept}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className={S.cards}>
          {rows.map(row => (
            <dl key={row.key} className={S.card}>
              <dt>{t('dialog.columnName')}</dt>
              <dd><span className={S.cookieName}>{row.name}</span><span className={S.cookieKind}>{row.kind}</span></dd>
              <dt>{t('dialog.columnPurpose')}</dt>
              <dd>{row.purpose}</dd>
              <dt>{t('dialog.columnKept')}</dt>
              <dd>{row.kept}</dd>
            </dl>
          ))}
        </div>
        {notes.map(note => <p key={note} className={S.transfer}>{note}</p>)}
      </div>
    </>
  );
}

// The five kinds of storage the privacy policy (section 3.7) lists as
// strictly necessary; the texts are the policy's, shortened.
const NECESSARY = ['locale', 'settings', 'database', 'cache', 'cloudflare'];

/**
 * The settings dialog: a native modal dialog with
 * focus on its title, one switch per purpose that needs consent (off until
 * switched on), "Necessary" as plain text, and a disclosure of the cookies.
 * Closing with Close or Escape saves nothing. The parent mounts it afresh
 * (`key`) on every opening, so the switch always starts from the stored
 * choice. `idShown`: the consent ID has reached the server, so it can be
 * quoted (shown once no log entry is still waiting).
 */
export default function CookieSettingsDialog({ open, onClose, state, idShown, onSave, onReject, onAccept }) {
  const t = useTranslations('Consent');
  const tu = useTranslations('UI');
  const format = useFormatter();
  const ids = useId();
  const [analytics, setAnalytics] = useState(Boolean(state?.analytics));
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const copyId = async () => {
    try {
      await navigator.clipboard.writeText(state.consentId);
      setCopied(true);
    } catch {
      // Clipboard blocked: the ID is selectable text beside the button.
    }
  };

  const saved = state && format.dateTime(state.decidedAt, { dateStyle: 'medium', timeStyle: 'short' });
  const titleId = `${ids}-analytics`;
  const descId = `${ids}-analytics-desc`;
  const name = t('dialog.analytics.title');

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('dialog.title')}
      titleIcon={Cookie}
      size="md"
      focusTitle
      description={t('dialog.intro')}
      className={S.dialog}
      bodyClassName={S.body}
      footer={(
        <>
          <Button variant="secondary" className={S.choice} onClick={onReject}>{t('dialog.rejectAll')}</Button>
          <Button variant="secondary" className={S.choice} onClick={onAccept}>{t('dialog.acceptAll')}</Button>
          <Button variant="primary" className={S.save} onClick={() => onSave(analytics)}>{t('dialog.save')}</Button>
        </>
      )}
    >
      {state && (
        <div className={S.saved}>
          <p>{t(state.analytics ? 'dialog.savedOnAnalyticsOn' : 'dialog.savedOnAnalyticsOff', { date: saved })}</p>
          {idShown && (
            <>
              <div className={S.idRow}>
                <span className={S.idLabel}>{t('dialog.consentId')}</span>
                <code className={S.id}>{state.consentId}</code>
                <IconButton
                  icon={copied ? Check : Copy}
                  label={t('dialog.copyId')}
                  variant="ghost"
                  size="sm"
                  onClick={copyId}
                />
              </div>
              <p className={S.hint}>{t('dialog.idHint')}</p>
            </>
          )}
          <VisuallyHidden role="status">{copied ? t('dialog.copied') : ''}</VisuallyHidden>
        </div>
      )}
      <p className={S.controller}>
        {t.rich('dialog.controller', {
          link: chunks => <Link href="/privacy-policy" target="_blank" rel="noopener" className={S.inline}>{chunks}<VisuallyHidden> {tu('opensInNewTab')}</VisuallyHidden></Link>,
        })}
      </p>

      <section className={S.category} aria-labelledby={`${ids}-necessary`}>
        <div className={S.head}>
          <div className={S.headText}>
            <h3 id={`${ids}-necessary`} className={S.categoryTitle}>{t('dialog.necessary.title')}</h3>
            <p className={S.subtitle}>{t('dialog.necessary.subtitle')}</p>
          </div>
          <span className={S.always}><Lock aria-hidden="true" />{t('dialog.necessary.alwaysOn')}</span>
        </div>
        <p className={S.description}>{t('dialog.necessary.description')}</p>
        <CategoryDetails
          title={t('dialog.necessary.title')}
          caption={t('dialog.necessary.table')}
          rows={NECESSARY.map(key => ({
            key,
            name: t(`dialog.necessary.items.${key}.name`),
            kind: t(`dialog.necessary.items.${key}.kind`),
            purpose: t(`dialog.necessary.items.${key}.purpose`),
            kept: t(`dialog.necessary.items.${key}.kept`),
          }))}
        />
      </section>

      <section className={S.category} aria-labelledby={`${ids}-analytics-heading`}>
        <div className={S.head}>
          <div className={S.headText}>
            <h3 id={`${ids}-analytics-heading`} className={S.categoryTitle}>{name}</h3>
            <p className={S.subtitle}>{t('dialog.analytics.subtitle')}</p>
          </div>
          <span className={S.control}>
            <span className={S.state} aria-hidden="true">{analytics ? t('dialog.on') : t('dialog.off')}</span>
            <button
              id={titleId}
              type="button"
              role="switch"
              aria-checked={analytics}
              aria-labelledby={`${ids}-analytics-heading`}
              aria-describedby={descId}
              className={cx(SwitchS.switch, analytics && SwitchS.on)}
              onClick={() => setAnalytics(on => !on)}
            >
              <span className={SwitchS.knob} aria-hidden="true" data-motion="" />
            </button>
          </span>
        </div>
        <p id={descId} className={S.description}>{t('dialog.analytics.description')}</p>
        <CategoryDetails
          title={name}
          caption={t('dialog.analytics.table')}
          rows={VENDORS.filter(vendor => vendor.purpose === 'analytics').flatMap(vendor => vendor.cookies.map(cookie => ({
            key: `${vendor.id}:${cookie.name}`,
            name: cookie.name,
            kind: t('dialog.cookieKind', { company: vendor.company }),
            purpose: t(cookie.purposeKey),
            kept: t(cookie.retentionKey),
          })))}
          notes={[...new Set(VENDORS.filter(vendor => vendor.purpose === 'analytics').map(vendor => vendor.transferKey))].map(key => t(key))}
        />
      </section>

      <p className={S.note}>{t('dialog.retention')}</p>
    </Dialog>
  );
}
