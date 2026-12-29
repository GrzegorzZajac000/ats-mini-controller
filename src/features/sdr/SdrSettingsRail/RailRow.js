'use client';

// App code (not a port). The settings rail's layout grid: one set of
// pieces every section body is built from, so every label sits on the same
// edge, wraps instead of being cut, and every explanation lives in a tip.
//
//   RailGroup  an overline caption over a run of rows (24 px above, 12 below)
//   RailRow    one control: its label (above, or beside for switches and
//              compact numbers), the (i) tip after the label, the control,
//              and the state line under it
//   RailHelp   a state line: what the user must know now, and an inline
//              link-style button for a tool that belongs to the row
//   RailSwitch a RailRow with a switch at its end
//   RailChoice a segmented control that turns into a select when its words
//              do not fit the column (useFitsOrSelect)
//   RailSlider a slider under its label
//   RailReadout a read-only value beside its label

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import InfoTip from '@/ui/InfoTip/InfoTip';
import Segmented from '@/ui/Segmented/Segmented';
import Select from '@/ui/Select/Select';
import Slider from '@/ui/Slider/Slider';
// The switch's own look (track, knob, on, locked); the row is ours, so the
// label and the tip sit on the grid (the Switch component renders its label
// in a column of its own, with no place for an (i) after it).
import SwitchS from '@/ui/Switch/Switch.module.scss';
import cx from '@/ui/cx';
import S from './RailRow.module.scss';

const ids = id => ({ labelId: `${id}-label`, tipId: `${id}-tip`, stateId: `${id}-state` });

/** A run of rows under an overline caption (`captionId` for focus or a name). */
export function RailGroup({ caption, captionId, children, className }) {
  const auto = useId();
  const id = captionId ?? `${auto}-caption`;
  return (
    <div className={cx(S.group, className)}>
      {caption && <h3 id={id} className={S.caption} tabIndex={captionId ? -1 : undefined}>{caption}</h3>}
      {children}
    </div>
  );
}

/**
 * A state line under a control (label-small, muted, full width): `children`
 * is the state (its span carries `id`, the control's description), `action`
 * an inline RailLink at its end. Data attribute `data-rail-help` marks the
 * section's visible prose (the help budget counts it).
 */
export function RailHelp({ id, children, action, className }) {
  return (
    <p className={cx(S.help, className)} data-rail-help="">
      {children != null && children !== false && <span id={id} className={S.helpText}>{children}</span>}
      {action}
    </p>
  );
}

/**
 * An inline link-style button (Test USB, Calibrate, Measure tuner filter):
 * at the end of its row's state line, never a column beside help text.
 * `unavailable` keeps it focusable (aria-disabled) and ignores presses; the
 * caller puts the reason in the state line and points `describedBy` at it.
 */
export function RailLink({ children, onClick, unavailable = false, describedBy, ...rest }) {
  return (
    <button
      type="button"
      className={S.link}
      aria-disabled={unavailable || undefined}
      aria-describedby={describedBy}
      onClick={() => { if (!unavailable) onClick?.(); }}
      {...rest}
    >
      {children}
    </button>
  );
}

/**
 * One control on the grid. `layout` 'above' (selects, inputs, sliders,
 * segmented controls: the control full width under its label) or 'beside'
 * (switches, compact numbers: the label wraps at the start, the control at
 * its natural width at the end). `kind` 'control' labels the control with a
 * <label for={id}>; 'group' (a radiogroup, a readout) gives the label an id
 * the control names itself by (`labelId`). `tip`: the explanation, in the
 * (i) after the label; `tipName` the label as plain text when `label` is not
 * (a badge in it). `state` / `action`: the state line. `children` is the
 * control, or a function of `{ id, labelId, describedBy }` (the tip and the
 * state, in that order).
 */
export function RailRow({
  id, label, tipName, layout = 'above', kind = 'control', tip, state, action, children, className, ...rest
}) {
  const t = useTranslations('SdrWorkspace');
  const { labelId, tipId, stateId } = ids(id);
  const hasState = state != null && state !== false;
  const describedBy = [tip ? tipId : null, hasState ? stateId : null].filter(Boolean).join(' ') || undefined;
  const control = typeof children === 'function' ? children({ id, labelId, describedBy }) : children;
  const name = tipName ?? (typeof label === 'string' ? label : '');
  // The tip opens at its (i), above the label row, and never over the
  // control it explains (it flips under that control, not onto it).
  const controlRef = useRef(null);
  return (
    <div className={cx(S.row, layout === 'beside' ? S.beside : S.above, className)} {...rest}>
      <div className={S.head}>
        {kind === 'group'
          ? <span id={labelId} className={S.label}>{label}</span>
          : <label id={labelId} htmlFor={id} className={S.label}>{label}</label>}
        {tip && <InfoTip label={t('tip.about', { label: name })} id={tipId} anchorRef={controlRef}>{tip}</InfoTip>}
      </div>
      <div ref={controlRef} className={S.control}>{control}</div>
      {(hasState || action) && <RailHelp id={stateId} action={action} className={S.state}>{hasState ? state : null}</RailHelp>}
    </div>
  );
}

/** A switch row: label (wrapping) and tip at the start, the 40 px switch at the end. */
export function RailSwitch({ id, label, tipName, tip, state, action, checked, onChange, ariaDisabled = false, className }) {
  return (
    <RailRow id={id} label={label} tipName={tipName} layout="beside" tip={tip} state={state} action={action} className={className}>
      {({ describedBy }) => (
        <button
          id={id}
          type="button"
          role="switch"
          aria-checked={checked}
          aria-describedby={describedBy}
          aria-disabled={ariaDisabled || undefined}
          className={cx(SwitchS.switch, checked && SwitchS.on, ariaDisabled && SwitchS.locked)}
          onClick={() => { if (!ariaDisabled) onChange(!checked); }}
        >
          <span className={SwitchS.knob} aria-hidden="true" data-motion="" />
        </button>
      )}
    </RailRow>
  );
}

/**
 * True while a segmented control's words fit its column. Measured, as the
 * side panel's tab row is (useTightTabs): the radiogroup inside `ref`
 * overflowing its track (segments never wrap) means it does not fit; the
 * width it needed is kept, so a column that grows back to it shows the
 * segments again. `key` (the options' words) starts the measurement over: a
 * language switch can make the words fit, or not.
 */
export function useFitsOrSelect(ref, key = '') {
  // `needed`: the width the segments took when they last did not fit.
  const [state, setState] = useState({ key, fits: true, needed: 0 });
  if (state.key !== key) setState({ key, fits: true, needed: 0 });
  const { fits, needed } = state;
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return undefined;
    const measure = () => {
      const track = box.querySelector('[role="radiogroup"]');
      if (track) {
        const width = track.scrollWidth;
        if (width > track.clientWidth + 1) setState(s => (s.fits ? { ...s, fits: false, needed: width } : s));
      } else if (needed > 0 && box.clientWidth >= needed) {
        setState(s => (s.fits ? s : { ...s, fits: true }));
      }
    };
    measure();
    // A web font that swaps in late changes the words' widths, not the box's.
    let live = true;
    document.fonts?.ready?.then(() => { if (live) measure(); });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(box);
    return () => {
      live = false;
      observer?.disconnect();
    };
  }, [ref, fits, key, needed]);
  return fits;
}

/**
 * A choice of a few values on the grid (label above): segments that fill
 * their track, or the same options in a select when they do not fit (as
 * Polish "Swobodne / Śledzące / Środek"). `options` as Segmented's;
 * `ariaDisabled` keeps either focusable and ignores changes.
 */
export function RailChoice({ id, label, tip, tipName, state, action, options, value, onChange, ariaDisabled = false, className }) {
  const boxRef = useRef(null);
  const fits = useFitsOrSelect(boxRef, options.map(o => o.label).join('|'));
  return (
    <RailRow id={id} label={label} tipName={tipName} kind={fits ? 'group' : 'control'} tip={tip} state={state} action={action} className={className}>
      {({ labelId, describedBy }) => (
        <div ref={boxRef} className={S.choice}>
          {fits ? (
            <Segmented
              labelledBy={labelId}
              describedBy={describedBy}
              options={options}
              value={value}
              onChange={next => { if (!ariaDisabled) onChange(next); }}
              ariaDisabled={ariaDisabled}
            />
          ) : (
            <Select
              id={id}
              value={value}
              aria-describedby={describedBy}
              aria-disabled={ariaDisabled || undefined}
              onChange={event => {
                if (ariaDisabled) return;
                const next = options.find(o => String(o.value) === event.target.value);
                if (next && !next.disabled) onChange(next.value);
              }}
            >
              {options.map(o => (
                <option key={o.value} value={o.value} disabled={o.disabled || undefined}>{o.label}</option>
              ))}
            </Select>
          )}
        </div>
      )}
    </RailRow>
  );
}

/**
 * A slider on the grid: the row's label above, the range taking the row's id
 * so that label is its label (the primitive renders none of its own; `label`
 * still names the −/+ buttons, "Decrease LNA"), and the tip and the state as
 * its description.
 */
export function RailSlider({ id, label, tip, tipName, state, action, className, ...slider }) {
  return (
    <RailRow id={id} label={label} tipName={tipName} tip={tip} state={state} action={action} className={className}>
      {({ describedBy }) => (
        <Slider
          {...slider}
          label={typeof label === 'string' ? label : tipName}
          labelledOutside
          showValue
          rangeProps={{ id, 'aria-describedby': describedBy }}
        />
      )}
    </RailRow>
  );
}

/** A read-only value on the grid (label beside, the value at the end). */
export function RailReadout({ id, label, value, tip, state }) {
  return (
    <RailRow id={id} label={label} layout="beside" kind="group" tip={tip} state={state}>
      <span className={S.readout}>{value}</span>
    </RailRow>
  );
}
