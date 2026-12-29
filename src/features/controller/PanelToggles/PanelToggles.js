'use client';

import { Layers } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import useDisclosure from '@/ui/Disclosure/useDisclosure';
import cx from '@/ui/cx';
import { panelDomId, useAvailablePanels, useOpenPanel, usePanelActions } from '../panels/PanelsContext';
import { PANELS } from '../panels/panelConfig';
import S from './PanelToggles.module.scss';

/**
 * Status-bar buttons that open the side panels. Desktop: one button per
 * panel. Tablet: a single "Panels" button with the same
 * ones in a popover. The terminal is not among them: it is in Radio tools. Each toggle reports aria-expanded and names the panel
 * it controls; the open one is also drawn selected.
 */
export default function PanelToggles({ compact = false, className }) {
  const t = useTranslations('Controller.panels');
  const openPanel = useOpenPanel();
  const available = useAvailablePanels();
  const { toggle } = usePanelActions();
  const { open, close, rootRef, triggerProps, panelProps } = useDisclosure({ dismissOnOutside: true });

  const toggles = PANELS.filter(panel => !panel.inToolsMenu && available.includes(panel.id));
  const buttons = (vertical) => toggles.map(panel => (
    <Button
      key={panel.id}
      variant="ghost"
      icon={panel.icon}
      className={cx(S.toggle, vertical && S.vertical, openPanel === panel.id && S.active)}
      aria-expanded={openPanel === panel.id}
      aria-controls={panelDomId(panel.id)}
      onClick={() => {
        if (vertical) close();
        toggle(panel.id);
      }}
    >
      {t(panel.label)}
    </Button>
  ));

  if (toggles.length === 0) return null;
  if (!compact) return <div className={cx(S.row, className)} role="group" aria-label={t('label')}>{buttons(false)}</div>;

  return (
    <div ref={rootRef} className={cx(S.root, className)}>
      <Button variant="ghost" icon={Layers} className={cx(openPanel && S.active)} {...triggerProps}>{t('label')}</Button>
      <div {...panelProps} className={S.popover} data-motion="" data-open={open || undefined}>
        {buttons(true)}
      </div>
    </div>
  );
}
