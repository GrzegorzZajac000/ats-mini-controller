'use client';

// App code (not a port).

import { Binary, BookmarkPlus, MapPin, Plus, Radio } from 'lucide-react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { MAX_VFOS } from '@/sdr/SdrService';
import { VFO_MODE_LABELS } from '@/sdr/tuning';
import cx from '@/ui/cx';
import { useSdr } from '../SdrProvider/SdrProvider';
import { showOnce } from '../failureToast';
import { useTuneGuard } from '../tuneFailure';
import { useSdrFormat } from '../useSdrFormat';
import { useDecodersAvailable } from '../useDecodersAvailable';
import S from './SpectrumActions.module.scss';

const TOAST_MS = 6000;

/**
 * Where the menu goes: down and to the right of the press (x, y) when it
 * fits inside `bounds` (the spectrum + waterfall box), flipped to the other
 * side of the press at the right and bottom edges, and when neither side
 * has room, against the far edge (pinned to the left or top edge when it is
 * bigger than the box). All in px of the menu's containing block.
 */
export function placeActions({ x, y, width, height, bounds }) {
  const along = (at, size, lo, hi) => {
    if (at + size <= hi) return at;
    if (at - size >= lo) return at - size;
    return Math.max(lo, hi - size);
  };
  return {
    left: along(x, width, bounds.left, bounds.right),
    top: along(y, height, bounds.top, bounds.bottom),
  };
}

/**
 * The spectrum's actions (board text): Tune here, Add a VFO here,
 * Bookmark {freq}, Add a marker here, and "Decode here" last while the
 * registry has a decoder to offer. Opened by a touch long
 * press, a mouse right-click, or the ContextMenu key / Shift+F10 on the
 * focused spectrum group (SpectrumScreen decides where and at which
 * frequency). A disclosure-style list like MenuButton's, not an ARIA menu:
 * focus goes to its first item and Tab moves through them; Escape, a press
 * outside and focus leaving close it; it stays until one of those or an
 * item (WCAG 1.4.13). A group named by its title, the frequency.
 *
 * `anchor` = { x, y, bounds: { left, top, right, bottom } }, px in the
 * containing block. `returnFocusRef`: the spectrum group, where focus goes
 * on an item or Escape, and whenever the list goes while it holds focus
 * (never <body>). `onClose({ via, event })`: via 'select' (an item ran; its
 * action follows the call, with focus already back), 'escape', 'outside'
 * (with the pointerdown), 'blur' (focus went somewhere else, and stays
 * there). `onAnnounce(kind)`: SdrSpectrum's polite region ('freq' after a
 * tune: where the VFO ended).
 */
export default function SpectrumActions({ open, freqHz, anchor, returnFocusRef, onClose, onAnnounce }) {
  if (!open) return null;
  return <ActionsList freqHz={freqHz} anchor={anchor} returnFocusRef={returnFocusRef} onClose={onClose} onAnnounce={onAnnounce} />;
}

function ActionsList({ freqHz, anchor, returnFocusRef, onClose, onAnnounce }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrSpectrum');
  const { activeVfo, service, vfos } = useSdr();
  const { any: decoders } = useDecodersAvailable();
  const { toast: { showToast } } = useDeviceControlContext();
  const guard = useTuneGuard();
  const rootRef = useRef(null);
  const firstRef = useRef(null);
  // True while the list is going: the focus it hands back on the way out
  // is not "focus leaving" (React's StrictMode runs that clean-up once on
  // mount too, and the list must stay open through it).
  const leavingRef = useRef(false);
  const baseId = useId();
  const titleId = `${baseId}-title`;
  // The latest onClose, for the document listener (it outlives a render).
  const closeRef = useRef(onClose);
  useLayoutEffect(() => {
    closeRef.current = onClose;
  });

  const title = t('actions.title', { freq: fmt.freqMhzExact(freqHz) });

  // Placed before the first paint (no jump), and again whenever the anchor
  // moves (SpectrumScreen re-anchors an open list when the window or the
  // spectrum changes size: a list placed at 390 px must not push a 320 px
  // page sideways).
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const { left, top } = placeActions({
      x: anchor.x,
      y: anchor.y,
      width: root.offsetWidth,
      height: root.offsetHeight,
      bounds: anchor.bounds,
    });
    root.style.left = `${left}px`;
    root.style.top = `${top}px`;
  }, [anchor]);

  // The first item takes focus once, when the list opens (a new opening is
  // a new element: SpectrumScreen keys it), never on a re-placement.
  useLayoutEffect(() => {
    firstRef.current?.focus();
  }, []);

  // Going while it holds focus (closed by a press elsewhere, by a status
  // change, or with the screen): focus goes back to the spectrum group
  // first. This runs before the list leaves the DOM, so focus never falls
  // to <body> in between (and a lost banner mounting in the same commit
  // still finds focus in the spectrum and takes it to Reconnect).
  useLayoutEffect(() => {
    const root = rootRef.current;
    const back = returnFocusRef?.current;
    leavingRef.current = false;
    return () => {
      leavingRef.current = true;
      if (root?.contains(document.activeElement)) back?.focus({ preventScroll: true });
    };
  }, [returnFocusRef]);

  // A press anywhere else closes it. Capture, so it is known before the
  // press reaches what it landed on (the spectrum uses that: a press there
  // that closes the menu does nothing more).
  useEffect(() => {
    const onPointerDown = event => {
      const root = rootRef.current;
      if (!root || (event.target instanceof Node && root.contains(event.target))) return;
      closeRef.current?.({ via: 'outside', event });
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, []);

  const tuneHere = () => {
    if (!activeVfo) return;
    guard(() => service.tune(activeVfo.id, freqHz), activeVfo.id, freqHz);
    onAnnounce?.('freq');
  };
  const addVfoHere = () => {
    service.addVfo(freqHz, activeVfo?.mode);
  };
  // As the B key saves one (SdrShortcuts): the frequency and the active
  // VFO's mode, named "145.625 NFM".
  const bookmarkHere = () => {
    const mode = activeVfo?.mode;
    const name = `${fmt.freqMhz(freqHz)} ${VFO_MODE_LABELS[mode] ?? ''}`.trim();
    const entry = service.addBookmark({ freqHz, mode, name });
    if (entry) showToast(t('actions.bookmarked', { name }), 'info', TOAST_MS, null, { live: 'polite' });
    else showOnce(showToast, 'actions:bookmark', t('signals.saveFailed'));
  };
  const markerHere = () => {
    service.addMarker({ type: 'marker', freqHz });
  };

  const items = [
    { id: 'tune', icon: Radio, label: t('actions.tune'), run: tuneHere },
    {
      id: 'vfo',
      icon: Plus,
      label: t('actions.addVfo'),
      run: addVfoHere,
      reason: vfos.length >= MAX_VFOS ? t('actions.addVfoMax') : null,
    },
    { id: 'bookmark', icon: BookmarkPlus, label: t('actions.bookmark', { freq: title }), run: bookmarkHere },
    { id: 'marker', icon: MapPin, label: t('actions.marker'), run: markerHere },
    // "Decode here": only while the registry has a decoder
    // to offer. The Output bar's Decoders tab,
    // with the iq decoders offered at this frequency.
    ...(decoders ? [{ id: 'decode', icon: Binary, label: t('actions.decode'), run: () => eventBus.emit('sdrOpenDecoders', { freqHz }) }] : []),
  ];

  const select = item => () => {
    if (item.reason || !item.run) return;
    // Focus back on the spectrum first (WCAG 2.4.3): the item goes with the
    // list, and a toast or a new VFO tab the action brings must not find
    // focus on <body>.
    returnFocusRef?.current?.focus({ preventScroll: true });
    onClose({ via: 'select' });
    item.run();
  };

  const onKeyDown = event => {
    if (event.key !== 'Escape') return;
    // Ours: SdrSpectrum's window Escape (it cancels an armed placement)
    // skips a handled one.
    event.preventDefault();
    returnFocusRef?.current?.focus({ preventScroll: true });
    onClose({ via: 'escape' });
  };

  const onBlur = event => {
    if (leavingRef.current) return;
    const next = event.relatedTarget;
    // Nowhere (a press on blank space: the press decides) or still inside.
    if (!(next instanceof Node) || rootRef.current?.contains(next)) return;
    onClose({ via: 'blur' });
  };

  return (
    <div
      ref={rootRef}
      className={S.menu}
      role="group"
      aria-labelledby={titleId}
      data-testid="sdr-spectrum-actions"
      data-sdr-actions=""
      onKeyDown={onKeyDown}
      onBlur={onBlur}
      // The keyboard's own context menu (the Menu key fires one where focus
      // now is) and a right-click on the list: never the browser's over ours.
      onContextMenu={event => event.preventDefault()}
      // A press on the title or the padding moves no focus: the browser would
      // hand it to the nearest focusable ancestor (<main tabindex="-1">), and
      // the list would close as if focus had left it. An item's press is the
      // item's own.
      onMouseDown={event => {
        if (!(event.target instanceof Element) || !event.target.closest('button')) event.preventDefault();
      }}
    >
      <p id={titleId} className={S.title}>{title}</p>
      <ul className={S.list}>
        {items.map((item, index) => {
          const Icon = item.icon;
          const reasonId = item.reason ? `${baseId}-${item.id}-reason` : undefined;
          return (
            <li key={item.id}>
              <button
                ref={index === 0 ? firstRef : undefined}
                type="button"
                className={cx(S.item, reasonId && S.unavailable)}
                aria-disabled={reasonId ? true : undefined}
                aria-describedby={reasonId}
                onClick={select(item)}
              >
                <Icon className={S.icon} aria-hidden="true" />
                <span className={S.text}>
                  <span className={S.label}>{item.label}</span>
                  {/* Shown in the button, read from the description only. */}
                  {reasonId && <span className={S.reasonLine} aria-hidden="true">{item.reason}</span>}
                </span>
              </button>
              {reasonId && <span id={reasonId} className={S.reason}>{item.reason}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
