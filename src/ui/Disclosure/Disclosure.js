'use client';

import { ChevronDown } from 'lucide-react';
import cx from '../cx';
import useDisclosure from './useDisclosure';
import S from './Disclosure.module.scss';

/**
 * In-flow show/hide section (drawer accordions, "On this page" on mobile):
 * a full-width button with aria-expanded and a chevron that turns, and the
 * region it controls. `headingLevel` wraps the button in a heading, as the
 * accordion pattern asks when sections are part of the outline.
 */
export default function Disclosure({ label, headingLevel, defaultOpen = false, className, panelClassName, children }) {
  const { open, triggerProps, panelProps } = useDisclosure({ defaultOpen });
  const button = (
    <button type="button" className={S.trigger} {...triggerProps}>
      <span className={S.label}>{label}</span>
      <ChevronDown className={cx(S.chevron, open && S.open)} aria-hidden="true" />
    </button>
  );
  const Heading = headingLevel ? `h${headingLevel}` : null;
  return (
    <div className={cx(S.disclosure, className)}>
      {Heading ? <Heading className={S.heading}>{button}</Heading> : button}
      <div {...panelProps} className={cx(S.panel, panelClassName)}>{children}</div>
    </div>
  );
}
