'use client';

// App code (not a port). The transport bar's speed choice: a
// MenuButton "Speed 1×" over the speeds `capabilities.playback.speeds`
// offers for this file (0.5×, 1×, 2×, 4× filtered to rate × speed ≤
// 3.2 MS/s, so 1× is always there). While a capture records or a scan runs
// the speed holds still: every item stays focusable, aria-disabled with the
// reason on its own line (MenuButton's `disabledReason`), and the current
// one says so in its description.

import { Gauge } from 'lucide-react';
import { useTranslations } from 'next-intl';
import MenuButton from '@/ui/MenuButton/MenuButton';
import { useSdrFormat } from '../useSdrFormat';

/** "0,5×" / "2×" in the page's decimal. */
export function speedText(fmt, speed) {
  return `${fmt.number(speed, 0, 2)}×`;
}

const REASONS = { recording: 'reason.speedRecording', scanning: 'reason.speedScanning' };

export default function SpeedMenu({ state, onSpeed, className }) {
  const t = useTranslations('SdrPlayback');
  const fmt = useSdrFormat();
  const reason = state.speedReason ? t(REASONS[state.speedReason] ?? 'reason.speedRecording') : undefined;
  const items = state.speeds.map(speed => ({
    id: `x${String(speed).replace('.', '_')}`,
    label: speedText(fmt, speed),
    description: speed === state.speed ? t('speed.current') : undefined,
    disabledReason: reason,
    onSelect: () => onSpeed(speed),
  }));
  return (
    <MenuButton
      label={t('speed.label', { speed: speedText(fmt, state.speed) })}
      icon={Gauge}
      variant="ghost"
      align="end"
      items={items}
      className={className}
      rootProps={{ 'data-sdr-playback-speed': '' }}
    />
  );
}
