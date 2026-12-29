'use client';

import { Play } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Card from '@/ui/Card/Card';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { frequencyLabel, slotLabel } from './guestFormat';
import refusalText from './refusalText';
import S from './MemoryCard.module.scss';

/**
 * The radio's memory slots, sent by the host only while guests may control:
 * a list of buttons, each tuning to its slot. No editing.
 */
export default function MemoryCard({ snapshot, session }) {
  const t = useTranslations('RemoteGuest');
  const { listener, refusal } = snapshot;
  return (
    <Card title={t('memory.title')} titleAs="h2" density="compact" meta={t('memory.hint')}>
      {listener.slots.length === 0 ? (
        // Until the host has sent the list (it reads the radio first), say nothing rather than "none".
        listener.slotsKnown && <p className={S.empty}>{t('memory.empty')}</p>
      ) : (
        <ul className={S.list}>
          {listener.slots.map(slot => {
            const frequency = frequencyLabel(slot.frequency, slot.mode);
            const values = { slot: slotLabel(slot.slotNumber), name: slot.name, frequency, mode: slot.mode, band: slot.band };
            return (
              <li key={slot.slotNumber}>
                <button
                  type="button"
                  className={S.row}
                  onClick={() => session?.recall(slot)}
                >
                  {/* Named by a read twin of every shown word: the shown spans
                      run together ("AM · SW01"), an aria-label left the band out
                      (label in name, SC 2.5.3). */}
                  <VisuallyHidden>{slot.name ? t('memory.tuneTo', values) : t('memory.tuneToUnnamed', values)}</VisuallyHidden>
                  <span className={S.number} aria-hidden="true">{slotLabel(slot.slotNumber)}</span>
                  <span className={S.text} aria-hidden="true">
                    <span className={S.name}>{slot.name || frequency}</span>
                    <span className={S.meta}>{[frequency, slot.mode, slot.band].join(' · ')}</span>
                  </span>
                  <Play className={S.icon} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <p className={S.refusal} role="status">{refusal?.group === 'memory' ? refusalText(t, refusal) : ''}</p>
    </Card>
  );
}
