'use client';

// App code (not a port). The transport bar's position: the
// Slider primitive in whole seconds and the visible clock. The bar's one
// reader of the 4 Hz clock (usePlaybackPosition: whole seconds, only while
// its surface is shown), so a tick renders this and nothing else; its own
// module so a render-count test can count it (sdrPlaybackRenders.test.js).

import { useTranslations } from 'next-intl';
import { memo, useEffect, useId, useRef, useState } from 'react';
import Slider from '@/ui/Slider/Slider';
import { clockText, usePlaybackPosition } from './usePlayback';
import S from './PlaybackBar.module.scss';

const PAGE_SEC = 10;

/**
 * The position slider and the clock: the bar's one reader of the 4 Hz
 * clock (usePlaybackPosition, whole seconds, only while its surface is
 * shown), so the clock renders this and nothing else.
 */
const PlaybackPosition = memo(function PlaybackPosition({ state, run }) {
  const t = useTranslations('SdrPlayback');
  const live = usePlaybackPosition();
  const reasonId = useId();
  const lengthSec = Math.max(1, Math.floor(state.durationSec ?? 0));
  const [focused, setFocused] = useState(false);
  // Focus that came with a press (a mouse or a finger on the thumb) does
  // not hold the value: the hold is for keyboard and screen reader users,
  // whose focused slider would otherwise announce every second.
  const [pointerFocused, setPointerFocused] = useState(false);
  // The value a keyboard-focused slider holds while the file plays, keyed
  // on the seek epoch: a seek (the user's key, a loop wrap) takes the new
  // position once, then holds it again.
  const [hold, setHold] = useState(null);
  const holding = focused && !pointerFocused && state.playing;
  if (holding && (hold === null || hold.epoch !== state.seekEpoch)) setHold({ value: live, epoch: state.seekEpoch });
  if (!holding && hold !== null) setHold(null);
  // A drag shows where it is and seeks once, on release.
  const [preview, setPreview] = useState(null);
  const drag = useRef({ active: false, value: null });

  const shown = preview ?? (holding && hold ? hold.value : live);
  const value = Math.min(lengthSec, Math.max(0, shown));

  const seek = sec => {
    const target = Math.min(lengthSec, Math.max(0, sec));
    if (holding) setHold({ value: target, epoch: state.seekEpoch });
    return run('seek', service => service.seekPlayback(target));
  };
  const seekRef = useRef(seek);
  useEffect(() => { seekRef.current = seek; });

  const startDrag = () => {
    setPointerFocused(true);
    drag.current = { active: true, value: null };
    const end = () => {
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      const { value: target } = drag.current;
      drag.current = { active: false, value: null };
      setPreview(null);
      if (target !== null) seekRef.current(target);
    };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  const onChange = (next, source) => {
    if (source === 'range' && drag.current.active) {
      drag.current.value = next;
      setPreview(next);
      return;
    }
    seek(next);
  };

  const onKeyDown = event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    let target = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') target = value + 1;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') target = value - 1;
    else if (event.key === 'PageUp') target = value + PAGE_SEC;
    else if (event.key === 'PageDown') target = value - PAGE_SEC;
    else if (event.key === 'Home') target = 0;
    else if (event.key === 'End') target = lengthSec;
    if (target === null) return;
    event.preventDefault();
    seek(target);
  };

  const unavailable = !state.canSeek;
  const reason = state.seekReason === 'recording' ? t('reason.seekRecording') : null;
  const valueText = t('valueOf', { at: clockText(value), length: clockText(state.durationSec) });
  return (
    <div className={S.position}>
      <Slider
        label={t('position')}
        labelHidden
        min={0}
        max={lengthSec}
        step={1}
        value={value}
        valueText={valueText}
        onChange={onChange}
        className={S.slider}
        buttonProps={unavailable ? { 'aria-disabled': 'true' } : undefined}
        rangeProps={{
          'data-sdr-playback-position': '',
          'aria-disabled': unavailable ? 'true' : undefined,
          'aria-describedby': reason ? reasonId : undefined,
          onKeyDown,
          onPointerDown: startDrag,
          onFocus: () => setFocused(true),
          onBlur: () => {
            setPointerFocused(false);
            setFocused(false);
          },
        }}
      />
      <span className={S.clock} aria-hidden="true" data-sdr-playback-clock="">
        {`${clockText(live)} / ${clockText(state.durationSec)}`}
      </span>
      {reason && <span id={reasonId} className={S.reason}>{reason}</span>}
    </div>
  );
});

export default PlaybackPosition;
