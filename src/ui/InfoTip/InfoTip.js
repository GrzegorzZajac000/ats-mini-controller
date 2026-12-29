'use client';

// App code (not a port).

import { Info } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import cx from '../cx';
import S from './InfoTip.module.scss';

// Hover waits this long before a tip shows (a pointer passing over the (i)
// on its way somewhere else opens nothing), and gives the pointer this long
// to cross the gap between the trigger and the tip before it closes.
const HOVER_OPEN_MS = 300;
const HOVER_CLOSE_MS = 120;
// The tip's distance from its trigger and from the window's edges.
const GAP_PX = 6;
const EDGE_PX = 8;

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

function subscribeReducedMotion(listener) {
  const list = globalThis.matchMedia?.(REDUCED_MOTION);
  list?.addEventListener?.('change', listener);
  return () => list?.removeEventListener?.('change', listener);
}
const reducedMotion = () => Boolean(globalThis.matchMedia?.(REDUCED_MOTION)?.matches);

/**
 * Where the open tip goes. An info tip opens AT its (i) (a manual
 * Chrome test: a tip dropped under the whole control read as belonging to
 * the next row): its start edge at the (i)'s, above it, i.e. on the side
 * away from the control it explains (`anchor`, under the label row), and
 * flipped under that control only when the window has no room above, so it
 * never covers what it explains. A label tip (an icon button's name) opens
 * under its trigger, flipped above at the window's bottom. Kept inside the
 * window sideways either way. Fixed coordinates, so no scroll box it sits in
 * clips it (the rail scrolls).
 */
function place(trigger, anchor, tip, placement, isLabel) {
  const t = trigger.getBoundingClientRect();
  const a = anchor ? anchor.getBoundingClientRect() : t;
  const w = tip.offsetWidth;
  const h = tip.offsetHeight;
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = window.innerHeight;
  const rtl = getComputedStyle(trigger).direction === 'rtl';
  let left = rtl ? t.right - w : t.left;
  left = Math.max(EDGE_PX, Math.min(left, vw - w - EDGE_PX));
  const below = Math.max(t.bottom, a.bottom) + GAP_PX;
  const above = Math.min(t.top, a.top) - GAP_PX - h;
  const fitsAbove = above >= EDGE_PX;
  const fitsBelow = below + h <= vh - EDGE_PX;
  let top;
  if (isLabel && placement !== 'top') top = fitsBelow || !fitsAbove ? below : above;
  else top = fitsAbove ? above : below;
  tip.style.setProperty('--infotip-top', `${Math.round(top)}px`);
  tip.style.setProperty('--infotip-left', `${Math.round(left)}px`);
}

/**
 * A tip. Two variants:
 *
 * `info`: an (i) button after a label, named by `label` ("About Sample
 * rate"; the caller translates it), with `aria-expanded` and
 * `aria-controls`. A press, Enter or Space toggles a non-modal popover with
 * `children`. That text stays in the DOM while closed (visually hidden) under
 * `id`, so the control it explains points `aria-describedby` at it and a
 * screen reader hears it without opening anything.
 *
 * `label`: the visible tooltip of an icon-only button (`children`), its text
 * `label`, the button's own name (so it is `aria-hidden`: never read twice).
 * Shown on keyboard focus as well as hover; a pointer press on the control
 * closes it, and the focus that press brings does not open it.
 *
 * Both (WCAG 1.4.13): shown on hover after 300 ms (mouse and pen; a touch
 * press toggles the info popover instead); hoverable (the pointer may move
 * onto the tip); persistent until Escape, a press outside, blur, or the
 * pointer leaving both trigger and tip; dismissable with Escape without
 * moving the pointer or focus. That Escape is the tip's alone: taken on the
 * document in the capture phase and stopped, so an overlay, a sheet or a
 * dialog the tip sits in stays open. A click on an info tip that hover
 * opened pins it (leaving no longer closes it), so the click that follows a
 * hover never closes what the user is reading. No motion under reduced
 * motion. Imports nothing outside src/ui and react (and the icon set).
 */
export default function InfoTip({ label, children, variant = 'info', id, placement = 'auto', anchorRef, className }) {
  const autoId = useId();
  const textId = id ?? `${autoId}-tip`;
  const popId = `${textId}-pop`;
  // null (closed) | 'hover' (closes when the pointer leaves) | 'pinned'
  // (pressed open, or focused for the label variant).
  const [mode, setMode] = useState(null);
  const open = mode !== null;
  const wrapRef = useRef(null);
  const triggerRef = useRef(null);
  const tipRef = useRef(null);
  const timer = useRef(0);
  // A pointer press on the labelled control, until the focus it brings.
  const pressed = useRef(false);
  // A pointer press inside the tip (its text): until the press is over, the
  // blur it causes (focus leaves the (i) for nothing focusable) is no leaving.
  const pressInside = useRef(false);
  const still = useSyncExternalStore(subscribeReducedMotion, reducedMotion, () => true);
  const isLabel = variant === 'label';

  const clearTimer = () => {
    clearTimeout(timer.current);
    timer.current = 0;
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  const close = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = 0;
    setMode(null);
  }, []);

  // While open: Escape anywhere is the tip's (capture, before any
  // overlay's handler), a press outside the trigger and the tip closes it,
  // and the tip follows its trigger through scrolls and resizes.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    const onPress = event => {
      if (!wrapRef.current?.contains(event.target)) close();
    };
    let frame = 0;
    const follow = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (triggerRef.current && tipRef.current) place(triggerRef.current, anchorRef?.current, tipRef.current, placement, isLabel);
      });
    };
    // Fullscreen moves everything at once and fires no resize on the page
    // the tip sits in: placed again at once, and shown again so it sits
    // above the element that just entered the top layer.
    const refit = () => {
      if (!triggerRef.current || !tipRef.current) return;
      try {
        tipRef.current.hidePopover?.();
        tipRef.current.showPopover?.();
      } catch {
        // Not shown as a popover here.
      }
      place(triggerRef.current, anchorRef?.current, tipRef.current, placement, isLabel);
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPress, true);
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    document.addEventListener('fullscreenchange', refit);
    // The layout can move the (i) with no scroll or resize at all (a state
    // line appearing in a row above it, the stereo pilot locking): the tip
    // checks where its (i) is once a frame while it is open, and is placed
    // again when it moved. One rect read a frame, only while a tip shows.
    let watch = 0;
    const start = triggerRef.current?.getBoundingClientRect();
    let last = start ? { top: start.top, left: start.left } : null;
    const track = () => {
      const trigger = triggerRef.current;
      if (trigger && tipRef.current) {
        const r = trigger.getBoundingClientRect();
        if (last && (r.top !== last.top || r.left !== last.left)) place(trigger, anchorRef?.current, tipRef.current, placement, isLabel);
        last = { top: r.top, left: r.left };
      }
      watch = requestAnimationFrame(track);
    };
    watch = requestAnimationFrame(track);
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(watch);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPress, true);
      window.removeEventListener('scroll', follow, true);
      window.removeEventListener('resize', follow);
      document.removeEventListener('fullscreenchange', refit);
    };
  }, [open, close, placement, anchorRef, isLabel]);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current || !tipRef.current) return;
    // Into the top layer first: a tip at its (i) reaches out of the
    // column it sits in, and an ancestor that is a stacking context (the
    // rail's sticky aside) lets later positioned parts of the page (the VFO
    // bar's selects) paint over it whatever its z-index. Then placed, since
    // the box is measured as shown. Where there is no popover support, or
    // it is already showing, it stays a fixed box with its z-index.
    try {
      tipRef.current.showPopover?.();
    } catch {
      // Already open (a re-run of this effect), or not supported here.
    }
    place(triggerRef.current, anchorRef?.current, tipRef.current, placement, isLabel);
  }, [open, placement, anchorRef, isLabel]);

  const hoverable = event => event.pointerType === 'mouse' || event.pointerType === 'pen';
  const onEnter = event => {
    if (!hoverable(event)) return;
    clearTimer();
    if (!open) timer.current = setTimeout(() => setMode(m => m ?? 'hover'), HOVER_OPEN_MS);
  };
  const onLeave = event => {
    if (!hoverable(event)) return;
    clearTimer();
    if (mode === 'hover') timer.current = setTimeout(() => setMode(m => (m === 'hover' ? null : m)), HOVER_CLOSE_MS);
  };
  const onBlur = event => {
    if (!event.relatedTarget && pressInside.current) return;
    if (!wrapRef.current?.contains(event.relatedTarget)) close();
  };
  const onPressInside = () => {
    pressInside.current = true;
    // The press's blur comes in the same task (the mousedown's default).
    setTimeout(() => { pressInside.current = false; }, 0);
  };

  const tip = (
    <span
      ref={tipRef}
      id={isLabel ? textId : popId}
      className={cx(S.tip, open ? S.open : S.closed, isLabel && S.labelTip)}
      // A manual popover only while open: closed, its text is the
      // control's description in the page (removing the attribute hides it).
      popover={open ? 'manual' : undefined}
      data-infotip-open={open ? '' : undefined}
      data-motion={open && !still ? '' : undefined}
      aria-hidden={isLabel ? 'true' : undefined}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
    >
      {isLabel ? label : <span id={textId}>{children}</span>}
    </span>
  );

  if (isLabel) {
    return (
      <span
        ref={wrapRef}
        className={cx(S.wrap, className)}
        onFocus={() => {
          // Keyboard focus shows the label; the focus a pointer press gives
          // the control does not (the press is the user acting, and a tip
          // left over the page until blur would cover what it changed).
          if (pressed.current) {
            pressed.current = false;
            return;
          }
          clearTimer();
          setMode('pinned');
        }}
        onBlur={event => {
          pressed.current = false;
          onBlur(event);
        }}
      >
        <span
          ref={triggerRef}
          className={S.anchor}
          onPointerEnter={onEnter}
          onPointerLeave={onLeave}
          onPointerDown={() => {
            pressed.current = true;
            close();
          }}
        >
          {children}
        </span>
        {tip}
      </span>
    );
  }

  return (
    <span ref={wrapRef} className={cx(S.wrap, className)} onPointerDownCapture={onPressInside}>
      <button
        ref={triggerRef}
        type="button"
        className={S.button}
        aria-label={label}
        aria-expanded={open}
        aria-controls={popId}
        onClick={() => {
          clearTimer();
          setMode(m => (m === 'pinned' ? null : 'pinned'));
        }}
        onPointerEnter={onEnter}
        onPointerLeave={onLeave}
        onBlur={onBlur}
      >
        <Info className={S.icon} aria-hidden="true" />
      </button>
      {tip}
    </span>
  );
}
