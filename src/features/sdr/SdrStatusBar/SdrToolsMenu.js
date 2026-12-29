'use client';

import { Binary, BookOpen, Crosshair, Cpu, Keyboard, Radar, Send, Settings2, Wrench } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { SDR_STATUS } from '@/sdr/SdrService';
import MenuButton from '@/ui/MenuButton/MenuButton';
import { useSdr } from '../SdrProvider/SdrProvider';
import useReconnectLost from '../useReconnectLost';
import { useDecodersAvailable } from '../useDecodersAvailable';
import useSdrPresentation from '../useSdrPresentation';
import { useSdrCapabilities } from '../useSdrCapabilities';
import { showOnce } from '../failureToast';
import { isFileCaps } from '../sdrFile';
import CalibrateDialog from '../SdrSettingsRail/CalibrateDialog';
import DeviceInfoDialog from '../SdrSettingsRail/DeviceInfoDialog';

// The tools `sdrOpenTool` can ask for, by the dialog that answers.
const TOOLS = new Set(['calibrate', 'deviceInfo']);

// Focusable where it is: on the page, drawn (checkVisibility: not under a
// `display: none`, such as the BottomBar above a phone's width), not in a
// closed dialog or an inert page.
const usable = el => el instanceof HTMLElement && el !== document.body && el.isConnected
  && !el.closest('dialog:not([open]), [inert], [hidden]') && el.checkVisibility?.() !== false;

/**
 * Focus after a strip dialog has closed. The dialog's own rule puts
 * it back on the control that had it when the dialog opened; when that
 * control has gone meanwhile (the More sheet's tile, a palette row, a strip
 * button a resize took away) it would land on <body>, so it goes to the VFO
 * frequency field, or, without a receiver on the page, the main landmark.
 * Read a frame later: the dialog's close steps (and the browser's fix-up of
 * a focused element that stopped rendering) have run by then.
 */
export function rescueDialogFocus() {
  requestAnimationFrame(() => {
    if (usable(document.activeElement)) return;
    const target = [document.querySelector('[data-sdr-freq]'), document.getElementById('main-content')].find(usable);
    target?.focus();
  });
}

/**
 * "Radio tools" on the SDR strip: scanner, calibrate,
 * device info and shortcuts, each with its one-line description. Scanner
 * opens the side panel on its tab whenever the workspace shows one
 * (streaming, or lost); without a stick it says "Connect the stick first",
 * as Calibrate and Device info do until the stick streams.
 * Tools not built yet are hidden until they are built (their
 * copy stays in SdrStatus.tools): Wideband survey and Signal history
 * come back after Scanner (survey before Decoders, signal history after).
 * Decoders is there only while the registry has a decoder to
 * offer: the Output bar's Decoders tab, which,
 * like the Scanner's tab, exists only with the workspace's grid; "Share
 * this receiver" before Keyboard
 * shortcuts, on desktops only (UA client hints `mobile === false`, the ATS
 * rule: never on a phone).
 * Below 1280 px the strip has no Logbook button, so Logbook is an item here
 * (tablets and narrow desktop windows keep it; phones reach it from
 * More); it asks the strip, which owns the logbook dialog, by `sdrOpenLogbook`.
 *
 * The menu also answers `sdrOpenTool { tool: 'calibrate' | 'deviceInfo' }`
 * (the phone's More sheet, ⌘K): the dialog opens as from its item, and
 * without a streaming stick the item's reason is a polite toast, once
 * (showOnce), and nothing opens. On phones the strip has no Radio tools
 * (`trigger={false}`): the menu renders only its dialogs and still answers.
 * The dialogs are rendered only while open; an item has already put focus
 * back on its trigger, so closing a dialog returns there (rescueDialogFocus
 * covers an opener that has gone).
 *
 * A tool the source does not have is not offered: Calibrate
 * only with `capabilities.tools.calibrate`, as an item and as an
 * `sdrOpenTool` answer (asked for anyway, nothing opens: the More sheet and
 * ⌘K offer it on the same rule). Device info stays: every source has an
 * identity.
 */
export default function SdrToolsMenu({ className, labelClassName, trigger = true }) {
  const t = useTranslations('SdrStatus');
  const tr = useTranslations('Report');
  const { status } = useSdr();
  const { toast: { showToast } } = useDeviceControlContext();
  const presentation = useSdrPresentation();
  const caps = useSdrCapabilities();
  const calibrate = Boolean(caps.tools.calibrate);
  // A recording's identity is its file: "File info".
  const infoId = isFileCaps(caps) ? 'fileInfo' : 'deviceInfo';
  const [dialog, setDialog] = useState(null);
  const running = status === SDR_STATUS.RUNNING;
  // The side panel exists only with the workspace's grid (streaming,
  // stopping, or lost and reconnecting); without it the Scanner has no tab
  // to open.
  const { phase } = useReconnectLost();
  const hasPanel = running || status === SDR_STATUS.STOPPING || phase !== null;
  const needsStick = t('tools.needsStick');
  const { any: decoders } = useDecodersAvailable();

  // The event's answer reads the latest state; subscribed once.
  const latest = useRef(null);
  useLayoutEffect(() => {
    latest.current = { running, showToast, needsStick, calibrate };
  });
  useEffect(() => {
    const onTool = payload => {
      const tool = payload?.tool;
      if (!TOOLS.has(tool)) return;
      const now = latest.current;
      if (tool === 'calibrate' && !now.calibrate) return;
      if (!now.running) {
        showOnce(now.showToast, 'sdrOpenTool:needsStick', now.needsStick);
        return;
      }
      setDialog(tool);
    };
    eventBus.on('sdrOpenTool', onTool);
    return () => eventBus.off('sdrOpenTool', onTool);
  }, []);

  const closeDialog = () => {
    setDialog(null);
    rescueDialogFocus();
  };

  const entry = (id, icon, extra = {}) => ({
    id,
    label: t(`tools.${id}`),
    description: t(`tools.desc.${id}`),
    icon,
    ...extra,
  });
  const items = [
    entry('scanner', Radar, hasPanel
      ? { onSelect: () => eventBus.emit('sdrOpenSidePanel', { tab: 'scanner' }) }
      : { disabledReason: needsStick, onSelect: () => {} }),
    // Wideband survey (hidden).
    ...(decoders ? [entry('decoders', Binary, hasPanel
      ? { onSelect: () => eventBus.emit('sdrOpenOutput', { tab: 'decoders' }) }
      : { disabledReason: needsStick, onSelect: () => {} })] : []),
    // Signal history (hidden).
    ...(calibrate ? [entry('calibrate', Crosshair, running
      ? { onSelect: () => setDialog('calibrate') }
      : { disabledReason: needsStick, onSelect: () => {} })] : []),
    {
      ...entry(infoId, Cpu, running
        ? { onSelect: () => setDialog('deviceInfo') }
        : { disabledReason: needsStick, onSelect: () => {} }),
      id: 'deviceInfo',
    },
    // Background play and screen awake. The dialog is mounted with
    // the settings rail, so it answers only while the workspace has its grid.
    entry('preferences', Settings2, hasPanel
      ? { onSelect: () => eventBus.emit('sdrOpenPreferences') }
      : { disabledReason: needsStick, onSelect: () => {} }),
    // The logbook is a reader: available with or without a stick, as the
    // desktop strip's button is.
    ...(presentation === 'desktop' ? [] : [entry('logbook', BookOpen, { onSelect: () => eventBus.emit('sdrOpenLogbook') })]),
    // "Share this receiver", desktops only (hidden until then).
    entry('shortcuts', Keyboard, { onSelect: () => eventBus.emit('sdrOpenShortcuts') }),
    // Last, and always enabled: a hung stick throws nothing, so this is the
    // way to report one. Needs no stick and no consent (policy 3.13), as in
    // the ATS Radio tools.
    { id: 'report', label: tr('footerLink'), description: tr('toolsDescription'), icon: Send, onSelect: () => eventBus.emit('report:open', { source: 'radio_tools' }) },
  ];
  return (
    <>
      {trigger && (
        <MenuButton
          label={t('tools.label')}
          icon={Wrench}
          variant="ghost"
          align="end"
          items={items}
          className={className}
          labelClassName={labelClassName}
        />
      )}
      {dialog === 'calibrate' && <CalibrateDialog open onClose={closeDialog} />}
      {dialog === 'deviceInfo' && <DeviceInfoDialog open onClose={closeDialog} />}
    </>
  );
}
