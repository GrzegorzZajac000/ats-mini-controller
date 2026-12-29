'use client';

import { memo } from 'react';
import { useTranslations } from 'next-intl';
import { SDR_STATUS } from '@/sdr/status';
import { dbfsToMeterFill, dbfsToS } from '@/sdr/tuning';
import { useSdr, useSdrLevels } from '../SdrProvider/SdrProvider';
import { useSdrFormat } from '../useSdrFormat';
import S from './SignalMeter.module.scss';

// The engraved scale (S1..S9, +20/+40/+60), positioned by dBFS over the
// S0..S9+60 span (−127..−13 dBFS).
const TICKS = [
  { label: '1', dbfs: -121 },
  { label: '3', dbfs: -109 },
  { label: '5', dbfs: -97 },
  { label: '7', dbfs: -85 },
  { label: '9', dbfs: -73 },
  { label: '+20', dbfs: -53 },
  { label: '+40', dbfs: -33 },
  { label: '+60', dbfs: -13 },
];

// The word's message key per state (SdrTune).
const WORD_KEYS = {
  holding: 'squelch.scanHold',
  scanning: 'vfo.scanning',
  noStream: 'squelch.noStream',
  outside: 'squelch.outside',
  off: 'squelch.off',
  open: 'sql.open',
  closed: 'sql.closed',
};

/**
 * What the meter says in a word (open or closed in words, beside the
 * colour). While the scanner has this VFO it decides what is heard: holding
 * on a hit, or scanning (its sweep, or a hopping sweep froze this VFO's
 * entry, the design); a pause gives the VFO back its own squelch.
 * Outside the capture the channel is not demodulated and its gate holds
 * whatever it last was: say that, not "Closed".
 */
export function squelchWord({ streaming, scanState, level, enabled }) {
  const sweeping = level?.sweeping === true;
  if (scanState === 'holding') return 'holding';
  if (scanState === 'sweeping' || sweeping) return 'scanning';
  if (!streaming) return 'noStream';
  if (level?.outside === true) return 'outside';
  if (!enabled) return 'off';
  // No entry yet (the first tick has not come): nothing has opened it.
  return level?.open === true ? 'open' : 'closed';
}

/**
 * The word, memoised on it: the meter re-renders at 10 Hz, the word only on
 * a transition (open → closed, a scan's hold). Plain text, not a live
 * region: a gate that flaps would talk over everything (the tab's name and
 * the field carry the state for assistive tech on demand). Accent while
 * open or holding (the colour is the second cue, the word the first).
 */
const MeterWord = memo(function MeterWord({ word }) {
  const t = useTranslations('SdrTune');
  return (
    <Slot reserve={Object.values(WORD_KEYS).map(key => t(key))} className={S.wordSlot}>
      <span
        className={word === 'open' || word === 'holding' ? `${S.word} ${S.wordOpen}` : S.word}
        data-sdr-badge=""
        data-sdr-squelch-word={word}
      >
        {t(WORD_KEYS[word])}
      </span>
    </Slot>
  );
});

/**
 * A slot as wide as the widest of `reserve`: the texts sit in the same grid
 * cell as empty spans drawing them through generated content, hidden (not
 * in the text, not read). The S units, the word and the reading each keep
 * their room, so neither a 10 Hz tick ("S3" → "S9+20") nor a state word
 * moves the others or wraps the row: the row wraps only where the meter is
 * narrow for the locale's words, the same at every tick.
 */
function Slot({ reserve, className, children }) {
  return (
    <span className={className ? `${S.slot} ${className}` : S.slot}>
      {reserve.map(text => (
        <span key={text} className={S.reserve} data-w={text} data-sdr-meter-reserve="" aria-hidden="true" />
      ))}
      {children}
    </span>
  );
}

/**
 * The VFO bar's S-meter: S units, the squelch in
 * a word, dBFS + SNR, the bar with the squelch threshold marker and the
 * noise-floor tick, and the scale. Meter-rate data (10 Hz) via the
 * fast context — the tune card itself never re-renders for a meter tick.
 * The role="meter" element holds the bar only: a meter's content is
 * presentational, and the word must be read as text.
 */
export default function SignalMeter({ vfoId, scanState = null, layout = 'split' }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrTune');
  const { levels } = useSdrLevels();
  const { status, vfos } = useSdr();
  const level = levels[vfoId];
  const { dbfs = -120, floor = -100, outside = false } = level ?? {};
  const snr = Math.max(0, Math.round(dbfs - floor));
  const streaming = status === SDR_STATUS.RUNNING;
  const vfo = vfos.find(v => v.id === vfoId);
  const enabled = vfo?.squelchEnabled === true;
  const word = squelchWord({ streaming, scanState, level, enabled });
  const live = streaming && !outside && level?.sweeping !== true;
  // The threshold the gate compares against: the level in dBFS, or the
  // channel's floor plus the SNR margin (it moves with the floor).
  const thresholdDbfs = !enabled || !vfo
    ? null
    : vfo.squelchOpenOn === 'snr'
      ? (live && Number.isFinite(floor) ? floor + (vfo.squelchSnrDb ?? 0) : null)
      : vfo.squelchDbfs;
  const at = dbfs => `${dbfsToMeterFill(dbfs) * 100}%`;

  return (
    <div className={layout === 'card' ? `${S.meter} ${S.card}` : S.meter}>
      <div className={S.values}>
        <Slot reserve={['S9+60']} className={S.sUnits}>
          <span aria-hidden="true">{streaming ? dbfsToS(dbfs) : '—'}</span>
        </Slot>
        <MeterWord word={word} />
        {/* Short ("−53 · SNR 31"): the whole reading with its units is the
            meter's valuetext. Never cut: where the meter is too narrow for
            the three slots, the reading takes a line of its own. */}
        <Slot reserve={[t('signal.short', { db: '−120', snr: 99 })]} className={S.reading}>
          <span aria-hidden="true" data-sdr-meter-reading="">
            {streaming ? t('signal.short', { db: fmt.signed(Math.round(dbfs), 0), snr }) : '—'}
          </span>
        </Slot>
      </div>
      <div
        role="meter"
        aria-label={t('signal.label')}
        aria-valuemin={-127}
        aria-valuemax={-13}
        aria-valuenow={Math.round(dbfs)}
        aria-valuetext={!streaming
          ? t('signal.noStream')
          : outside ? t('signal.outside') : t('signal.valuetext', { s: dbfsToS(dbfs), db: Math.round(dbfs), snr })}
        className={S.gauge}
      >
        <div className={S.track} aria-hidden="true">
          <div className={S.bar}>
            <span className={S.level} style={{ width: `${streaming ? dbfsToMeterFill(dbfs) * 100 : 0}%` }} />
          </div>
          {live && Number.isFinite(floor) && (
            <span className={S.noise} style={{ left: at(floor) }} data-sdr-noise-mark="" />
          )}
          {thresholdDbfs !== null && (
            <span className={S.threshold} style={{ left: at(thresholdDbfs) }} data-sdr-sql-mark="" />
          )}
        </div>
        <div className={S.scale} aria-hidden="true">
          {TICKS.map(tick => {
            // Each label moves left by its own share of its width: centred on
            // its mark in the middle, flush with the box at either end, so
            // "+60" (at 100 %) stays inside the meter (centring it put
            // half of it, 11 px, past the box).
            const pct = dbfsToMeterFill(tick.dbfs) * 100;
            return (
              <span key={tick.label} className={S.tick} style={{ left: `${pct}%`, transform: `translateX(-${pct}%)` }}>
                {tick.label}
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}
