'use client';

import { useRef } from 'react';
import cx from '../cx';
import { nextIndex } from '../rovingFocus';
import S from './Tabs.module.scss';

export const tabId = (idBase, value) => `${idBase}-tab-${value}`;
export const panelId = (idBase, value) => `${idBase}-panel-${value}`;

/**
 * Tab list (Label/Strong + 2 px accent underline when selected,
 * optional count, `describedBy`: an id for the tab's reason). Automatic activation: arrows select the tab they move to.
 * A tab with `disabled` stays visible but inert (aria-disabled, skipped by
 * arrows and the Tab key, `title` carries the reason). Pair every tab with
 * a <TabPanel idBase value> rendered by the owner.
 */
export default function Tabs({ label, tabs, value, onChange, idBase, className }) {
  const refs = useRef([]);
  const current = Math.max(0, tabs.findIndex(t => t.value === value));

  const onKeyDown = event => {
    const to = nextIndex(event.key, current, tabs.map(t => !t.disabled), 'horizontal');
    if (to === null) return;
    event.preventDefault();
    onChange(tabs[to].value);
    refs.current[to]?.focus();
  };

  return (
    <div role="tablist" aria-label={label} className={cx(S.list, className)} onKeyDown={onKeyDown}>
      {tabs.map((tab, i) => {
        const selected = i === current;
        return (
          <button
            key={tab.value}
            ref={el => { refs.current[i] = el; }}
            id={tabId(idBase, tab.value)}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-label={tab.ariaLabel}
            aria-disabled={tab.disabled || undefined}
            aria-controls={panelId(idBase, tab.value)}
            aria-describedby={tab.describedBy}
            title={tab.title}
            tabIndex={selected && !tab.disabled ? 0 : -1}
            className={cx(S.tab, selected && S.selected, tab.disabled && S.disabled)}
            onClick={() => { if (!tab.disabled) onChange(tab.value); }}
          >
            {tab.label}
            {/* A real space, so the name reads "Memory 12", not "Memory12"
                (the flex gap is visual only); flex drops it from layout. */}
            {tab.count != null && <>{' '}<span className={S.count}>{tab.count}</span></>}
          </button>
        );
      })}
    </div>
  );
}

/** The panel for one tab. Hidden panels stay mounted (state survives). */
export function TabPanel({ idBase, value, active, className, children, ...rest }) {
  return (
    <div
      id={panelId(idBase, value)}
      role="tabpanel"
      aria-labelledby={tabId(idBase, value)}
      hidden={!active}
      tabIndex={0}
      className={className}
      {...rest}
    >
      {children}
    </div>
  );
}
