'use client';

import { CircleStop, Share2, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useMemo, useRef } from 'react';
import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import useInlineCopy from '../parts/useInlineCopy';
import ActiveView from './ActiveView';
import SetupView from './SetupView';
import StartingView from './StartingView';
import useShareSetup from './useShareSetup';
import S from './ShareDialog.module.scss';

const ERROR_KEYS = { volume: 'errorVolume', audio: 'errorAudio', server: 'errorServer' };

/**
 * The Share dialog: setup → starting (volume ramp, room,
 * link) → sharing on. Focus starts on the audio input select and moves to
 * the dialog heading on every later stage change (the focused control is
 * gone, and the new stage starts with its title); Esc and X close it (and
 * cancel a start in progress). "Start sharing" stays focusable while
 * unavailable (aria-disabled) and says why through aria-describedby;
 * clicking it then shows the password error, if that is the reason.
 */
export default function ShareDialog({ view, actions }) {
  const t = useTranslations('Bridge.dialog');
  const tc = useTranslations('Bridge.copied');
  const selectRef = useRef(null);
  const bodyRef = useRef(null);
  const lastStage = useRef(view.stage);
  const blockedId = useId();
  const setupStage = view.stage === 'setup' || view.stage === 'error';
  const setup = useShareSetup(view.dialogOpen && setupStage, view.stage, view.error, view.dialogOpen);
  // A modal dialog: copy feedback stays inside it (a toast would sit under the backdrop).
  const messages = useMemo(() => ({ link: tc('link'), password: tc('password') }), [tc]);
  // A hidden password cannot be selected: it says to show it first; a shown one (always so in setup) says to select it.
  const failedMessages = useMemo(() => ({ link: tc('failed'), password: tc('failedPassword'), passwordShown: tc('failedPasswordShown') }), [tc]);
  const inline = useInlineCopy({ messages, failedMessages });
  const { reset: resetCopy } = inline;
  const copyPassword = (text, shown = true) => inline.copy('password', text, shown ? 'passwordShown' : 'password');

  // Copy feedback belongs to the view it came from: a new stage or a closed dialog starts clean.
  useEffect(() => { resetCopy(); }, [view.stage, view.dialogOpen, resetCopy]);

  useEffect(() => {
    if (lastStage.current === view.stage) return;
    lastStage.current = view.stage;
    if (!view.dialogOpen) return;
    const heading = bodyRef.current?.closest('dialog')?.querySelector('h2');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus();
  }, [view.stage, view.dialogOpen]);

  // Cancel, X and Esc without sharing: give back a capture this dialog opened.
  const close = () => {
    if (setupStage || view.stage === 'starting') setup.release();
    actions.closeDialog();
  };

  const start = () => {
    if (setup.blocked) {
      setup.password.check();
      return;
    }
    actions.start({ password: setup.password.password, control: setup.control });
  };

  let body;
  let footer;
  if (view.stage === 'starting') {
    body = <StartingView steps={view.steps} volume={view.volume} />;
    footer = <Button onClick={actions.cancel}>{t('cancel')}</Button>;
  } else if (view.stage === 'active') {
    body = <ActiveView link={view.link} password={view.password} control={view.control} copied={inline.copied} onCopyLink={text => inline.copy('link', text)} onCopyPassword={copyPassword} />;
    footer = (
      <>
        <Button variant="danger" icon={CircleStop} onClick={actions.askStop}>{t('stop')}</Button>
        <span className={S.spacer} />
        <Button variant="primary" onClick={actions.closeDialog}>{t('done')}</Button>
      </>
    );
  } else {
    body = <SetupView setup={setup} selectRef={selectRef} onCopyPassword={copyPassword} copied={inline.copied === 'password'} errorKey={view.stage === 'error' ? ERROR_KEYS[view.error] : null} />;
    footer = (
      <>
        {setup.blocked && <p id={blockedId} className={S.blocked}>{t(`blocked.${setup.blocked}`)}</p>}
        <Button data-track="share-cancel" onClick={close}>{t('cancel')}</Button>
        <Button
          variant="primary"
          icon={Share2}
          aria-disabled={setup.blocked ? true : undefined}
          aria-describedby={setup.blocked ? blockedId : undefined}
          className={setup.blocked ? S.unavailable : undefined}
          data-track="share-start"
          onClick={start}
        >
          {view.stage === 'error' ? t('retry') : t('start')}
        </Button>
      </>
    );
  }

  return (
    <Dialog
      open={view.dialogOpen}
      onClose={close}
      title={view.stage === 'active' ? t('titleActive') : t('title')}
      titleIcon={Share2}
      initialFocusRef={setupStage ? selectRef : undefined}
      className={S.dialog}
      footer={footer}
    >
      <div ref={bodyRef} className={S.stage} data-flow="share_radio" data-flow-step={view.dialogOpen && view.stage !== 'active' ? view.stage : undefined}>
        {body}
        {/* Copy feedback lives in the dialog: the toast stack is under a modal's backdrop. */}
        <VisuallyHidden aria-live="polite" data-testid="bridge-copy-live">{inline.announcement}</VisuallyHidden>
        {inline.failed && <p key={inline.failureKey} className={S.error} role="alert"><TriangleAlert className={S.icon} aria-hidden="true" />{inline.failedMessage}</p>}
      </div>
    </Dialog>
  );
}
