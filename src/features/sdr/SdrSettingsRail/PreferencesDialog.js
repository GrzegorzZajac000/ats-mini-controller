'use client';

// App code (not a port). Preferences: the receiver's
// technical, set-once options, out of the rail's Audio section, where they
// sat between the controls a listener turns every few minutes. Opened by
// the `sdrOpenPreferences` event (Radio tools, ⌘K); mounted by
// SdrSettingsRail outside its card, so it opens whatever the rail shows.
//
// What lives here, and why only these two: keeping the audio playing in a
// background tab and keeping the screen awake are about the browser, not the
// signal, and are set once per machine. Everything else in the rail changes
// with the signal or the band (rate, gain, AGC, filters, the output device
// a headset change moves), so it stays where it is used.

import { useEffect, useState } from 'react';
import { Settings2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import Dialog from '@/ui/Dialog/Dialog';
import { useSdr } from '../SdrProvider/SdrProvider';
import { RailGroup, RailSwitch } from './RailRow';
import S from './PreferencesDialog.module.scss';

/** The event that opens it (no payload). */
export const PREFERENCES_EVENT = 'sdrOpenPreferences';

// The menu that opened the dialog is gone when it closes, so the browser's
// return of focus can land on <body>: the VFO's frequency field then, as
// the strip's own dialogs do (rescueDialogFocus).
function rescueFocus() {
  requestAnimationFrame(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    (document.querySelector('[data-sdr-freq]') ?? document.getElementById('main-content'))?.focus();
  });
}

export default function PreferencesDialog() {
  const t = useTranslations('SdrAudio');
  const { service, settings } = useSdr();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const show = () => setOpen(true);
    eventBus.on(PREFERENCES_EVENT, show);
    return () => eventBus.off(PREFERENCES_EVENT, show);
  }, []);

  const bgSupported = service.isBackgroundPlaySupported();
  const wakeSupported = service.isWakeLockSupported();
  const close = () => {
    setOpen(false);
    rescueFocus();
  };

  return (
    <Dialog open={open} onClose={close} title={t('prefs.title')} titleIcon={Settings2} size="sm">
      <div className={S.body}>
        <RailGroup caption={t('group.playback')}>
          <RailSwitch
            id="sdr-audio-bg"
            label={t('bg.label')}
            tip={t('bg.note')}
            state={bgSupported ? null : t('bg.unsupported')}
            ariaDisabled={!bgSupported}
            checked={settings.backgroundPlay}
            onChange={value => service.setBackgroundPlay(value)}
          />
          <RailSwitch
            id="sdr-audio-awake"
            label={t('awake.label')}
            tip={t('awake.note')}
            state={wakeSupported ? null : t('awake.unsupported')}
            ariaDisabled={!wakeSupported}
            checked={settings.screenAwake}
            onChange={value => service.setScreenAwake(value)}
          />
        </RailGroup>
      </div>
    </Dialog>
  );
}
