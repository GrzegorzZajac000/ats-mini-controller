'use client';

import { Unplug } from 'lucide-react';
import { useTranslations } from 'next-intl';
import ConsentSlot from '@/consent/ui/ConsentSlot';
import Logo from '@/shell/Logo/Logo';
import Button from '@/ui/Button/Button';
import StatusChip from '@/ui/StatusChip/StatusChip';
import S from './GuestBar.module.scss';

const CHIP = {
  connecting: ['connecting', 'connecting'],
  waitingHost: ['connecting', 'waiting'],
  reconnecting: ['connecting', 'reconnecting'],
};

// The fragment is the room id: a plain "#main-content" link would replace it
// (RemoteGuestView would read a new room and drop the live session). So the
// link keeps its semantics and its Enter/click, but only moves focus.
function skipToMain(event) {
  event.preventDefault();
  document.getElementById('main-content')?.focus();
}

/**
 * The guest page's own top bar:
 * no site navigation, so nothing here can take the listener away from the
 * radio by accident. The chip says the connection state in words; once
 * listening, the path and the delay ("Relay · 240 ms"). Desktop shows
 * Disconnect here; phones have it under the content.
 */
export default function GuestBar({ snapshot, onDisconnect }) {
  const t = useTranslations('RemoteGuest');
  const { phase, stats, listener } = snapshot;
  const device = listener.session?.device;
  const listening = phase === 'listening' || phase === 'reconnecting';
  let chip;
  if (phase === 'listening') {
    const path = stats.path ? t(`chip.${stats.path}`) : null;
    chip = ['connected', path && stats.delayMs !== null ? t('chip.withDelay', { path, delay: stats.delayMs }) : (path ?? t('chip.connected'))];
  } else if (CHIP[phase]) {
    chip = [CHIP[phase][0], t(`chip.${CHIP[phase][1]}`)];
  } else {
    chip = ['disconnected', t('chip.notConnected')];
  }
  return (
    <header className={S.bar}>
      <a href="#main-content" className={S.skip} onClick={skipToMain}>{t('bar.skip')}</a>
      {/* The cookie banner, right behind the skip link (ConsentSlot.js). */}
      <ConsentSlot />
      <Logo className={S.logo} />
      <div className={S.title}>
        <p className={S.name}>{t('bar.title')}</p>
        <p className={S.subtitle}>{listening && device ? t('bar.device', device) : t('bar.shared')}</p>
      </div>
      <StatusChip state={chip[0]} className={S.chip}>{chip[1]}</StatusChip>
      {listening && onDisconnect && (
        <Button variant="secondary" icon={Unplug} className={S.disconnect} onClick={onDisconnect}>{t('listen.disconnect')}</Button>
      )}
    </header>
  );
}
