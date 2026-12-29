'use client';

import { memo } from 'react';
import { useTranslations } from 'next-intl';
import S from './Terminal.module.scss';
import { Trash2, Download } from 'lucide-react';
import useTerminal from '@/hooks/useTerminal';

// useTerminal() is called HERE, not threaded in as props from a shared
// context. `logs` grows on nearly every raw wire line while the device
// streams (WireDecoder mirrors ordinary status lines into the terminal via
// `_logReceived` — see that file), so it changes at roughly the same rate
// `deviceStatus` does. This component is the ONLY real consumer of
// useTerminal() (see DeviceControlContext.js's own comment), so the value
// must not be shared through that context rather than memoized harder:
// nothing else in the app subscribes to it, so its churn cannot leak into
// an unrelated consumer via a shared context.
// The Terminal side panel's body (the controller's SidePanel draws the
// title, close and open state).
function Terminal({ host }) {
  const t = useTranslations('Terminal');
  const { logs, terminalRef, clearLogs, exportLogs } = useTerminal();

  const content = (
    <div
      className={S.content}
      ref={terminalRef}
      // A role="log" region, left silent (aria-live="off"): the stream
      // mirrors every status line, far too chatty to announce.
      role="log"
      aria-live="off"
      tabIndex={0}
      aria-label={host.label}
    >
      <pre>
        {logs.length === 0 ? (
          <div>{t('emptyState')}</div>
        ) : (
          logs.map(log => (
            <div key={log.id}>{log.text}</div>
          ))
        )}
      </pre>
    </div>
  );

  // Actions live below the log content (not level with the header) and stay
  // visible while the log scrolls.
  const footer = (
    <div className={S.footer}>
      <button
        type="button"
        onClick={clearLogs}
        disabled={logs.length === 0}
        title={t('clearTitle')}
      >
        <Trash2 /> {t('clear')}
      </button>
      <button
        type="button"
        onClick={exportLogs}
        disabled={logs.length === 0}
        title={t('exportTitle')}
      >
        <Download /> {t('export')}
      </button>
    </div>
  );

  return <div className={S.hosted}>{content}{footer}</div>;
}

// Memoized — harmless now that it takes no props (memo() always bails out on
// an empty prop set); re-renders only when useTerminal()'s own state
// actually changes, and no longer at all because some UNRELATED consumer of
// a shared context re-rendered it.
export default memo(Terminal);
