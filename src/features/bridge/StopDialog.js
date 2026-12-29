'use client';

import { CircleStop, TriangleAlert } from 'lucide-react';
import { useRef } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';

/**
 * "Stop sharing" and "Stop sharing to open the installer": an alertdialog whose default focus is the safe choice. For the
 * installer, `confirm.href` is where to go after stopping ("Stay here" stays);
 * null means the user already reached the installer another way, so the safe
 * choice leaves it for the page before and is called "Keep sharing".
 */
export default function StopDialog({ view, actions }) {
  const t = useTranslations('Bridge.stop');
  const router = useRouter();
  const keepRef = useRef(null);
  const confirm = view.confirm;
  const firmware = confirm?.kind === 'firmware';
  const count = view.session?.guests.length ?? 0;

  const keep = () => {
    actions.dismissConfirm();
    // Replace, not back(): after a Back arrival, back() would leave the page before the installer.
    if (firmware && confirm.href === null) router.replace(confirm.returnTo ?? '/');
  };
  const stop = async () => {
    const href = firmware ? confirm.href : null;
    await actions.stop();
    if (href) router.push(href);
  };

  return (
    <Dialog
      open={Boolean(confirm)}
      onClose={keep}
      role="alertdialog"
      size="sm"
      title={firmware ? t('firmwareTitle') : t('title')}
      titleIcon={TriangleAlert}
      titleIconTone="warning"
      description={firmware ? t('firmwareBody', { count }) : t('body', { count })}
      initialFocusRef={keepRef}
      footer={(
        <>
          <Button ref={keepRef} onClick={keep}>{firmware && confirm.href !== null ? t('stay') : t('keep')}</Button>
          <Button variant="danger" icon={firmware ? undefined : CircleStop} onClick={stop}>{firmware ? t('firmwareConfirm') : t('confirm')}</Button>
        </>
      )}
    />
  );
}
