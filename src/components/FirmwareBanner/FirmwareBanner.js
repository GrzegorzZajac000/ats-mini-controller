'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { TriangleAlert, ExternalLink, X } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import { getDevice, DEVICE_IDS } from '@/devices/registry';
import { BERNDT_BAUD_RATE, checkSilentRadio, openPortLacksUsbId } from '@/hooks/useFirmwareDetection';
import HelpMessages from '@/shell/HelpMessages/HelpMessages';
import { UNIDENTIFIED_COMMAND_GAP_MS } from '@/services/firmwareIdentityPacing';
import S from './FirmwareBanner.module.scss';

// Lazy copy (HelpConnect), so it renders only inside <HelpMessages>.
function WrongPortLine() {
  const t = useTranslations('HelpConnect');
  return <span className={S.description}>{t('silentNoUsbId')}</span>;
}

/**
 * Confirmation banner for the firmware detector's 'ask' decisions (see
 * src/services/FirmwareDetector.js) and the Berndt baud-reopen fallback.
 *
 * Two firmwares (official, Monster) are auto-selected silently and never
 * reach this component at all — it exists ONLY for the one switch that is
 * dangerous to get wrong: Berndt reuses official's command characters for
 * different actions, so a wrong guess would silently remap the user's
 * keyboard. That is why every branch below requires an explicit click.
 *
 * Renders one of four things, all sharing the same `role="status"` shell:
 *   - `decision.profileId === 'berndt'` — a fingerprint or non-Monster probe
 *     reply suggested Berndt. Primary action confirms it.
 *   - `decision.profileId === 'official'` — the probe drew NO reply at all.
 *     Per the detector's own ambiguity rule this names the FAR likelier
 *     cause (remote control still off — Settings → USB Port → Ad hoc is not
 *     the factory default) as the primary message, and offers "actually,
 *     this is Berndt" only as a secondary action.
 *
 * THIS COMPONENT PUTS NO BYTES ON THE WIRE ITSELF. The official-ask branch
 * once carried a button that sent the log toggle 't' straight away, defended
 * as "the ACTIVE profile's own character". That defence was empty: during
 * an 'ask' the active profile is ALWAYS official — Berndt is never
 * auto-selected (see FirmwareDetector.js) — so the click sent official's
 * 't' to a radio the app had just said it could not identify. On
 * targetBLEtest 't' is one of the single-letter tokens whose meaning was
 * never established (the single-letter set exists only in that build).
 *
 * The no-reply branch now offers "Check again" (2026-12-07). Official 2.47+ throws away what arrived while its port was
 * off, so after the person switches to Ad hoc nothing ever asks the radio
 * again and they had to reconnect. The press goes to
 * ConnectionService.checkSilentRadio, which refuses unless the silence ask
 * still stands and then sends what the bootstrap's nudge already sends in
 * this state, and a reconnect sends again: '$' first, then 't' when no
 * status frame follows. When '$' draws nothing (port still off, or no saved
 * slot) the toggles go out in pairs unless a frame answers the first, so a
 * press that finds nothing leaves the radio's log as it was (see there).
 * Unlike the old button it never sends 't' outside that state, but like the
 * nudge, its 't' can reach a silent Berndt BLE build. The instruction stays
 * the headline: enable Settings → USB Port → Ad hoc on the receiver.
 *   - `decision.type === 'unidentified'` — the radio ANSWERED and nothing
 *     matched. This branch names no firmware, because the detector does not
 *     know one: it says what the radio sent (a short sample, straight off
 *     the wire), says that commands are being spaced out at the slowest pace
 *     any supported firmware needs, and offers the same Berndt escape hatch
 *     for a user who recognises the output. It replaced a branch that called
 *     every unrecognised reply Berndt.
 *   - `decision.type === 'recheck'` — a remembered Berndt choice is due for
 *     a re-check and the radio has stayed silent (FirmwareDetector's
 *     RECHECK_SILENCE_MS). Primary: forget it and disconnect, so the next
 *     connection detects from scratch; secondary: it is still Berndt.
 *   - `reconnectNeeded` — the intended baud-reopen mechanism
 *     (port.close()/port.open() on the already-held port) failed; the
 *     choice is already persisted, this just asks for one more Connect
 *     click instead of leaving a dead connection.
 *
 * Accessibility (WCAG 2.2 AA): `role="status"` announces the banner where
 * it stands and nothing here moves focus to it — the banner appears on an
 * asynchronous detector decision, not on anything the user did, so taking
 * focus would be a change of context the user never requested (SC 3.2.2 /
 * 3.2.5) and would yank the caret out of whatever they were typing. Focus
 * enters only deliberately (Tab or a click), and is handed back when the
 * banner goes away (see the effect below) — every action it offers removes
 * the focused element from the DOM. Plus a real keyboard-operable dismiss
 * button, the external firmware-docs link marked as leaving the site, and
 * no focus trap — Tab moves on into the rest of the page exactly as it
 * would with any other in-flow content.
 */
export default function FirmwareBanner({
  decision,
  reconnectNeeded,
  berndtInfo,
  onConfirmBerndt,
  onDismiss,
  onDismissReconnect,
  onKeepChoice,
  onRedetect,
  // "Check again" on the no-reply branch; resolves to the check's outcome
  // (ConnectionService.checkSilentRadio). A default, so a host need not wire it.
  onCheckAgain = checkSilentRadio,
}) {
  const t = useTranslations('FirmwareBanner');
  // Ties the sample list to its own heading without a hand-written id.
  const sampleLabelId = useId();
  // Whether focus currently sits inside the banner, and where it came from
  // when it entered. Both are written by the focus/blur handlers below, and
  // read only while the banner is being taken off the page.
  const hasFocusRef = useRef(false);
  const returnFocusRef = useRef(null);
  const bannerRef = useRef(null);
  const dismissRef = useRef(null);
  // "Check again": 'checking' or 'noReply', and the decision it belongs to,
  // so a newer decision starts clean without an effect resetting it.
  const [check, setCheck] = useState({ decision: null, state: null });
  const checkState = decision && check.decision === decision ? check.state : null;
  const decisionRef = useRef(decision);
  useEffect(() => { decisionRef.current = decision; }, [decision]);

  const visible = Boolean(decision) || reconnectNeeded;

  // Nothing focuses the banner when it appears: an asynchronous detection
  // result is not a user request, and role="status" already announces it.
  //
  // The other half is this cleanup, which runs exactly when the banner goes
  // away (every action it offers — confirm, dismiss — removes the focused
  // element from the DOM, dropping focus to <body> and
  // restarting Tab order at the top of the page). If focus was inside at
  // that moment it goes back where it came from, or to the main landmark
  // when it came from nowhere (a click, or a focus set programmatically).
  useEffect(() => {
    if (!visible) return undefined;
    return () => {
      if (!hasFocusRef.current) return;
      hasFocusRef.current = false;
      const previous = returnFocusRef.current;
      returnFocusRef.current = null;
      if (previous && previous.isConnected && typeof previous.focus === 'function') {
        previous.focus();
        return;
      }
      const main = document.querySelector('main');
      if (!main) return;
      // A landmark is not focusable on its own; -1 lets focus rest there
      // without adding it to the tab order.
      main.tabIndex = -1;
      main.focus();
    };
  }, [visible]);

  // The banner can also stay up while the control holding focus goes: a
  // newer decision re-renders it without "Check again" or the escape hatch.
  // Removing the focused element drops focus to <body>; the dismiss button is
  // in every branch, so focus lands there instead.
  useEffect(() => {
    if (!visible || !hasFocusRef.current) return;
    const banner = bannerRef.current;
    if (!banner || banner.contains(document.activeElement)) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    dismissRef.current?.focus();
  }, [visible, decision]);

  // `relatedTarget` on focusin is where focus came FROM — null for a mouse
  // click, which is what the landmark fallback above is for. Recorded only
  // on the way IN, so moving between the banner's own buttons never
  // overwrites the outside element focus has to return to.
  const handleFocus = e => {
    if (!hasFocusRef.current) {
      returnFocusRef.current = e.relatedTarget instanceof HTMLElement ? e.relatedTarget : null;
    }
    hasFocusRef.current = true;
  };

  // focusout's `relatedTarget` is where focus is going; still inside the
  // banner means focus never actually left it.
  const handleBlur = e => {
    if (!e.currentTarget.contains(e.relatedTarget)) hasFocusRef.current = false;
  };

  // Escape dismisses, in addition to the plain dismiss button — scoped to
  // the banner itself (fires only while focus is inside it), so it adds a
  // keyboard path without any global listener and without trapping Tab.
  const handleKeyDown = e => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    if (reconnectNeeded) onDismissReconnect();
    else onDismiss();
  };

  // One check at a time. The outcome is shown only while the same decision
  // stands: 'identified' and 'answered' replace the banner anyway. Every
  // other outcome that leaves this banner up ('noReply', and the rare
  // 'refused' or 'closed' when the service moved on without a new decision)
  // still means the radio has not answered, so the press is never silent.
  const handleCheckAgain = async () => {
    if (checkState === 'checking') return;
    const asked = decision;
    setCheck({ decision: asked, state: 'checking' });
    let outcome;
    try {
      outcome = await onCheckAgain();
    } catch {
      outcome = 'noReply';
    }
    if (decisionRef.current !== asked) return;
    const answered = outcome === 'identified' || outcome === 'answered';
    setCheck({ decision: asked, state: answered ? null : 'noReply' });
  };

  if (!visible) return null;

  const isUnidentified = decision?.type === 'unidentified';
  const isBerndtAsk = decision?.profileId === DEVICE_IDS.ATS_MINI_BERNDT;
  const isOfficialAsk = decision?.profileId === DEVICE_IDS.ATS_MINI_OFFICIAL;
  const officialDevice = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);

  let title;
  let description;
  let docsUrl;
  let sample = null;
  let primaryAction = null;
  let secondaryAction = null;
  let checkStatus = null;
  let wrongPort = false;
  let dismissHandler = onDismiss;
  let dismissLabel = t('dismiss');

  if (reconnectNeeded) {
    title = t('reconnect.title');
    description = t('reconnect.description', { baudRate: BERNDT_BAUD_RATE });
    docsUrl = berndtInfo.docsUrl;
    dismissHandler = onDismissReconnect;
    dismissLabel = t('reconnect.dismiss');
  } else if (decision?.type === 'recheck') {
    title = t('recheck.title');
    description = t('recheck.description');
    docsUrl = officialDevice.docsUrl;
    primaryAction = (
      <button type="button" className={S.primary} onClick={onRedetect}>
        {t('recheck.redetect')}
      </button>
    );
    secondaryAction = (
      <button type="button" className={S.secondary} onClick={onKeepChoice}>
        {t('recheck.keep')}
      </button>
    );
  } else if (isUnidentified) {
    title = t('unidentified.title');
    description = t('unidentified.description', {
      seconds: Math.round(UNIDENTIFIED_COMMAND_GAP_MS / 1000),
    });
    // The ATS Mini's own firmware docs, not any one build's: the point of
    // this branch is that which build this is has not been established.
    docsUrl = officialDevice.docsUrl;
    sample = Array.isArray(decision.sample) ? decision.sample : null;
    // No primary action — there is nothing to apply. Same secondary escape
    // hatch the silence branch carries, and for the same reason: the user
    // may recognise what the radio sent even though the app does not.
    secondaryAction = (
      <button type="button" className={S.secondary} onClick={onConfirmBerndt}>
        {t('unidentified.actuallyBerndt')}
      </button>
    );
  } else if (isBerndtAsk) {
    title = t('berndt.title');
    description = t('berndt.description');
    docsUrl = berndtInfo.docsUrl;
    primaryAction = (
      <button type="button" className={S.primary} onClick={onConfirmBerndt}>
        {t('berndt.confirm')}
      </button>
    );
  } else if (isOfficialAsk && decision.evidence === 'cat') {
    // The radio answered the CAT probe (FirmwareDetector's CAT_PROBE) with a
    // Kenwood error reply: this is the official firmware with its port set
    // to CAT TS-2000. Nothing to send and no other firmware to suspect, so
    // no actions beyond dismiss; the fix is on the radio's menu.
    title = t('catMode.title');
    description = t('catMode.description');
    docsUrl = officialDevice.docsUrl;
  } else if (isOfficialAsk) {
    title = t('adHoc.title');
    description = t('adHoc.description');
    // Silence from a port that is not a USB device: the likelier cause is the
    // port, not the radio's menu, so that line comes first.
    wrongPort = openPortLacksUsbId();
    docsUrl = officialDevice.docsUrl;
    // The fix for the likelier cause is on the radio's own menu; "Check
    // again" asks the radio once more after it, so the person need not
    // reconnect (see the header comment for what that sends, and when).
    // aria-disabled while a check runs, never native `disabled`: the button
    // keeps focus, and the status line below says what is happening.
    const checking = checkState === 'checking';
    primaryAction = (
      <button
        type="button"
        className={S.primary}
        onClick={handleCheckAgain}
        aria-disabled={checking ? 'true' : undefined}
      >
        {t('adHoc.checkAgain')}
      </button>
    );
    // Its own small live region, so only this line is read out; the banner's
    // role="status" would otherwise re-read the whole banner on each change.
    // Always rendered, so the region exists before its text changes.
    checkStatus = (
      <span className={S.description} aria-live="polite" aria-atomic="true">
        {checking ? t('adHoc.checking') : checkState === 'noReply' ? t('adHoc.stillNoReply') : ''}
      </span>
    );
    // The secondary escape hatch the ambiguity rule calls for: the far
    // likelier cause is named as the PRIMARY message above; this stays a
    // quiet secondary action, never the headline. Its answer is remembered
    // provisionally (useFirmwareDetection.confirmBerndt): the next silent
    // connection asks again.
    secondaryAction = (
      <button type="button" className={S.secondary} onClick={onConfirmBerndt}>
        {t('adHoc.actuallyBerndt')}
      </button>
    );
  } else {
    // Decision shape the banner doesn't know how to render (should not
    // happen — every 'ask' decision today names either 'berndt' or
    // 'official', and every other renderable decision is 'unidentified').
    // Render nothing rather than a blank, confusing banner.
    return null;
  }

  return (
    <div
      ref={bannerRef}
      className={S.banner}
      role="status"
      onKeyDown={handleKeyDown}
      onFocus={handleFocus}
      onBlur={handleBlur}
    >
      <TriangleAlert size={20} className={S.icon} aria-hidden="true" />
      <div className={S.body}>
        <span className={S.title}>{title}</span>
        {wrongPort && <HelpMessages><WrongPortLine /></HelpMessages>}
        <span className={S.description}>{description}</span>
        {checkStatus}
        {sample && sample.length > 0 && (
          // The evidence the verdict rests on, verbatim. A user who knows
          // their own firmware can read these lines and answer the question
          // the app could not; without them the banner is an assertion with
          // nothing behind it. <ul>, not a <pre> block, so a screen reader
          // announces a list of N lines rather than one run-on string.
          <>
            <span className={S.sampleLabel} id={sampleLabelId}>{t('unidentified.sampleLabel')}</span>
            <ul className={S.sample} aria-labelledby={sampleLabelId}>
              {sample.map((line, index) => (
                <li key={`${index}-${line}`}>{line}</li>
              ))}
            </ul>
          </>
        )}
        <span className={S.links}>
          <a href={docsUrl} target="_blank" rel="noopener noreferrer" className={S.link}>
            {t('firmwareDocsLink')}
            <ExternalLink size={12} aria-hidden="true" />
            <span className={S.srOnly}>{t('opensInNewTab')}</span>
          </a>
          <Link href="/guides/alternative-firmware" className={S.link}>
            {t('whatDoesThisMean')}
          </Link>
        </span>
      </div>
      <div className={S.actions}>
        {primaryAction}
        {secondaryAction}
        <button ref={dismissRef} type="button" className={S.dismiss} onClick={dismissHandler} aria-label={dismissLabel} title={dismissLabel}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
