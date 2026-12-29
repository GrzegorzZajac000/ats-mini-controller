'use client';

// App code (not a port).
import { PanelLeftOpen, Radio, TriangleAlert, Unplug, Volume2, VolumeX } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { VFO_MODE_LABELS } from '@/sdr/tuning';
import Badge from '@/ui/Badge/Badge';
import IconButton from '@/ui/IconButton/IconButton';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import cx from '@/ui/cx';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useSdrFormat } from '../useSdrFormat';
import { toggleMasterMute } from '../masterVolumeMemory';
import { useRecordingNow } from './dockState';
import { useDockOverload } from './DockOverload';
import { useSdrCapabilities } from '../useSdrCapabilities';
import S from './SdrDock.module.scss';

/**
 * The 56 px rail (the ATS dock's Rail is its twin): the toggle that
 * opens the panel, a rule, the active VFO's frequency in short MHz with its
 * mode, the master mute, a REC dot while a capture runs, the link to the
 * receiver page. The frequency group's name says it all in words (VFO,
 * MHz, mode, "recording", or "Disconnected"); the visible pieces are hidden
 * from assistive tech so nothing is read twice. Reads only session state
 * (useSdr: a tune, a mode, the volume), whether a capture runs and the
 * overload verdict (a warning mark, and ", input overloaded" in the name);
 * nothing that ticks.
 */
export default function DockRail({ host, toggleRef, panelId, expanded, lost, onToggle }) {
  const t = useTranslations('SdrDock');
  const fmt = useSdrFormat();
  const { activeVfo, settings, service } = useSdr();
  const recording = useRecordingNow();
  const Link = host.Link;
  const freq = fmt.freqMhz(activeVfo.freqHz, 3);
  const mode = VFO_MODE_LABELS[activeVfo.mode] ?? activeVfo.mode;
  const overloaded = useDockOverload(!lost);
  const file = useSdrCapabilities().transport === 'file';
  const now = lost
    ? t(file ? 'rail.lostFile' : 'rail.lost', { id: activeVfo.id, freq, mode })
    : t(recording ? 'rail.nowRecording' : 'rail.now', { id: activeVfo.id, freq, mode });
  const name = overloaded ? `${now}, ${t('overload.state')}` : now;
  const muted = settings.volume === 0;
  return (
    <div className={S.rail} data-testid="sdr-dock-rail">
      <IconButton
        ref={toggleRef}
        icon={PanelLeftOpen}
        label={t('toggle')}
        title={t('show')}
        aria-expanded={expanded}
        aria-controls={panelId}
        className={S.railToggle}
        data-sdr-dock-rail-toggle=""
        onClick={onToggle}
      />
      <span className={S.railRule} aria-hidden="true" />
      <p className={cx(S.railNow, lost && S.railLost)}>
        <VisuallyHidden>{name}</VisuallyHidden>
        <span className={cx(S.dot, lost && S.dotLost)} aria-hidden="true" />
        <span className={S.railFreq} aria-hidden="true">{freq}</span>
        <span className={S.railUnit} aria-hidden="true">MHz</span>
        <Badge tone={lost ? 'neutral' : 'accent'} className={S.railMode} aria-hidden="true">{mode}</Badge>
        {recording && !lost && <span className={S.railRec} aria-hidden="true" data-sdr-dock-rec="">REC</span>}
        {overloaded && <TriangleAlert className={S.overloadMark} aria-hidden="true" data-sdr-dock-overload-mark="" />}
      </p>
      {lost ? (
        <Unplug className={S.railLostIcon} aria-hidden="true" />
      ) : (
        <IconButton
          icon={muted ? VolumeX : Volume2}
          label={t('mute')}
          pressed={muted}
          className={S.railButton}
          onClick={() => toggleMasterMute(service, settings.volume)}
        />
      )}
      <Link href="/" className={S.railLink} aria-label={t('openReceiver')} title={t('openReceiver')}>
        <Radio className={S.railLinkIcon} aria-hidden="true" />
      </Link>
    </div>
  );
}
