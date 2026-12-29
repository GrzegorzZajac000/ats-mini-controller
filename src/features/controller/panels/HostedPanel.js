'use client';

import { useCallback, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useOpenPanel, usePanelActions } from './PanelsContext';
import LogbookActions from './LogbookActions';
import { PANELS } from './panelConfig';
import SidePanel from './SidePanel/SidePanel';

/**
 * One side panel: the redesign's frame around the panel body the current UI
 * already has (PropagationPanel, AudioPanel, LogbookPanel, Terminal in their
 * `host` mode). The body stays mounted when closed.
 */
export default function HostedPanel({ id, Component }) {
  const t = useTranslations('Controller.panels');
  const config = PANELS.find(p => p.id === id);
  const active = useOpenPanel() === id;
  const { registerOnOpen } = usePanelActions();
  const register = useCallback(fn => registerOnOpen(id, fn), [id, registerOnOpen]);
  const title = t(config.title);
  // A body can take redesigned parts from its host (the logbook's action
  // row), so the current UI's module never imports the redesign's CSS.
  const Actions = id === 'logbook' ? LogbookActions : undefined;
  const host = useMemo(() => ({ active, registerOnOpen: register, label: title, Actions }), [active, register, title, Actions]);
  return (
    <SidePanel id={id} title={title} icon={config.icon}>
      <Component host={host} />
    </SidePanel>
  );
}
