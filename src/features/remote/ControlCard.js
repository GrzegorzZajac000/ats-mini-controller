'use client';

import { ArrowRight } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { canCommand, leaseOf } from '@/bridge/guest/listenerModel';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import Input from '@/ui/Input/Input';
import Segmented from '@/ui/Segmented/Segmented';
import Stepper from '@/ui/Stepper/Stepper';
import cx from '@/ui/cx';
import { frequencyLabel, parseFrequency, valueText } from './guestFormat';
import refusalText from './refusalText';
import S from './ControlCard.module.scss';

// [label key, previous command, next command, state field, previous label key, next label key]
const STEPPERS = [
  ['band', 'previousBand', 'nextBand', 'bandName', 'previousBand', 'nextBand'],
  ['modeStepper', 'previousMode', 'nextMode', 'mode', 'previousMode', 'nextMode'],
  ['step', 'previousStep', 'nextStep', 'stepIdx', 'previousStep', 'nextStep'],
  ['bandwidth', 'previousBandwidth', 'nextBandwidth', 'bandwidthIdx', 'previousBandwidth', 'nextBandwidth'],
  ['agc', 'agcDown', 'agcUp', 'agcIdx', 'agcDown', 'agcUp'],
];

/**
 * Control, when the host allows it: a
 * frequency with its unit and the mode the tune asks for, fine tuning one
 * step at a time (encoder rotation), and previous/next for band, mode,
 * step, bandwidth and AGC — only the commands the host's session offers.
 * While another guest holds the lease, every control is aria-disabled with
 * the reason (WCAG: still found, says why; the unit switch and the mode
 * control too, never the native disabled attribute). Refusals are written
 * next to the control group that caused them, in a polite region. Only the
 * guest's own actions are announced; these steppers are not live regions.
 */
export default function ControlCard({ snapshot, session }) {
  const t = useTranslations('RemoteGuest');
  const ids = useId();
  const { listener, guestId, refusal } = snapshot;
  const lease = leaseOf(listener, guestId);
  const locked = lease === 'other';
  const state = listener.state;
  const modes = listener.session?.modes ?? [];
  const [input, setInput] = useState('');
  const [unit, setUnit] = useState('kHz');
  const [mode, setMode] = useState(null); // null: whatever the radio is in
  const [inputError, setInputError] = useState(null);
  const reasonId = `${ids}-reason`;
  const lockProps = locked ? { 'aria-disabled': true, 'aria-describedby': reasonId } : {};
  const number = listener.lease.number;
  const refusalFor = group => (refusal?.group === group ? refusalText(t, refusal) : '');

  const tune = async () => {
    if (locked) return;
    const hz = parseFrequency(input, unit);
    if (hz === null) { setInputError(t('control.invalidFrequency')); return; }
    setInputError(null);
    const outcome = await session?.tune(hz, mode ?? undefined);
    if (outcome?.ok) setMode(null);
  };
  const command = name => { if (!locked) session?.command(name); };

  let badge = null;
  if (lease === 'mine') badge = <Badge tone="accent">{t('control.you')}</Badge>;
  if (lease === 'other') badge = <Badge>{number ? t('control.other', { number }) : t('control.otherUnknown')}</Badge>;

  return (
    <Card title={t('control.title')} titleAs="h2" density="compact" actions={badge} bodyClassName={S.body}>
      <div className={cx(S.controls, locked && S.locked)}>
        {/* Field and mode on one row where the card is wide (container query), Tune below; one
            column where it is not. The DOM order is the visual order: frequency, unit, error, mode, Tune. */}
        <div className={S.tuneBlock}>
          <label htmlFor={`${ids}-freq`} className={S.srOnly}>{t('control.frequency')}</label>
          <Input
            id={`${ids}-freq`}
            className={S.field}
            inputMode="decimal"
            autoComplete="off"
            value={input}
            readOnly={locked}
            aria-invalid={inputError ? true : undefined}
            aria-describedby={[inputError && `${ids}-error`, `${ids}-hint`, locked && reasonId].filter(Boolean).join(' ')}
            aria-disabled={locked || undefined}
            onChange={event => setInput(event.target.value.replace(/[^\d.,]/g, ''))}
            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); tune(); } }}
            end={(
              <Segmented
                embedded
                label={t('control.unit')}
                value={unit}
                onChange={next => { if (!locked) setUnit(next); }}
                ariaDisabled={locked}
                describedBy={locked ? reasonId : undefined}
                options={[{ value: 'kHz', label: 'kHz' }, { value: 'MHz', label: 'MHz' }]}
              />
            )}
          />
          {inputError && <p id={`${ids}-error`} className={S.error} role="alert">{inputError}</p>}
          {modes.length > 0 && (
            <div className={S.group}>
              <p className={S.label} id={`${ids}-mode`}>{t('control.mode')}</p>
              <Segmented
                className={S.hug}
                labelledBy={`${ids}-mode`}
                value={mode ?? state?.mode ?? modes[0]}
                onChange={next => { if (!locked) setMode(next); }}
                ariaDisabled={locked}
                describedBy={locked ? reasonId : undefined}
                options={modes.map(m => ({ value: m, label: m }))}
              />
            </div>
          )}
          <Button className={S.tune} variant="primary" iconEnd={ArrowRight} {...lockProps} onClick={tune}>{t('control.tune')}</Button>
        </div>
        <p id={`${ids}-hint`} className={S.srOnly}>{t('control.hint')}</p>
        <p className={S.refusal} role="status">{refusalFor('tune')}</p>

        {canCommand(listener, 'left') && canCommand(listener, 'right') && (
          <div className={S.group}>
            <p className={S.label} aria-hidden="true">{t('control.fineTune', { step: valueText(state?.stepIdx) })}</p>
            <Stepper
              label={t('control.fineTuneLabel')}
              value={frequencyLabel(state?.frequencyHz, state?.mode)}
              previousLabel={t('control.stepDown')}
              nextLabel={t('control.stepUp')}
              live={false}
              buttonProps={lockProps}
              onPrevious={() => command('left')}
              onNext={() => command('right')}
            />
          </div>
        )}
        <div className={S.grid}>
          {STEPPERS.filter(([, prev, next]) => canCommand(listener, prev) && canCommand(listener, next)).map(([key, prev, next, field, prevKey, nextKey]) => (
            <div key={key} className={S.group}>
              <p className={S.label} aria-hidden="true">{t(`control.${key}`)}</p>
              <Stepper
                label={t(`control.${key}`)}
                value={valueText(state?.[field])}
                previousLabel={t(`control.${prevKey}`)}
                nextLabel={t(`control.${nextKey}`)}
                live={false}
                buttonProps={lockProps}
                onPrevious={() => command(prev)}
                onNext={() => command(next)}
              />
            </div>
          ))}
        </div>
        <p className={S.refusal} role="status">{refusalFor('steps')}</p>
      </div>
      {locked && (
        <p id={reasonId} className={S.reason}>{number ? t('control.otherText', { number }) : t('control.otherTextUnknown')}</p>
      )}
    </Card>
  );
}
