'use client';

// App code (not a port).
// A multi-channel run's channels on its card,
// (the join rule "Decode here" uses is in channelJoin.js).
// A lazy part; the card's stylesheet module comes in as `S`, never imported.

import { X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useLayoutEffect, useRef } from 'react';
import Button from '@/ui/Button/Button';
import { useSdrFormat } from '../useSdrFormat';

/**
 * The channels of a run: each frequency, "Outside the capture" when it
 * is not fed, and Remove. The last channel's Remove stays focusable and
 * aria-disabled, described by why (Stop takes the run away). After a
 * removal focus goes to the next channel's Remove (else the previous one,
 * else the heading), never to <body>.
 */
export default function ChannelList({ S, name, channels, info, onRemove }) {
  const t = useTranslations('SdrDecoders');
  const fmt = useSdrFormat();
  const uid = useId();
  const headRef = useRef(null);
  const listRef = useRef(null);
  const refocus = useRef(null);
  const max = info?.needs?.channels?.max ?? channels.length;
  const span = info?.needs?.channels?.spanHz ?? 0;

  useLayoutEffect(() => {
    const at = refocus.current;
    if (at === null) return;
    refocus.current = null;
    const buttons = listRef.current?.querySelectorAll('button') ?? [];
    (buttons[Math.min(at, buttons.length - 1)] ?? headRef.current)?.focus();
  }, [channels]);

  const last = channels.length <= 1;
  return (
    <section className={S.channels} aria-labelledby={`${uid}-h`}>
      <h4 id={`${uid}-h`} ref={headRef} tabIndex={-1} className={S.channelsHead}>{t('channels.title')}</h4>
      <ul ref={listRef} className={S.channelList}>
        {channels.map((c, i) => {
          const freq = fmt.freqMhzExact(c.freqHz);
          return (
            <li key={c.freqHz} data-outside={c.outside ? '' : undefined}>
              <span>{`${freq} MHz`}</span>
              {c.outside && <span className={S.channelOut}>{t('channels.outside')}</span>}
              <Button
                variant="ghost"
                size="sm"
                icon={X}
                aria-label={t('channels.removeName', { freq })}
                aria-disabled={last ? 'true' : undefined}
                aria-describedby={last ? `${uid}-last` : undefined}
                onClick={() => {
                  if (last) return;
                  refocus.current = i;
                  onRemove(c.freqHz);
                }}
              >
                {t('channels.remove')}
              </Button>
            </li>
          );
        })}
      </ul>
      <p className={S.target}>
        {last && <span id={`${uid}-last`}>{`${t('channels.lastOne')} `}</span>}
        {t('channels.hint', { max, span: fmt.compactHz(span), name })}
      </p>
    </section>
  );
}
