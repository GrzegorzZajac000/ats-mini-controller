'use client';

// App code (not a port). The dock's transport: while a file plays,
// ONE Play/Pause in the panel and the phone sheet (the body both share),
// next to the file's name; none on the rail or the mini bar, and no
// transport keys on a content page (the keys live on the receiver page,
// 2.1.4). The structural state only (usePlayback): nothing here ticks.
import { useSdrCapabilities } from '../useSdrCapabilities';
import PlayPauseButton from '../SdrPlayback/PlayPauseButton';
import { usePlayback } from '../SdrPlayback/usePlayback';
import S from './SdrDock.module.scss';

export default function DockPlayback() {
  const state = usePlayback();
  const caps = useSdrCapabilities();
  if (!state) return null;
  return (
    <div className={S.playback} data-sdr-dock-playback="">
      <PlayPauseButton state={state} />
      <span className={S.playbackName} title={caps.label ?? undefined}>{caps.label}</span>
    </div>
  );
}
