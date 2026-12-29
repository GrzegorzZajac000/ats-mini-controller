'use client';

import { AlertTriangle, Send, Usb } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import S from './SdrConnectCard.module.scss';

/**
 * The connect-failure states: one
 * banner per error code, each with its own copy and actions. Failures the
 * user must act on are role="alert"; the quiet picker-cancel line (rendered
 * by the card, not here) is role="status". Nothing relies on colour alone —
 * every state has a title, a body and named buttons.
 *
 * `busy` ('retry' | 'continueBasic'): the card is reopening the stick from
 * this banner's button, which stays (focusable, aria-busy) instead of the
 * banner going away under the user's focus. `repeat`: how many failures in
 * a row had this code. From the second on the alert says so ("Attempt 2
 * failed as well"), so its text changes and a retry that failed again is
 * announced, where the remount used to do it; for WinUSB the body then
 * names the other causes (another program or tab holding the stick, the
 * wrong interface or device in Zadig), and "Copy details" offers the
 * browser's error class.
 *
 * Each banner marks itself as where the person may leave the connect
 * (`data-flow` sdr_connect_error, the code as its step): a tab closed with
 * the advice still on screen is a flow_abandon (frictionTracker.js). Not
 * while its own reopen runs: the connect's step says where that one is.
 */
export default function SdrConnectErrors({ error, actions, busy = null, repeat = 1 }) {
  const t = useTranslations('SdrConnect.errors');
  const tr = useTranslations('Report');
  if (!error) return null;
  const { code } = error;
  const again = repeat > 1;
  // "Send a report" for every failure here (a closed picker is not one: the
  // card shows its own quiet line). Only the code goes with it, never `detail`.
  // The variant is the one of the banner's other secondary action.
  const report = variant => (
    <Button variant={variant} icon={Send} aria-haspopup="dialog" onClick={() => actions.report(code)}>{tr('action')}</Button>
  );
  const retry = variant => (
    <Button variant={variant} loading={busy === 'retry'} onClick={actions.retry}>{t('retry')}</Button>
  );
  const copyDetails = () => (
    <Button variant="ghost" onClick={() => actions.copyDetails(error)}>{t('copyDetails')}</Button>
  );
  // The banner's frame: a fixed word as its flow step (never the error's
  // free text), and the attempt line under the title once a retry failed.
  const frame = (step, Icon, title, body, buttons) => (
    <div
      className={S.error}
      role="alert"
      data-testid={`sdr-error-${step}`}
      {...(busy ? {} : { 'data-flow': 'sdr_connect_error', 'data-flow-step': step })}
    >
      <Icon className={S.errorIcon} aria-hidden="true" />
      <p className={S.errorTitle}>{title}</p>
      {again && <p className={S.errorBody} data-sdr-error-attempt="">{t('repeatAttempt', { count: repeat })}</p>}
      <p className={S.errorBody}>{body}</p>
      <div className={S.errorActions}>{buttons}</div>
    </div>
  );

  if (code === 'no-usb') {
    return frame('no-usb', Usb, t('noUsbTitle'), t('noUsbBody'), (
      <>
        <Button variant="secondary" onClick={actions.copyLink}>{t('copyLink')}</Button>
        {report('secondary')}
      </>
    ));
  }

  if (code === 'winusb') {
    return frame('winusb', AlertTriangle, t('winusbTitle'), again ? t('winusbRepeatBody') : t('winusbBody'), (
      <>
        <Button variant="primary" onClick={actions.showHow}>{t('showHow')}</Button>
        {retry('ghost')}
        {again && copyDetails()}
        {report('ghost')}
      </>
    ));
  }

  // On Linux Chromium rejects open() with SecurityError ("Access denied")
  // when the user may not open the device node: a missing udev rule, or a
  // snap Chromium without raw-usb. The kernel driver is not the cause then,
  // so the banner gives the permission fix. Same code (and flow step), so
  // reports and analytics keep counting it as linux-busy with its class.
  if (code === 'linux-busy' && error.cause === 'SecurityError') {
    return frame('linux-busy', AlertTriangle, t('linuxAccessTitle'), t('linuxAccessBody'), (
      <>
        <Button variant="secondary" onClick={actions.copyUdevRule}>{t('copyUdevRule')}</Button>
        {retry('ghost')}
        {report('ghost')}
      </>
    ));
  }

  if (code === 'linux-busy') {
    return frame('linux-busy', AlertTriangle, t('linuxBusyTitle'), t('linuxBusyBody'), (
      <>
        <Button variant="secondary" onClick={actions.copyBlacklist}>{t('copyBlacklist')}</Button>
        {retry('ghost')}
        {report('ghost')}
      </>
    ));
  }

  if (code === 'unknown-tuner') {
    return frame('unknown-tuner', AlertTriangle, t('unknownTunerTitle'), t('unknownTunerBody'), (
      <>
        <Button variant="secondary" loading={busy === 'continueBasic'} onClick={actions.continueBasic}>{t('continueBasic')}</Button>
        {copyDetails()}
        {report('ghost')}
      </>
    ));
  }

  // The generic fallback (transfer failures on macOS/Android/ChromeOS and
  // anything unclassified): consistent with the designed states, with the
  // engine message one copy away. The design draws no generic card — this is the
  // honest stand-in, not a designed state.
  return frame('transfer', AlertTriangle, t('transferTitle'), t('transferBody'), (
    <>
      {retry('ghost')}
      {copyDetails()}
      {report('ghost')}
    </>
  ));
}
