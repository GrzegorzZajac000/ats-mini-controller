'use client';

import { useEffect, useRef, useState } from 'react';
import cx from '@/ui/cx';
import S from './Cockpit.module.scss';

// One encoder step per this many degrees; a hard cap per pointer event so a
// wild spin cannot queue dozens of writes that keep tuning after the finger
// stopped (CommandQueue spaces them 50 ms apart). Same values as the current
// UI's VirtualKnob.
const DETENT_DEG = 18;
const MAX_STEPS_PER_EVENT = 6;
const TICKS = 24;
export const KEY_STEPS = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 5, PageDown: -5 };

/**
 * The cockpit's tuning knob. Dragging around the
 * centre sends the same left/right commands as the radio's encoder, one per
 * detent. As a slider it reads the frequency (aria-valuetext) within the
 * band's range; arrows are one step, Page Up / Page Down five. The keys are
 * handled here and stopped, so the page's radio shortcuts (arrows = tune and
 * volume) never also act on them. `turnRef` receives `turn(steps)`, so keys
 * handled elsewhere turn the dial as well. `size="small"`: the step knob under the
 * main one, same behaviour.
 */
export default function TuningKnob({ ref, turnRef, label, valueText, valueKHz, minKHz, maxKHz, disabled, onSteps, size, className }) {
  const knobRef = useRef(null);
  // The owner's ref (initial focus) and this one (pointer geometry), both.
  const setRef = node => {
    knobRef.current = node;
    if (typeof ref === 'function') ref(node);
    else if (ref) ref.current = node;
  };
  const dragRef = useRef(null);
  const [rotation, setRotation] = useState(0);

  const emit = steps => {
    if (!steps) return;
    const count = Math.min(Math.abs(steps), MAX_STEPS_PER_EVENT);
    onSteps(Math.sign(steps) * count);
  };

  const angleOf = event => {
    const rect = knobRef.current.getBoundingClientRect();
    return (Math.atan2(event.clientY - (rect.top + rect.height / 2), event.clientX - (rect.left + rect.width / 2)) * 180) / Math.PI;
  };

  const onPointerDown = event => {
    if (disabled || dragRef.current) return;
    if (event.button != null && event.button !== 0) return;
    knobRef.current.setPointerCapture?.(event.pointerId);
    dragRef.current = { pointerId: event.pointerId, lastAngle: angleOf(event), acc: 0 };
    event.preventDefault();
  };

  const onPointerMove = event => {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const angle = angleOf(event);
    // Shortest signed delta, immune to the ±180° wrap.
    const delta = ((angle - drag.lastAngle + 540) % 360) - 180;
    drag.lastAngle = angle;
    drag.acc += delta;
    setRotation(r => r + delta);
    const steps = Math.trunc(drag.acc / DETENT_DEG);
    if (steps !== 0) {
      drag.acc -= steps * DETENT_DEG;
      emit(steps);
    }
  };

  const endDrag = event => {
    if (dragRef.current && event.pointerId === dragRef.current.pointerId) dragRef.current = null;
  };

  // One keyed turn: the dial moves a detent per step and the steps go out.
  const turn = steps => {
    if (disabled) return;
    setRotation(r => r + steps * DETENT_DEG);
    emit(steps);
  };
  // The owner's keys from elsewhere in the cockpit turn this knob too.
  useEffect(() => {
    if (!turnRef) return undefined;
    turnRef.current = turn;
    return () => {
      turnRef.current = null;
    };
  });

  const onKeyDown = event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const steps = KEY_STEPS[event.key];
    if (!steps) return;
    event.preventDefault();
    event.stopPropagation();
    turn(steps);
  };

  const hasValue = Number.isFinite(valueKHz);
  return (
    <div
      ref={setRef}
      className={cx(S.knob, size === 'small' && S.knobSmall, disabled && S.knobDisabled, className)}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuetext={valueText}
      aria-valuenow={hasValue ? valueKHz : 0}
      aria-valuemin={hasValue ? minKHz : 0}
      aria-valuemax={hasValue ? maxKHz : 0}
      aria-disabled={disabled || undefined}
      aria-orientation="horizontal"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
    >
      <span className={S.ring} aria-hidden="true">
        {Array.from({ length: TICKS }, (_, i) => (
          <span key={i} className={cx(S.tick, i % 6 === 0 && S.tickMajor)} style={{ transform: `rotate(${(360 / TICKS) * i}deg)` }} />
        ))}
      </span>
      <span className={S.dial} style={{ transform: `rotate(${rotation}deg)` }} aria-hidden="true">
        <span className={S.marker} />
      </span>
      <span className={S.cap} aria-hidden="true" />
    </div>
  );
}
