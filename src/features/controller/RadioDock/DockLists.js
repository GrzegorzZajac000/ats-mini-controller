'use client';

import { ArrowRight, Play } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { BAND_ORDER } from '@/const/bands';
import { slotTitle } from '@/functions/eibiSlotName';
import isOnAirNow from '@/functions/isOnAirNow';
import { Link } from '@/i18n/navigation';
import Badge from '@/ui/Badge/Badge';
import Disclosure from '@/ui/Disclosure/Disclosure';
import IconButton from '@/ui/IconButton/IconButton';
import { frequencyText } from '../format';
import MemorySlotRow from '../MemorySlotRow/MemorySlotRow';
import S from './RadioDock.module.scss';

// How many rows each list shows before "All … in the controller".
const MEMORY_ROWS = 5;
const ON_AIR_ROWS = 6;

const filled = slot => slot && slot.band && slot.mode && slot.frequency > 0;

function MoreLink({ href, children }) {
  return (
    <Link href={href} className={S.moreLink}>
      {children}
      <ArrowRight className={S.moreIcon} aria-hidden="true" />
    </Link>
  );
}

/**
 * The first memory slots: a disclosure,
 * open by default, whose rows tune; editing, upload and the rest of the
 * list are on the controller page.
 */
export function DockMemory({ memory, eibiIndex, minute, canTune, onPlaySlot }) {
  const t = useTranslations('RadioDock');
  const slots = useMemo(
    () => memory.memorySlots.filter(filled).sort((a, b) => a.slotNumber - b.slotNumber),
    [memory.memorySlots],
  );
  if (slots.length === 0) return null;
  return (
    <Disclosure
      label={<>{t('memory')} <Badge className={S.count}>{slots.length}</Badge></>}
      headingLevel={3}
      defaultOpen
      className={S.list}
      panelClassName={S.listPanel}
    >
      <ul className={S.rows} aria-label={t('memory')} data-track-area="dock">
        {slots.slice(0, MEMORY_ROWS).map(slot => {
          const { name, fromEibi } = slotTitle(eibiIndex, slot, minute * 60000);
          return (
            <MemorySlotRow
              key={slot.slotNumber}
              number={slot.slotNumber}
              slot={slot}
              name={name}
              nameFromEibi={fromEibi}
              canTune={canTune}
              onTune={() => onPlaySlot(slot)}
            />
          );
        })}
      </ul>
      <MoreLink href={{ pathname: '/', hash: 'memory' }}>{t('allSlots', { count: slots.length })}</MoreLink>
    </Disclosure>
  );
}

/**
 * What the EiBi schedule has on the air now in the radio's band, by
 * frequency (collapsed by default). Only from the copy
 * already on this device (useEibiPeek).
 */
export function DockOnAir({ stations, bandName, minute, canTune, onTune }) {
  const t = useTranslations('RadioDock');
  const band = BAND_ORDER.find(b => b.name === bandName);
  const onAir = useMemo(() => {
    if (!band || band.name === 'VHF' || !stations.length) return [];
    const now = new Date(minute * 60000);
    const minuteOfDay = now.getUTCHours() * 60 + now.getUTCMinutes();
    const weekday = now.getUTCDay() || 7;
    const seen = new Set();
    return stations
      .filter(rec => rec.station && rec.freqHz >= band.minHz && rec.freqHz <= band.maxHz && isOnAirNow(rec, minuteOfDay, weekday))
      .sort((a, b) => a.freqKHz - b.freqKHz)
      .filter(rec => {
        const key = `${rec.freqKHz}|${rec.station}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }, [band, stations, minute]);

  if (!band || band.name === 'VHF') return null;
  const empty = stations.length === 0 ? t('onAirNoSchedule') : onAir.length === 0 ? t('onAirNone') : null;

  return (
    <Disclosure
      label={<>{t('onAir')} <Badge className={S.count}>EiBi</Badge></>}
      headingLevel={3}
      className={S.list}
      panelClassName={S.listPanel}
    >
      {empty ? <p className={S.notice}>{empty}</p> : (
        <ul className={S.rows} aria-label={t('onAirList', { band: band.name })} data-track-area="dock">
          {onAir.slice(0, ON_AIR_ROWS).map(rec => {
            const freq = frequencyText(rec.freqHz, 'AM');
            return (
              <li key={`${rec.freqKHz}|${rec.station}`} className={S.station} data-track="station-row">
                <span className={S.stationFreq}>{freq}</span>
                <span className={S.stationText}>
                  <span className={S.stationName}>{rec.station}</span>
                  {(rec.language || rec.target) && (
                    <span className={S.stationMeta}>{[rec.language, rec.target].filter(Boolean).join(' · ')}</span>
                  )}
                </span>
                <IconButton
                  icon={Play}
                  label={t('tuneStation', { station: rec.station, freq })}
                  disabled={!canTune}
                  onClick={() => onTune(rec)}
                />
              </li>
            );
          })}
        </ul>
      )}
      <MoreLink href={{ pathname: '/', hash: 'stations' }}>{t('allStations')}</MoreLink>
    </Disclosure>
  );
}
