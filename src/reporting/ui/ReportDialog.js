'use client';

import { Send } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { track } from '@/analytics/track';
import { CONTACT_EMAIL } from '@/const/site';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import Field from '@/ui/Field/Field';
import Switch from '@/ui/Switch/Switch';
import { buildReport, MAX_DESCRIPTION } from '../buildReport';
import { MAX_LOG_LINES } from '../connectionLogBuffer';
import S from './ReportDialog.module.scss';

const ENDPOINT = '/api/report';

// Nothing in here is scrubbed or changed after buildReport: `report` is the
// object the preview prints and the object that is posted.
async function post(report) {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(report),
  });
  return res.status === 204;
}

/**
 * "Send report": an optional description, the switch for the connection log,
 * the FULL report as it will be sent, and Send. Mounted afresh on every
 * opening (`key` in ReportRoot), so each one starts from a clean form.
 * `source` and `error` say where it was opened from and what failed there.
 */
export default function ReportDialog({ open, onClose, source, error }) {
  const t = useTranslations('Report');
  const ids = useId();
  const [description, setDescription] = useState('');
  const [includeLog, setIncludeLog] = useState(true);
  const [phase, setPhase] = useState('idle'); // idle | sending | sent | failed
  const doneRef = useRef(null);

  // The log and the device are read when the dialog opens and when the person
  // changes something, never behind their back while the preview is on screen.
  const report = useMemo(
    () => buildReport({ error, source, includeLog, description }),
    [error, source, includeLog, description],
  );

  useEffect(() => {
    if (phase === 'sent') doneRef.current?.focus();
  }, [phase]);

  const submit = async () => {
    if (phase === 'sending') return;
    setPhase('sending');
    let ok = false;
    try {
      ok = await post(report);
    } catch {
      ok = false;
    }
    if (ok) track('report_sent', { placement: source });
    setPhase(ok ? 'sent' : 'failed');
  };

  const sent = phase === 'sent';
  const statusText = { sending: t('statusSending'), sent: t('statusSent'), failed: t('statusFailed') }[phase] ?? '';

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('title')}
      titleIcon={Send}
      size="md"
      focusTitle
      description={t('intro')}
      bodyClassName={S.body}
      footer={sent ? (
        <Button ref={doneRef} variant="primary" onClick={onClose}>{t('done')}</Button>
      ) : (
        <>
          <Button variant="secondary" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" icon={Send} loading={phase === 'sending'} onClick={submit}>{t('send')}</Button>
        </>
      )}
    >
      <Field label={t('descriptionLabel')} hint={t('descriptionHint', { max: MAX_DESCRIPTION })}>
        {props => (
          <textarea
            {...props}
            className={S.textarea}
            rows={4}
            maxLength={MAX_DESCRIPTION}
            value={description}
            disabled={sent}
            onChange={event => setDescription(event.target.value)}
          />
        )}
      </Field>

      <Switch
        checked={includeLog}
        onChange={setIncludeLog}
        disabled={sent}
        label={t('includeLog')}
        description={t('includeLogDescription', { count: MAX_LOG_LINES })}
      />

      <section className={S.preview} aria-labelledby={`${ids}-preview`}>
        <h3 id={`${ids}-preview`} className={S.previewTitle}>{t('previewTitle')}</h3>
        {/* Scrollable, so it must be reachable from the keyboard (2.1.1). */}
        <pre className={S.pre} tabIndex={0} role="region" aria-label={t('previewLabel')}>{JSON.stringify(report, null, 2)}</pre>
      </section>

      <p className={S.contact}>
        {t.rich('contact', {
          link: chunks => <a href={`mailto:${CONTACT_EMAIL}`} className={S.inline}>{chunks}</a>,
        })}
      </p>

      {/* Always in the DOM before its text is written, or it would not be announced (4.1.3). */}
      <p role="status" className={S.status} data-state={phase}>{statusText}</p>
    </Dialog>
  );
}
