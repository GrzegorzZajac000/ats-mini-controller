'use client';

import { File, Info, Power, RotateCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { SDR_STATUS } from '@/sdr/SdrService';
import Button from '@/ui/Button/Button';
import useDisclosure from '@/ui/Disclosure/useDisclosure';
import StatusChip from '@/ui/StatusChip/StatusChip';
import cx from '@/ui/cx';
import { useSdr } from '../SdrProvider/SdrProvider';
import useReconnectLost from '../useReconnectLost';
import { useSdrCapabilities } from '../useSdrCapabilities';
import DeviceInfoDialog from '../SdrSettingsRail/DeviceInfoDialog';
import eventBus from '@/class/EventBus';
import { isFileCaps } from '../sdrFile';
import S from './SdrConnectionMenu.module.scss';

/**
 * The SDR strip's connection chip.
 * Streaming: "USB" (named "USB · RTL-SDR Blog V4"), with a menu of
 * Device info and Disconnect. Lost, or reopening after Reconnect: "Disconnected"
 * (same menu, with Reconnect and "Close the receiver" instead; Reconnect
 * shares its state with the banner). Otherwise a plain "Not connected"
 * status: the connect card on the page owns the recovery. Mirrors the ATS
 * ConnectionMenu's disclosure shape.
 *
 * The word before the name says how the source is reached
 * (`capabilities.transport`): "USB" for a USB device; a source reached
 * another way (a network server) has no such word yet and shows its name
 * alone.
 *
 * A recording: a file icon and the file's name, cut to the
 * chip's width with an ellipsis (the whole name stays the trigger's
 * accessible name and the chip's title); the menu has File info, "Open
 * another file" (the open-file flow: asked of the workspace through
 * `sdrOpenIqFile { from }`, SdrWorkspace/IqFileRequests.js, so the open
 * dialog stays out of the strip's chunk group) and "Close the
 * file". A file that can no longer be read is "Not readable", with the
 * same two ways on and never Reconnect (canReconnect is false for a file).
 */
// A word that is the same in every locale (the strip says "USB" in all four).
const TRANSPORT_WORD = Object.freeze({ webusb: 'USB', 'webhid+audio': 'USB' });

export default function SdrConnectionMenu({ className }) {
  const t = useTranslations('SdrStatus');
  const { status, deviceInfo, service } = useSdr();
  const caps = useSdrCapabilities();
  const transportWord = TRANSPORT_WORD[caps.transport];
  const file = isFileCaps(caps);
  const { close, rootRef, triggerProps, panelProps } = useDisclosure({ dismissOnOutside: true });
  const [infoOpen, setInfoOpen] = useState(false);

  const { reconnect, busy, phase, canReconnect } = useReconnectLost();
  // Lost, or reopening after a Reconnect (the status is STARTING then, but
  // the stick is still the lost one).
  const lost = phase !== null;
  const connected = status === SDR_STATUS.RUNNING || lost;
  // Lost: the chip says so in words ("Disconnected", a file "Not
  // readable"), and so do the banner and the strip ("No stream"); the
  // name is not repeated.
  const named = transportWord ? `${transportWord} · ${deviceInfo?.label}` : deviceInfo?.label;
  const lostWord = file ? t('chip.fileLost') : t('chip.lost');
  const label = lost ? lostWord : connected && deviceInfo ? named : t('notConnected');
  // Streaming, the chip SHOWS the dot and the transport word only:
  // the stick's name stays in the trigger's accessible name, the
  // menu's Device info, Source and the header's name. A source with no
  // transport word keeps its name on the chip (it has nothing shorter); a
  // file's, after its icon, cut to the chip's width.
  const shown = !lost && connected && deviceInfo && transportWord ? transportWord : label;
  const fileShown = file && !lost && connected && deviceInfo;
  const chip = (
    <StatusChip state={connected && !lost ? 'connected' : 'disconnected'} className={S.chip}>
      {fileShown ? (
        <span className={S.file} title={deviceInfo.label}>
          <File className={S.fileIcon} aria-hidden="true" data-sdr-file-icon="" />
          <span className={S.fileName} data-sdr-file-name="">{deviceInfo.label}</span>
        </span>
      ) : shown}
    </StatusChip>
  );
  if (!connected) return <div className={className}>{chip}</div>;

  // "Open another file": the menu gives focus back to its trigger, which the
  // open flow then returns it to (or [data-sdr-freq] once the file plays).
  const openAnother = () => {
    close({ restoreFocus: true });
    eventBus.emit('sdrOpenIqFile', { from: triggerProps.ref.current });
  };

  return (
    <div ref={rootRef} className={cx(S.root, className)}>
      <button
        type="button"
        className={S.trigger}
        aria-label={`${t('chip.menu')}: ${label}`}
        {...triggerProps}
      >
        {chip}
      </button>
      <div {...panelProps} className={S.panel} data-motion="">
        <div className={S.actions}>
          {file ? (
            <>
              {!lost && (
                <Button variant="ghost" size="sm" icon={Info} onClick={() => { close({ restoreFocus: true }); setInfoOpen(true); }}>
                  {t('chip.fileInfo')}
                </Button>
              )}
              <Button variant="ghost" size="sm" icon={File} onClick={openAnother}>
                {t('chip.openFile')}
              </Button>
            </>
          ) : lost ? (canReconnect && (
            // Reconnect only for a WebUSB device: a network source has none.
            <Button variant="ghost" size="sm" icon={RotateCw} loading={busy} onClick={() => { close({ restoreFocus: true }); reconnect(); }}>
              {t('chip.reconnect')}
            </Button>
          )) : (
            <Button
              variant="ghost"
              size="sm"
              icon={Info}
              onClick={() => { close({ restoreFocus: true }); setInfoOpen(true); }}
            >
              {t('chip.deviceInfo')}
            </Button>
          )}
          <Button variant="danger" size="sm" icon={Power} onClick={() => { close(); service.disconnect(); }}>
            {file ? t('chip.closeFile') : lost ? t('chip.close') : t('chip.disconnect')}
          </Button>
        </div>
      </div>
      {/* The menu hands focus back to its trigger before the dialog opens,
          so the dialog gives it back there when it closes (closing
          File info, or Device info, from this menu left focus on <body>). */}
      {infoOpen && <DeviceInfoDialog open onClose={() => setInfoOpen(false)} />}
    </div>
  );
}
