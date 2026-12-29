'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { parseFrequencyEntry } from '@/functions/sdrFormat';
import { createWheelAccumulator } from '@/sdr/spectrumGestures';
import { MIN_TUNE_HZ } from '@/sdr/tuning';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import cx from '@/ui/cx';
import { useSdrCapabilities } from '../useSdrCapabilities';
import { useSdrFormat } from '../useSdrFormat';
import { isFileCaps } from '../sdrFile';
import S from './FreqSpinbutton.module.scss';

/**
 * The VFO frequency control: grouped
 * digits, one tab stop. ←/→ (Home/End) move the active digit, ↑/↓ change
 * it, PageUp/PageDown tune by the step, the wheel turns the hovered digit
 * one step per notch, a vertical touch swipe on a digit changes it one step
 * per DIGIT_SWIPE_PX, a click (or a tap) nudges the top/bottom half ±1,
 * right-click keeps the digit and zeroes those below it. Typing a digit
 * starts type-ahead ("145.5M", "7074k", "1.09G", bare digits are MHz,
 * "162.4/12.5k" adds a bandwidth): Enter commits, Escape abandons; while it
 * is open the field keeps every other printable key, so no shortcut fires
 * mid-entry. Active-digit moves are announced ("5, 100 kHz digit"), and so
 * is the digit a wheel step or a swipe moved, a swipe once at its end
 * (4.1.3: one announcement per gesture, not per step); the value itself
 * rides aria-valuetext ("145.500 MHz, NFM").
 *
 * Always ten digits, MMMM.kkk.hhh (the 1 GHz place exists: the
 * stick tunes to 1766 MHz), so the field's width and every digit's place
 * never change (100 → 90 MHz reads 0100 → 0090; the old field dropped the
 * zeros and jumped 100 → 186 px under the pointer). Digits above the
 * value's highest one are `data-lead` (drawn fg-subtle, never announced
 * unless the active digit is moved there); the step's decade carries
 * `data-step` (an accent underline, apart from the active digit's box);
 * each digit's halves are drawn on hover, the ±1 a click there makes.
 * `describedBy`: the typed-entry tip's text (VfoBar's (i) next to "MHz").
 */

// Ten places, 1 Hz to 1 GHz (SdrTune.freq.places names each).
const DIGITS = 10;

// Inside the source's tuning range (up to capabilities.maxTuneHz). A
// step that would leave it does nothing: the service
// clamps, so a step down on a leading zero used to send the VFO to 0 Hz and
// restart the stream without a word.
const inRange = (hz, minHz, maxHz) => hz >= minHz && hz <= maxHz;

// A vertical touch swipe on a digit changes it one step per this many
// CSS px (up = +1), at most once per SWIPE_THROTTLE_MS like a spectrum drag;
// the finger's last step is applied when it lifts. Until it has moved
// SWIPE_SLOP_PX the gesture is a tap (the click halves stay the
// single-pointer alternative, 2.5.7); a finger that sets off mostly
// sideways is a horizontal pan (the digits allow pan-x) and tunes nothing.
export const DIGIT_SWIPE_PX = 24;
const SWIPE_THROTTLE_MS = 40;
const SWIPE_SLOP_PX = 10;

export default function FreqSpinbutton({ vfoId, freqHz, stepHz, mode, onTune, onCommit, describedBy }) {
  const fmt = useSdrFormat();
  const caps = useSdrCapabilities();
  const { maxTuneHz } = caps;
  // A recording holds one band: the field's range is the band
  // (its `ranges`), so a step out of it tunes nothing. A typed frequency
  // past it still goes to the service, whose refusal names the band.
  const band = isFileCaps(caps) && caps.ranges.length > 0 ? caps.ranges : null;
  const minHz = band ? band[0].fromHz : MIN_TUNE_HZ;
  const maxHz = band ? band[band.length - 1].toHz : maxTuneHz;
  const t = useTranslations('SdrTune');
  const places = t.raw('freq.places');
  const digits = String(Math.max(0, Math.round(freqHz))).padStart(DIGITS, '0').slice(-DIGITS);
  // The value's highest digit: every place above it is a leading zero.
  const highest = Math.max(0, String(Math.max(0, Math.round(freqHz))).length - 1);
  // Default active digit: the step's decade (a 12.5 kHz step → 10 kHz).
  const stepPlace = Math.min(DIGITS - 1, Math.max(0, Math.floor(Math.log10(Math.max(1, stepHz)))));
  const [active, setActive] = useState(stepPlace);
  const [announcement, setAnnouncement] = useState('');
  const [typing, setTyping] = useState(null);
  const rootRef = useRef(null);
  // The frequency the VFO really has: a failed commit re-announces it.
  const freqRef = useRef(freqHz);
  useEffect(() => { freqRef.current = freqHz; }, [freqHz]);
  // A second identical refusal must still be read out: alternate an invisible
  // character so the live region's text changes (aria-live ignores same text).
  const refusals = useRef(0);
  // "145.500 MHz, NFM" (+ ", bandwidth 12.5 kHz" after a typed width).
  const valueText = (hz, bandwidthHz) => (bandwidthHz
    ? t('freq.valuetextBw', { freq: fmt.freqMhz(hz), mode, bw: fmt.compactHz(bandwidthHz) })
    : t('freq.valuetext', { freq: fmt.freqMhz(hz), mode }));

  const placeName = useCallback(
    index => places[places.length - 1 - index] ?? places[places.length - 1],
    [places],
  );
  // "5, 100 kHz digit": the digit at `index` of `hz`.
  const digitText = useCallback((hz, index) => {
    const chars = String(Math.max(0, Math.round(hz))).padStart(DIGITS, '0');
    return t('freq.digit', { digit: chars[chars.length - 1 - index] ?? '0', place: placeName(index) });
  }, [placeName, t]);
  const announce = useCallback(index => setAnnouncement(digitText(freqHz, index)), [digitText, freqHz]);
  // The digit a step moved, said from the frequency it was tuned to (the
  // prop catches up a render later). The same text twice in a row (ten
  // steps on one digit carry round to its old value) alternates an
  // invisible character, or the live region would stay silent.
  const announceMoved = useCallback((hz, index) => {
    const text = digitText(hz, index);
    setAnnouncement(prev => (prev === text ? `${text}\u200b` : text));
  }, [digitText]);

  // Every step (the halves, the arrows, the page keys, the wheel) goes
  // through here: a target outside the tuning range tunes nothing and says
  // the digit unchanged. Returns whether it tuned.
  const stepTo = useCallback((target, index) => {
    if (!inRange(target, minHz, maxHz)) {
      announceMoved(freqHz, index);
      return false;
    }
    onTune(target);
    return true;
  }, [announceMoved, freqHz, minHz, maxHz, onTune]);

  // One accumulator for the field's wheel (the spectrum's notch
  // counting: a Mac notch is ~4 px with wheelDeltaY 120, a trackpad moves a
  // digit per 100 px, not per event). It starts over when the wheel moves
  // to another digit, so half a notch left on one never finishes on the next.
  // With Shift the accumulator takes the burst's main axis, so Shift + a
  // sideways wheel still steps; without it only the vertical axis counts.
  const wheelRef = useRef(null);
  if (wheelRef.current === null) wheelRef.current = { acc: createWheelAccumulator(), index: null };

  // The wheel needs a non-passive listener (React's onWheel cannot
  // preventDefault): tune the hovered digit instead of scrolling the page.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const onWheel = event => {
      const digit = event.target?.closest?.('[data-digit]');
      if (!digit) return;
      event.preventDefault();
      const index = Number(digit.dataset.digit);
      const wheel = wheelRef.current;
      if (wheel.index !== index) {
        wheel.acc.reset();
        wheel.index = index;
      }
      setActive(index);
      const steps = wheel.acc.push(event);
      if (steps === 0) return;
      const target = freqHz + steps * 10 ** index;
      if (stepTo(target, index)) announceMoved(target, index);
    };
    root.addEventListener('wheel', onWheel, { passive: false });
    return () => root.removeEventListener('wheel', onWheel);
  }, [announceMoved, freqHz, stepTo]);

  // The digit swipe, touch pointers only: a mouse or a pen drag on
  // the digits does what it did before (nothing; a click nudges). Steps
  // count from the frequency the finger found, so a step the throttle or a
  // late render held back is never lost or doubled.
  const swipeRef = useRef(null);
  // A swipe's finger may still make the browser send a click: that click
  // must not nudge the digit as well.
  const swallowClickRef = useRef(false);
  // The pointer that last pressed the field: a long press makes a touch
  // browser send contextmenu, which must not zero the digits (below).
  const pointerTypeRef = useRef(null);
  // The held step's timer calls the newest onTune (VfoBar passes a new
  // arrow on every render).
  const onTuneRef = useRef(onTune);
  useEffect(() => { onTuneRef.current = onTune; }, [onTune]);
  // The swipe's count stops at the last step inside the tuning range: a
  // finger that keeps going past it tunes nothing more.
  const clampSteps = swipe => {
    const place = 10 ** swipe.index;
    const most = Math.floor((maxHz - swipe.startHz) / place);
    const least = -Math.floor((swipe.startHz - minHz) / place);
    swipe.steps = Math.min(most, Math.max(least, swipe.steps));
  };
  const applySwipe = swipe => {
    clearTimeout(swipe.timer);
    swipe.timer = null;
    clampSteps(swipe);
    swipe.lastAt = performance.now();
    if (swipe.steps === swipe.applied) return;
    swipe.applied = swipe.steps;
    onTuneRef.current(swipe.startHz + swipe.steps * 10 ** swipe.index);
  };
  // A field that unmounts under a finger leaves no held step behind.
  useEffect(() => () => clearTimeout(swipeRef.current?.timer), []);
  // A lift applies the step still held; a cancel (the browser took the
  // touch: a second finger, a sideways pan) keeps the steps already applied
  // and drops the held one. Either way the digit is announced once, if
  // the swipe moved it.
  const endSwipe = event => {
    const swipe = swipeRef.current;
    if (!swipe || event.pointerId !== swipe.pointerId) return;
    swipeRef.current = null;
    clearTimeout(swipe.timer);
    swipe.timer = null;
    if (event.type === 'pointerup' && swipe.axis === 'y' && swipe.steps !== swipe.applied) applySwipe(swipe);
    if (swipe.axis !== null) swallowClickRef.current = true;
    if (swipe.applied !== 0) announceMoved(swipe.startHz + swipe.applied * 10 ** swipe.index, swipe.index);
  };
  const onPointerDown = event => {
    swallowClickRef.current = false;
    pointerTypeRef.current = event.pointerType;
    if (event.pointerType !== 'touch' || !event.isPrimary) return;
    const digit = event.target?.closest?.('[data-digit]');
    if (!digit) return;
    // The root keeps the finger even if the digit's span is replaced
    // (a carry adds a digit and regroups them).
    rootRef.current?.setPointerCapture?.(event.pointerId);
    swipeRef.current = {
      pointerId: event.pointerId,
      index: Number(digit.dataset.digit),
      startX: event.clientX,
      startY: event.clientY,
      startHz: freqHz,
      axis: null,
      steps: 0,
      applied: 0,
      lastAt: -Infinity,
      timer: null,
    };
  };
  const onPointerMove = event => {
    const swipe = swipeRef.current;
    if (!swipe || event.pointerId !== swipe.pointerId) return;
    const dx = event.clientX - swipe.startX;
    const dy = swipe.startY - event.clientY; // up is positive
    if (swipe.axis === null) {
      if (Math.hypot(dx, dy) < SWIPE_SLOP_PX) return;
      swipe.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (swipe.axis === 'y') setActive(swipe.index);
    }
    if (swipe.axis !== 'y') return;
    swipe.steps = Math.trunc(dy / DIGIT_SWIPE_PX);
    clampSteps(swipe);
    if (swipe.steps === swipe.applied) return;
    const wait = SWIPE_THROTTLE_MS - (performance.now() - swipe.lastAt);
    if (wait <= 0) {
      applySwipe(swipe);
      return;
    }
    // Held by the throttle: it lands when the 40 ms are up, so a flick
    // that stops does not leave the VFO a step behind until the finger
    // lifts. A later move only updates swipe.steps; the timer applies
    // whatever the count is then.
    if (swipe.timer === null) {
      swipe.timer = setTimeout(() => {
        swipe.timer = null;
        if (swipeRef.current === swipe && swipe.steps !== swipe.applied) applySwipe(swipe);
      }, wait);
    }
  };

  const moveActive = index => {
    const clamped = Math.min(DIGITS - 1, Math.max(0, index));
    setActive(clamped);
    announce(clamped);
  };

  const onKeyDown = event => {
    if (typing !== null) {
      if (event.key === 'Escape') {
        event.preventDefault();
        setTyping(null);
        setAnnouncement(valueText(freqHz));
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        const entry = parseFrequencyEntry(typing, band ? {} : { maxHz: maxTuneHz });
        if (entry === null) {
          // Keep the buffer and the old frequency; the hint is polite (3.3.1).
          refusals.current += 1;
          setAnnouncement(t('freq.invalid') + (refusals.current % 2 ? '' : '\u200b'));
        } else {
          setTyping(null);
          // onCommit resolves false when the tune was refused or failed: say
          // what the VFO really has, never the frequency that was not tuned.
          Promise.resolve(onCommit ? onCommit(entry) : onTune(entry.freqHz)).then(
            ok => setAnnouncement(ok === false ? valueText(freqRef.current) : valueText(entry.freqHz, entry.bandwidthHz)),
            () => setAnnouncement(valueText(freqRef.current)),
          );
        }
        return;
      }
      if (event.key === 'Backspace') {
        event.preventDefault();
        const next = typing.slice(0, -1);
        setTyping(next === '' ? null : next);
        setAnnouncement(next === '' ? valueText(freqHz) : next);
        return;
      }
      if (/^[0-9.,kKmMgG/]$/.test(event.key)) {
        event.preventDefault();
        if (typing.length < 16) {
          setTyping(typing + event.key);
          setAnnouncement(typing + event.key);
        }
        return;
      }
      // Any other printable key (no modifier) is kept here, unused, with the
      // buffer intact: the workspace shortcuts skip a handled key, so an R,
      // a mode letter or Space typed by mistake mid-entry neither drops the
      // entry nor starts a capture, retunes the mode or mutes.
      if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        return;
      }
      // A digit-motion key abandons the buffer, then works as usual.
      setTyping(null);
    }
    if (/^[0-9]$/.test(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      setTyping(event.key);
      setAnnouncement(event.key);
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      moveActive(active + 1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      moveActive(active - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      moveActive(DIGITS - 1);
    } else if (event.key === 'End') {
      event.preventDefault();
      moveActive(0);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      stepTo(freqHz + 10 ** active, active);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      stepTo(freqHz - 10 ** active, active);
    } else if (event.key === 'PageUp') {
      event.preventDefault();
      stepTo(freqHz + stepHz, active);
    } else if (event.key === 'PageDown') {
      event.preventDefault();
      stepTo(freqHz - stepHz, active);
    }
  };

  // Flat digit list with place indices from the right (0 = 1 Hz), grouped
  // MMMM.kkk.hhh: the MHz group, the kHz group, the Hz group (drawn muted).
  const flat = digits.split('').map((char, leftIndex) => ({
    char,
    index: DIGITS - 1 - leftIndex,
  }));
  const groups = [flat.slice(0, 4), flat.slice(4, 7), flat.slice(7)];

  const nudge = (index, delta) => {
    setActive(index);
    stepTo(freqHz + delta * 10 ** index, index);
  };

  return (
    <>
      <div
        ref={rootRef}
        role="spinbutton"
        tabIndex={0}
        data-sdr-freq=""
        aria-label={t('freq.label', { id: vfoId })}
        aria-valuemin={band ? minHz : 0}
        aria-valuemax={maxHz}
        aria-valuenow={Math.round(freqHz)}
        aria-valuetext={typing ?? valueText(freqHz)}
        aria-describedby={describedBy}
        className={S.spin}
        onKeyDown={onKeyDown}
        onBlur={() => setTyping(null)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endSwipe}
        onPointerCancel={endSwipe}
      >
        {typing !== null ? (
          <span className={S.typing} aria-hidden="true"><span className={S.typed}>{typing}</span><span className={S.caret} /></span>
        ) : groups.map((group, gi) => (
          <span key={gi} data-group={gi} className={cx(S.group, gi === 2 && S.hz)} aria-hidden="true">
            {gi > 0 && <span data-sep="" className={S.dot}>.</span>}
            {group.map(({ char, index }) => (
              <span
                key={index}
                data-digit={index}
                data-lead={index > highest ? '' : undefined}
                data-step={index === stepPlace ? '' : undefined}
                className={cx(S.digit, index > highest && S.lead, index === stepPlace && S.step, index === active && S.active)}
                onClick={event => {
                  if (swallowClickRef.current) {
                    swallowClickRef.current = false;
                    return;
                  }
                  const rect = event.currentTarget.getBoundingClientRect();
                  nudge(index, event.clientY < rect.top + rect.height / 2 ? 1 : -1);
                }}
                onContextMenu={event => {
                  event.preventDefault();
                  // A long press on a touch screen sends contextmenu too: a
                  // finger resting before a swipe would zero the digits
                  // below by accident. Only a mouse (or pen) right-click does.
                  if (pointerTypeRef.current === 'touch') return;
                  setActive(index);
                  // Zero strictly below (the digit itself survives).
                  onTune(freqHz - (freqHz % 10 ** index));
                }}
                onMouseEnter={() => setActive(index)}
              >
                {/* The click's halves, tinted under the pointer: the upper
                    adds one, the lower takes one. Behind the digit. */}
                <span data-half="up" className={cx(S.half, S.up)} />
                <span data-half="down" className={cx(S.half, S.down)} />
                {char}
              </span>
            ))}
          </span>
        ))}
      </div>
      <VisuallyHidden aria-live="polite">{announcement}</VisuallyHidden>
    </>
  );
}
