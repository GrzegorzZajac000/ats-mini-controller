'use client';

import { BookOpen, CircleQuestionMark, Info, Keyboard, Sparkles } from 'lucide-react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { Link } from '@/i18n/navigation';
import IconButton from '@/ui/IconButton/IconButton';
import useDisclosure from '@/ui/Disclosure/useDisclosure';
import cx from '@/ui/cx';
import { SHORTCUTS_EVENT, useShortcutsEntry } from '../sdrChrome';
import S from './HelpMenu.module.scss';

/**
 * Help: getting started and keyboard shortcuts open
 * their dialogs (EventBus 'welcome:open' / 'shortcuts:open'), the guides and
 * FAQ are links. A disclosure, not a menu widget.
 */
export default function HelpMenu({ className }) {
  const t = useTranslations('AppShell');
  const { close, rootRef, triggerProps, panelProps } = useDisclosure({ dismissOnOutside: true });
  // RTL-SDR: the workspace's list on the controller page, none elsewhere.
  const shortcuts = useShortcutsEntry();
  // Focus goes back to the Help button first: the item that was clicked is
  // hidden with the menu, and the dialog returns focus to whatever had it
  // when it opened (WCAG 2.4.3).
  const openDialog = event => () => {
    close({ restoreFocus: true });
    eventBus.emit(event);
  };
  return (
    <div ref={rootRef} className={cx(S.root, className)}>
      <IconButton icon={CircleQuestionMark} label={t('help.label')} {...triggerProps} />
      <div {...panelProps} className={S.panel} data-motion="">
        <ul className={S.list}>
          <li><button type="button" className={S.item} onClick={openDialog('welcome:open')}><Sparkles className={S.icon} aria-hidden="true" />{t('help.gettingStarted')}</button></li>
          {shortcuts && <li><button type="button" className={S.item} onClick={openDialog(SHORTCUTS_EVENT[shortcuts])}><Keyboard className={S.icon} aria-hidden="true" />{t('help.shortcuts')}</button></li>}
          <li><Link href="/guides" className={S.item} onClick={() => close()}><BookOpen className={S.icon} aria-hidden="true" />{t('nav.guides')}</Link></li>
          <li><Link href="/about" className={S.item} onClick={() => close()}><Info className={S.icon} aria-hidden="true" />{t('nav.about')}</Link></li>
        </ul>
      </div>
    </div>
  );
}
