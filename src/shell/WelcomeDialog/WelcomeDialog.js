'use client';

import { ArrowRight, Bluetooth, BookOpen, CircuitBoard, FlaskConical, Radio, Usb } from 'lucide-react';
import { useRef } from 'react';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import S from './WelcomeDialog.module.scss';

const strong = chunks => <strong>{chunks}</strong>;
const em = chunks => <em>{chunks}</em>;
const arrow = () => <span aria-hidden="true">→</span>;

/**
 * Getting started: one line on what the app does, the radio setting each
 * connection needs (off by default since firmware 2.34, so nothing connects
 * without it), and the ways on: the Connect card behind the dialog, the
 * firmware installer, the guides. Short on purpose; details live in the
 * guides. These messages ship in every page's HTML.
 * `onDemo` adds "Try it without a radio"; `demoFirst` makes it the main button,
 * for a browser that cannot connect to a radio at all.
 * Links open in a new tab: this tab may hold a live radio connection that
 * navigating away would drop.
 */
export default function WelcomeDialog({ open, onClose, onDemo, demoFirst = false }) {
  const t = useTranslations('WelcomeModal');
  const ts = useTranslations('AppShell.welcome');
  const tc = useTranslations('Connect');
  const tu = useTranslations('UI');
  const startRef = useRef(null);

  const method = ({ id, icon: Icon }) => (
    <li className={S.method}>
      <h4 className={S.methodTitle}><Icon className={S.icon} aria-hidden="true" />{t(`${id}.title`)}</h4>
      <p className={S.path}>{t.rich(`${id}.path`, { arrow, em })}</p>
      <p className={S.note}>
        {t.rich(`${id}.note`, {
          cable: chunks => (
            <Link href="/gear/accessories" target="_blank" rel="noopener" className={S.inline}>
              {chunks}<VisuallyHidden> {tu('opensInNewTab')}</VisuallyHidden>
            </Link>
          ),
        })}
      </p>
    </li>
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('title')}
      titleIcon={Radio}
      size="md"
      initialFocusRef={startRef}
      footer={(
        <>
          <Button as={Link} icon={CircuitBoard} href="/firmware" target="_blank" rel="noopener">
            {t('installFirmware')}<VisuallyHidden> {tu('opensInNewTab')}</VisuallyHidden>
          </Button>
          {onDemo && (
            <Button ref={demoFirst ? startRef : undefined} variant={demoFirst ? 'primary' : 'secondary'} icon={FlaskConical} data-track="try-demo" onClick={onDemo}>
              {tc('tryDemo')}
            </Button>
          )}
          <Button ref={onDemo && demoFirst ? undefined : startRef} variant={onDemo && demoFirst ? 'secondary' : 'primary'} iconEnd={ArrowRight} onClick={onClose}>{ts('getStarted')}</Button>
        </>
      )}
    >
      <p className={S.intro}>{t.rich('intro', { strong })}</p>

      <section aria-labelledby="welcome-methods" className={S.section}>
        <h3 id="welcome-methods" className={S.heading}>{t('prepareTitle')}</h3>
        <ul className={S.methods}>
          {method({ id: 'usb', icon: Usb })}
          {method({ id: 'ble', icon: Bluetooth })}
        </ul>
      </section>

      <div className={S.links}>
        <Button as={Link} variant="ghost" icon={BookOpen} href="/guides" target="_blank" rel="noopener">
          {t('guidesLink')}<VisuallyHidden> {tu('opensInNewTab')}</VisuallyHidden>
        </Button>
      </div>
    </Dialog>
  );
}
