'use client';

import { ChevronDown } from 'lucide-react';
import { useId } from 'react';
import Button from '../Button/Button';
import IconButton from '../IconButton/IconButton';
import useDisclosure from '../Disclosure/useDisclosure';
import cx from '../cx';
import S from './MenuButton.module.scss';

/**
 * A button that shows a short list of actions under it ("Radio tools", the logbook's "Export" and "More"). A disclosure, like the header's Help menu —
 * not an ARIA menu: Tab moves through the items, Escape or a click outside
 * closes it and focus goes back to the button.
 *
 * `items`: [{ id, label, description?, icon?, onSelect, disabled?, disabledReason?, tone? }]
 * (`tone: 'danger'` for a destructive item). `disabledReason` keeps an item
 * focusable but unavailable (aria-disabled) and shows the reason under the
 * description (which stays); both are linked with aria-describedby. `rootProps`: extra attributes
 * for the wrapping element (a data- hook). `iconOnly` draws an
 * IconButton (`label` is then its accessible name). `labelClassName`: the
 * trigger's text, so a layout can hide it visually (a visually-hidden label
 * stays the accessible name). `align`: 'start' | 'end'.
 */
export default function MenuButton({
  label, icon, items, variant = 'secondary', iconOnly = false, align = 'start', disabled = false, className, labelClassName, panelClassName, rootProps,
}) {
  const { close, rootRef, triggerProps, panelProps, open } = useDisclosure({ dismissOnOutside: true });
  const baseId = useId();
  const select = item => () => {
    if (item.disabledReason) return;
    // Back on the trigger first: the item goes away with the list, and a
    // dialog the action opens returns focus to whatever had it (WCAG 2.4.3).
    close({ restoreFocus: true });
    item.onSelect();
  };
  return (
    <div ref={rootRef} className={cx(S.root, className)} {...rootProps}>
      {iconOnly
        ? <IconButton icon={icon} label={label} variant={variant} disabled={disabled} {...triggerProps} className={cx(open && S.open)} />
        : <Button variant={variant} icon={icon} iconEnd={ChevronDown} disabled={disabled} {...triggerProps} className={cx(S.trigger, open && S.open)}><span className={labelClassName}>{label}</span></Button>}
      <div {...panelProps} className={cx(S.panel, S[align], panelClassName)} data-motion="">
        <ul className={S.list}>
          {items.map(item => {
            const Icon = item.icon;
            const reasonId = item.disabledReason ? `${baseId}-${item.id}-reason` : undefined;
            const descId = reasonId && item.description ? `${baseId}-${item.id}-desc` : undefined;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  className={cx(S.item, item.tone === 'danger' && S.danger, reasonId && S.unavailable)}
                  disabled={item.disabled || undefined}
                  aria-disabled={reasonId ? true : undefined}
                  aria-describedby={[descId, reasonId].filter(Boolean).join(' ') || undefined}
                  onClick={select(item)}
                >
                  {Icon && <Icon className={S.icon} aria-hidden="true" />}
                  <span className={S.text}>
                    <span className={S.label}>{item.label}</span>
                    {/* Unavailable: the description stays, the reason follows on its own line. */}
                    {item.description && <span className={S.description} aria-hidden={reasonId ? 'true' : undefined}>{item.description}</span>}
                    {reasonId && <span className={cx(S.description, S.reasonLine)} aria-hidden="true">{item.disabledReason}</span>}
                  </span>
                </button>
                {/* The reason is the description only: shown inside the button but hidden from its name, read from here. */}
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
