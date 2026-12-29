'use client';

import { CircleStop, Copy, Lock, RotateCcw, ScanLine, Share2, TriangleAlert, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { MAX_GUESTS } from '@/bridge/protocol';
import { realInputs } from '@/bridge/host/audioInput';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { BRIDGE_PANEL_ID, useBridgeState } from '@/shell/bridgeStore';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import Field from '@/ui/Field/Field';
import IconButton from '@/ui/IconButton/IconButton';
import Input from '@/ui/Input/Input';
import Select from '@/ui/Select/Select';
import Switch from '@/ui/Switch/Switch';
import { firstVisible } from '../focusReturn';
import { copyText } from '../parts/copyText';
import QrImage from '../parts/QrImage';
import SecretField from '../parts/SecretField';
import S from './SharingPanel.module.scss';

// Presses and focus moves that do not count as "leaving" the panel.
const KEEP_OPEN = `[aria-controls="${BRIDGE_PANEL_ID}"], dialog, [role="alertdialog"], [data-inert-exempt]`;

/**
 * The sharing panel: link
 * (with its QR on request), password, the guests with "Take control back" and
 * "Disconnect", the control switch, and Stop. On every page while sharing,
 * opened from the "Sharing · N guests" chip. Focus moves in when it opens and
 * back to the chip when it closes; Escape closes it.
 */
export default function SharingPanel({ view, actions }) {
  const t = useTranslations('Bridge.panel');
  const td = useTranslations('Bridge.dialog');
  const tc = useTranslations('Bridge.copied');
  const { toast, audio } = useDeviceControlContext();
  const locale = useLocale();
  const titleId = useId();
  const linkId = useId();
  const ref = useRef(null);
  const openerRef = useRef(null);
  const guestsHeadingRef = useRef(null);
  // What had focus inside the panel: { el, guestId, index }, null outside it.
  const focusRef = useRef(null);
  const [qr, setQr] = useState(false);
  const { signalingLost } = useBridgeState();
  const open = view.panelOpen && view.stage === 'active';
  const session = view.session ?? { guests: [] };
  const guests = session.guests;

  useEffect(() => {
    if (!open) return undefined;
    const panel = ref.current;
    openerRef.current = document.activeElement;
    const frame = requestAnimationFrame(() => panel?.focus({ preventScroll: true }));
    // Non-modal, and the 440 px card covers the page's end edge: an outside
    // press closes it (WCAG 2.4.11), except on the chip that toggles it (its
    // own click closes it; closing here would reopen it), on a dialog this
    // panel opened (Stop) and on a toast. Focus stays where the press went.
    const onPointerDown = event => {
      const target = event.target;
      if (!(target instanceof Element) || panel?.contains(target) || target.closest(KEEP_OPEN)) return;
      actions.closePanel();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', onPointerDown, true);
      focusRef.current = null;
      const active = document.activeElement;
      if (!active || active === document.body || panel?.contains(active)) {
        // The chip is there for as long as the share runs; the opener may be
        // a menu item that has since gone.
        const opener = firstVisible([`[aria-controls="${BRIDGE_PANEL_ID}"]`]) ?? openerRef.current;
        if (opener instanceof HTMLElement && document.contains(opener)) opener.focus({ preventScroll: true });
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- actions is the controller singleton
  }, [open]);

  // What had focus can go away under the user: "Take control back" removes
  // itself, a guest's row goes when the peer closes, the audio input picker
  // goes once the input works again. Focus would fall to <body>, where Escape
  // never reaches the panel (WCAG 2.4.3): keep it here, on that guest's (or
  // the next guest's) Disconnect, else the Guests heading, else the panel.
  useEffect(() => {
    const lost = focusRef.current;
    const panel = ref.current;
    if (!open || !lost || !panel || lost.el.isConnected) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const rows = [...panel.querySelectorAll('[data-guest-id]')];
    const row = lost.guestId === null ? null : rows.find(r => r.dataset.guestId === lost.guestId) ?? rows[lost.index];
    const target = row?.querySelector('[data-disconnect]') ?? guestsHeadingRef.current ?? panel;
    target.focus({ preventScroll: true });
  });

  if (view.stage !== 'active') return null;
  const copy = (text, done, failed = tc('failed')) => copyText(text, { showToast: toast.showToast, done, failed });
  // When a guest joined, on the host's own clock (the radio's readouts are UTC; this is not).
  const since = new Intl.DateTimeFormat(locale, { timeStyle: 'short' });
  const states = [
    signalingLost && session.signaling !== 'expired' && session.signaling !== 'failed' ? 'offline' : session.signaling === 'reconnecting' && 'reconnecting',
    (session.signaling === 'expired' || session.signaling === 'failed') && 'expired',
    session.turn === 'unavailable' && 'turn',
    session.lockedOut && 'lockedOut',
    session.radioLost && 'radioLost',
  ].filter(Boolean);

  return (
    <aside
      ref={ref}
      id={BRIDGE_PANEL_ID}
      role="complementary"
      aria-labelledby={titleId}
      tabIndex={-1}
      hidden={!open}
      className={S.panel}
      data-motion=""
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.stopPropagation();
          actions.closePanel();
        }
      }}
      onFocus={event => {
        const row = event.target.closest('[data-guest-id]');
        const rows = row ? [...ref.current.querySelectorAll('[data-guest-id]')] : [];
        focusRef.current = { el: event.target, guestId: row?.dataset.guestId ?? null, index: rows.indexOf(row) };
      }}
      onBlur={event => {
        // Focus moved to another part of the page: close, and leave it there.
        // (No relatedTarget: what had focus may have just been removed.)
        const next = event.relatedTarget;
        if (next instanceof Element && !ref.current?.contains(next)) {
          focusRef.current = null;
          if (!next.closest(KEEP_OPEN)) actions.closePanel();
        }
      }}
    >
      <header className={S.header}>
        <Share2 className={S.titleIcon} aria-hidden="true" />
        <div className={S.heading}>
          <h2 id={titleId} className={S.title}>{t('title')}</h2>
          <Badge tone="accent">{t('badge', { count: guests.length })}</Badge>
        </div>
        <IconButton icon={X} label={t('close')} className={S.close} onClick={actions.closePanel} />
      </header>
      <div className={S.body}>
        {/* Plain text, not a live region: the polite toasts announce the changes. */}
        {states.length > 0 && (
          <div className={S.states}>
            {states.map(key => (
              <p key={key} className={S.state}><TriangleAlert className={S.icon} aria-hidden="true" />{t(`state.${key}`)}</p>
            ))}
          </div>
        )}
        {session.audioLost && (
          <div className={S.audioLost}>
            <p className={S.state}><TriangleAlert className={S.icon} aria-hidden="true" />{t('audioLost')}</p>
            <Field label={t('audioInput')}>
              {p => (
                <Select {...p} value="" onChange={e => audio.selectInput(e.target.value || undefined)}>
                  <option value="">{td('audioChoose')}</option>
                  {realInputs(audio.inputDevices).map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || d.deviceId}</option>)}
                </Select>
              )}
            </Field>
            {/* A re-pick that failed (permission, a busy device): why, next to the picker. */}
            {audio.micError && <p className={S.error} role="alert"><TriangleAlert className={S.icon} aria-hidden="true" />{audio.micError}</p>}
          </div>
        )}

        <div className={S.field}>
          <label htmlFor={linkId} className={S.label}>{t('link')}</label>
          <Input
            id={linkId}
            readOnly
            value={view.link}
            onFocus={e => e.target.select()}
            end={(
              <>
                {/* One name; aria-pressed says whether the code is shown. */}
                <IconButton icon={ScanLine} label={t('showQr')} pressed={qr} size="sm" onClick={() => setQr(v => !v)} />
                {/* Named for the action; "Link copied" is the toast copyText shows (role=status). */}
                <IconButton icon={Copy} label={td('copyLink')} size="sm" onClick={() => copy(view.link, tc('link'))} />
              </>
            )}
          />
          {qr && <QrImage link={view.link} className={S.qr} />}
        </div>
        <SecretField label={t('password')} value={view.password} onCopy={(text, shown) => copy(text, tc('password'), tc(shown ? 'failedPasswordShown' : 'failedPassword'))} />

        <section className={S.guests} aria-labelledby={`${titleId}-guests`}>
          <div className={S.row}>
            <h3 ref={guestsHeadingRef} id={`${titleId}-guests`} className={S.label} tabIndex={-1}>{t('guests')}</h3>
            <span className={S.count}>{t('guestsCount', { count: guests.length, max: MAX_GUESTS })}</span>
          </div>
          {guests.length === 0 ? <p className={S.muted}>{t('noGuests')}</p> : (
            <ul className={S.list}>
              {guests.map(g => (
                <li key={g.guestId} className={S.guest} data-guest-id={g.guestId}>
                  <span className={S.avatar} aria-hidden="true">{`G${g.label}`}</span>
                  <div className={S.guestText}>
                    <p className={S.guestName}>
                      {t('guestName', { n: g.label })}
                      {g.controlling && <Badge tone="accent">{t('controlling')}</Badge>}
                    </p>
                    <p className={S.muted}>{t('guestMeta', { time: since.format(g.since), path: g.path ?? 'unknown', rtt: Number.isFinite(g.rttMs) ? g.rttMs : 'none' })}</p>
                  </div>
                  {g.controlling && <IconButton icon={RotateCcw} label={t('takeBack', { n: g.label })} onClick={actions.takeControlBack} />}
                  <IconButton icon={X} label={t('disconnect', { n: g.label })} data-disconnect="" onClick={() => actions.kick(g.guestId)} />
                </li>
              ))}
            </ul>
          )}
        </section>

        <Switch label={t('muteTab.label')} description={t('muteTab.description')} checked={view.tabMuted} onChange={actions.setTabMuted} />
        <Switch label={t('control')} description={t('controlHint')} checked={view.control} onChange={actions.setControl} />
        <p className={S.note}><Lock className={S.icon} aria-hidden="true" />{t('lockNote')}</p>
        <p className={S.muted}>{t('disconnectNote')}</p>
      </div>
      <footer className={S.footer}>
        <Button variant="danger" icon={CircleStop} fullWidth onClick={actions.askStop}>{t('stop')}</Button>
      </footer>
    </aside>
  );
}
