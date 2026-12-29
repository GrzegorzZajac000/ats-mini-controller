'use client';

// App code (not a port). The file session's transport bar:
// ONE element in SdrCenterColumn,
// between the VFO bar and the spectrum, at every presentation ("one
// element per surface": SdrCenterColumn keeps its slot in the tree, so a
// rotation never remounts it). It renders only while a file plays
// (usePlayback() is null otherwise).
//
//   Play/Pause   one button; its name swaps on the press (a change the user
//                caused, not a tick), focus stays on it
//   Position     the Slider primitive in whole seconds: ←/→ ↑/↓ 1 s,
//                PageUp/PageDown 10 s, Home/End; −/+ buttons 1 s (2.5.7);
//                a drag seeks once, on release. Its aria-valuetext ("1:23
//                of 10:05") follows a key, a seek and a pause, and HOLDS
//                while the slider has keyboard focus during playback (no
//                ticking name, 4.1.3); the value holds with it, since a
//                moving aria-valuenow is announced too. The visible clock
//                is aria-hidden; the bar's description says "Length 10:05".
//   Loop         aria-pressed
//   Speed        SpeedMenu; away from 1× the note "Audio plays at 1× only."
//
// A capture holds seek (the slider is aria-disabled with its reason shown)
// and speed (the items carry the reason); a scan holds speed. A press that
// gets through anyway is refused by the service and toasted once
// (playbackToast.js). Phones: two rows, the buttons and then the slider,
// 48 px targets (the primitives' coarse-pointer sizes).

import { Repeat } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useLayoutEffect, useRef } from 'react';
import IconButton from '@/ui/IconButton/IconButton';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import cx from '@/ui/cx';
import PlayPauseButton, { usePlaybackActions } from './PlayPauseButton';
import SpeedMenu from './SpeedMenu';
import PlaybackPosition from './PlaybackPosition';
import { clockText, usePlayback } from './usePlayback';
import S from './PlaybackBar.module.scss';

// Where focus goes when the bar goes away under it (the file lost, closed,
// a family switch): the lost banner's "Open another file", the frequency
// field, the connect card's first control, the page's main region. Never
// <body> (2.4.3).
const RESCUE = ['[data-sdr-reconnect]', '[data-sdr-freq]', '[data-testid="sdr-connect"] button', '#main-content'];

function rescueFocus() {
  const nowhere = () => !document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected;
  let frames = 0;
  const step = () => {
    if (!nowhere()) return;
    for (const selector of RESCUE) {
      const target = document.querySelector(selector);
      if (target instanceof HTMLElement && !target.closest('[inert], [hidden]')) {
        if (selector === '#main-content' && !target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
        target.focus();
        if (!nowhere()) return;
      }
    }
    // The banner or the card mounts a few commits later.
    if (++frames < 10) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** The bar itself, for a playing file's structural state. */
function Bar({ state }) {
  const t = useTranslations('SdrPlayback');
  const run = usePlaybackActions();
  const lengthId = useId();
  const ref = useRef(null);
  // The layout clean-up runs before React takes the bar out: focus inside
  // it then is focus the removal would drop.
  useLayoutEffect(() => {
    const bar = ref.current;
    return () => {
      if (bar?.contains(document.activeElement)) rescueFocus();
    };
  }, []);
  const offSpeed = state.speed !== 1;
  return (
    <section
      ref={ref}
      aria-label={t('label')}
      aria-describedby={lengthId}
      className={S.bar}
      data-testid="sdr-playback-bar"
    >
      <VisuallyHidden id={lengthId}>{t('length', { time: clockText(state.durationSec) })}</VisuallyHidden>
      <div className={S.buttons}>
        <PlayPauseButton state={state} />
        <IconButton
          icon={Repeat}
          label={t('loop')}
          pressed={state.loop}
          data-sdr-playback-loop=""
          onClick={() => run('loop', service => service.setPlaybackLoop(!state.loop))}
        />
        <SpeedMenu
          state={state}
          className={S.speed}
          onSpeed={speed => run('speed', service => service.setPlaybackSpeed(speed))}
        />
        {offSpeed && <span className={S.note} data-sdr-playback-note="">{t('speed.audioNote')}</span>}
      </div>
      <PlaybackPosition state={state} run={run} />
    </section>
  );
}

export default function PlaybackBar({ className }) {
  const state = usePlayback();
  if (!state) return null;
  return <div className={cx(S.frame, className)}><Bar state={state} /></div>;
}
