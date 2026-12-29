'use client';

// App code (not a port).
//
// The decoders UI's disclosure menu ("Add decoder", "Export"): the markup and
// behaviour of src/ui/MenuButton (a disclosure, not an ARIA menu: Tab through
// the items, Escape or a press outside closes it, focus back on the button;
// an unavailable item stays focusable, aria-disabled, its reason shown under
// the description and read as its description), with its OWN stylesheet.
// Why a copy: a lazy chunk group that imports MenuButton's (or
// Segmented's) CSS module makes Turbopack re-merge the CSS chunks the ATS
// controller already shares with the SDR workspace, and about 2.8 KB gzip of
// SDR workspace CSS then rides every page's initial CSS (measured in
// production builds, 2026-10-24). Its own module, used by
// nothing else, joins no shared chunk.
//
// Props: `label`, `icon`, `items` [{ id, label, description?, onSelect,
// disabledReason? }], `variant`, `align` ('start' | 'end': the panel edge
// lined up with the button's, kept while it fits the viewport, else the
// other one, else pinned inside it), `rootProps`.

import { ChevronDown } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import Button from '@/ui/Button/Button';
import useDisclosure from '@/ui/Disclosure/useDisclosure';
import cx from '@/ui/cx';
import S from './DecoderMenu.module.scss';

const EDGE_PX = 8;

/** Where the open panel goes: the asked side if it fits, else the other, else pinned (offset px from the root's left). */
function placePanel(root, panel, align) {
  const width = panel.offsetWidth;
  if (!(width > 0)) return { side: align, offset: null };
  const viewport = document.documentElement.clientWidth || window.innerWidth;
  const box = root.getBoundingClientRect();
  const fits = left => left >= EDGE_PX && left + width <= viewport - EDGE_PX;
  const sides = { start: box.left, end: box.right - width };
  const order = align === 'end' ? ['end', 'start'] : ['start', 'end'];
  const side = order.find(s => fits(sides[s]));
  if (side) return { side, offset: null };
  const left = Math.max(EDGE_PX, Math.min(viewport - EDGE_PX - width, box.left));
  return { side: 'start', offset: left - box.left };
}

export default function DecoderMenu({ label, icon, items, variant = 'secondary', align = 'start', rootProps }) {
  const { close, rootRef, triggerProps, panelProps, open } = useDisclosure({ dismissOnOutside: true });
  const baseId = useId();
  const panelRef = useRef(null);
  const [place, setPlace] = useState({ side: align, offset: null });
  useLayoutEffect(() => {
    if (!open) return undefined;
    const update = () => {
      const next = placePanel(rootRef.current, panelRef.current, align);
      setPlace(was => (was.side === next.side && was.offset === next.offset ? was : next));
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [open, align, rootRef]);
  const select = item => () => {
    if (item.disabledReason) return;
    close({ restoreFocus: true });
    item.onSelect();
  };
  return (
    <div ref={rootRef} className={S.root} {...rootProps}>
      <Button variant={variant} icon={icon} iconEnd={ChevronDown} {...triggerProps} className={cx(S.trigger, open && S.open)}>
        {label}
      </Button>
      <div
        {...panelProps}
        ref={panelRef}
        className={S.panel}
        data-align={place.side}
        style={place.offset === null ? undefined : { left: `${place.offset}px`, right: 'auto' }}
        data-motion=""
      >
        <ul className={S.list}>
          {items.map(item => {
            const reasonId = item.disabledReason ? `${baseId}-${item.id}-reason` : undefined;
            const descId = reasonId && item.description ? `${baseId}-${item.id}-desc` : undefined;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  className={cx(S.item, reasonId && S.unavailable)}
                  aria-disabled={reasonId ? true : undefined}
                  aria-describedby={[descId, reasonId].filter(Boolean).join(' ') || undefined}
                  onClick={select(item)}
                >
                  <span className={S.text}>
                    <span className={S.label}>{item.label}</span>
                    {item.description && <span className={S.description} aria-hidden={reasonId ? 'true' : undefined}>{item.description}</span>}
                    {reasonId && <span className={cx(S.description, S.reasonLine)} aria-hidden="true">{item.disabledReason}</span>}
                  </span>
                </button>
                {descId && <span id={descId} className={S.reason}>{item.description}</span>}
                {reasonId && <span id={reasonId} className={S.reason}>{item.disabledReason}</span>}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
