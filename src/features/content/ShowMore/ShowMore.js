'use client';

import { ChevronDown } from 'lucide-react';
import { Children, cloneElement, useId, useState } from 'react';
import cx from '@/ui/cx';
import S from './ShowMore.module.scss';

/**
 * A list that shows its first `initial` items and a "Show all N" button
 * (three cards per section). Every item is in the
 * prerendered HTML; the rest are `hidden` until the button, which carries
 * aria-expanded, opens them. Focus stays on the button.
 */
export default function ShowMore({ initial = 3, showAllLabel, showFewerLabel, className, listClassName, children }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const items = Children.toArray(children);
  const extra = items.length - initial;
  return (
    <div className={className}>
      <ul id={id} className={listClassName}>
        {items.map((child, i) => (i < initial || open ? child : cloneElement(child, { hidden: true })))}
      </ul>
      {extra > 0 && (
        <button type="button" className={S.toggle} aria-expanded={open} aria-controls={id} onClick={() => setOpen(v => !v)}>
          <ChevronDown className={cx(S.icon, open && S.open)} aria-hidden="true" />
          {open ? showFewerLabel : showAllLabel}
        </button>
      )}
    </div>
  );
}
