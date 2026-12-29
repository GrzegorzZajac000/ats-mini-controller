'use client';

import { Activity, Bookmark, Ellipsis, ListMusic, Radar, Radio } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import useView from '@/features/controller/useView';
import { closeView, openView, syncView } from '@/features/controller/viewStore';
import { Link, usePathname } from '@/i18n/navigation';
import cx from '@/ui/cx';
import MoreSheet from '../MoreSheet/MoreSheet';
import { useSdrChrome } from '../sdrChrome';
import useDeviceIdentity from '../useDeviceIdentity';
import useOpenUntilNavigation from '../useOpenUntilNavigation';
import S from './BottomBar.module.scss';

const ATS_ITEMS = [
  { view: 'radio', icon: Radio },
  { view: 'tune', icon: Activity },
  { view: 'memory', icon: Bookmark },
  { view: 'stations', icon: ListMusic },
];

// RTL-SDR mode: the workspace's phone sheets. Stations is reached
// from the More sheet, Receiver settings from the Radio view.
const SDR_ITEMS = [
  { view: 'radio', icon: Radio },
  { view: 'tune', icon: Activity },
  { view: 'bookmarks', icon: Bookmark },
  { view: 'scanner', icon: Radar },
];

// Each family's sheets: a hash of the other family's (an ATS #memory left in
// the address bar in RTL-SDR mode) opens nothing, so Radio stays current.
const ATS_SHEETS = ['tune', 'memory', 'stations'];
const SDR_SHEETS = ['tune', 'bookmarks', 'stations', 'scanner', 'settings'];

/**
 * Mobile sections bar, on every page. Radio is a
 * link to the controller. On the controller, Tune, Memory and Stations open
 * their bottom sheets over the Radio view (buttons with aria-haspopup and
 * aria-expanded; see MobileSheet and viewStore); elsewhere they are links to
 * the controller with the sheet open (/#tune …), real links that work without
 * JavaScript. The current item carries aria-current (Radio, no sheet open) or
 * aria-expanded (its sheet open) plus a filled tile and a heavier label, never
 * colour alone. More opens the More sheet. Labels are always visible; every
 * item is a 56 px target; the bar clears the home indicator (safe-area inset).
 *
 * Without a radio, Tune, Memory and Stations have nothing to show (and a
 * radio whose controller lacks one, Berndt's Memory, has nothing there
 * either): they stay in place, greyed out and out of the tab order — a
 * disabled button on the controller, a link with aria-disabled and no href
 * elsewhere.
 *
 * In RTL-SDR mode the items are Tune, Bookmarks and Scanner, the same kinds of
 * button and link, usable while the stick streams (useSdrChrome: the ATS port
 * says nothing about it). The server and the first client frame of a fresh
 * load render the ATS set: the family is in localStorage (as in the header).
 */
export default function BottomBar() {
  const t = useTranslations('AppShell');
  const tv = useTranslations('Controller.views');
  const pathname = usePathname();
  const view = useView();
  const [moreOpen, setMoreOpen] = useOpenUntilNavigation(pathname);
  // A link from a guide to /#tune lands here before Next has written the URL
  // (see syncView): look at the hash again once the navigation is committed.
  useEffect(syncView, [pathname]);
  const { connected, sheets } = useDeviceIdentity();
  const { sdr, streaming } = useSdrChrome();
  const onController = pathname === '/';
  const live = sdr ? streaming : connected;
  const sheet = onController && live && (sdr ? SDR_SHEETS : ATS_SHEETS).includes(view) ? view : null;
  // A sheet needs a radio, and one whose controller has it (Berndt: no
  // Memory); the SDR's need a streaming stick.
  const usable = id => (sdr ? streaming : connected && (!sheets || sheets.includes(id)));

  return (
    <>
      <div className={S.spacer} aria-hidden="true" />
      <nav className={S.bar} aria-label={t('bottomBar.label')}>
        <ul className={S.items}>
          {(sdr ? SDR_ITEMS : ATS_ITEMS).map(({ view: id, icon: Icon }) => {
            const content = (
              <>
                <Icon className={S.icon} aria-hidden="true" />
                <span className={S.label}>{tv(id)}</span>
              </>
            );
            if (id === 'radio') {
              const current = onController && !sheet;
              return (
                <li key={id} className={S.item}>
                  <Link
                    href="/"
                    className={cx(S.link, current && S.active)}
                    aria-current={current ? 'page' : undefined}
                    onClick={event => {
                      if (!onController) return;
                      event.preventDefault();
                      closeView();
                      window.scrollTo({ top: 0 });
                    }}
                  >
                    {content}
                  </Link>
                </li>
              );
            }
            if (onController) {
              const open = sheet === id;
              return (
                <li key={id} className={S.item}>
                  <button
                    type="button"
                    className={cx(S.link, open && S.active, !usable(id) && S.disabled)}
                    aria-haspopup="dialog"
                    aria-expanded={open}
                    disabled={!usable(id)}
                    onClick={() => openView(id)}
                  >
                    {content}
                  </button>
                </li>
              );
            }
            return (
              <li key={id} className={S.item}>
                {usable(id) ? (
                  <Link href={{ pathname: '/', hash: id }} className={S.link}>{content}</Link>
                ) : (
                  <a role="link" aria-disabled="true" className={cx(S.link, S.disabled)}>{content}</a>
                )}
              </li>
            );
          })}
          <li className={S.item}>
            <button
              type="button"
              className={cx(S.link, moreOpen && S.active)}
              aria-haspopup="dialog"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen(true)}
            >
              <Ellipsis className={S.icon} aria-hidden="true" />
              <span className={S.label}>{t('bottomBar.more')}</span>
            </button>
          </li>
        </ul>
      </nav>
      <MoreSheet open={moreOpen} onClose={() => setMoreOpen(false)} />
    </>
  );
}
