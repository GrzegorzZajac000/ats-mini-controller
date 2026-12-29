'use client';

import { Check, Circle, CircleCheck, Copy, Eye, Info, RefreshCw, TriangleAlert } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import Field from '@/ui/Field/Field';
import IconButton from '@/ui/IconButton/IconButton';
import Input from '@/ui/Input/Input';
import Select from '@/ui/Select/Select';
import Switch from '@/ui/Switch/Switch';
import LevelMeter from '../parts/LevelMeter';
import S from './ShareDialog.module.scss';

/**
 * The Share dialog's setup: readiness (a list that says every state in words), the password,
 * the control switch and the volume note.
 */
export default function SetupView({ setup, selectRef, onCopyPassword, copied = false, errorKey }) {
  const t = useTranslations('Bridge.dialog');
  const te = useTranslations('Bridge.entry.reason');
  const { radio, audio, password } = setup;
  const audioTitle = audio.warn && (audio.builtInOnly || audio.level.silent) ? t('audioMissing') : t('audio');
  const audioWarnings = [
    audio.builtInOnly && t('audioWarnBuiltIn'),
    audio.micLike && t('audioWarnMic'),
    audio.level.silent && t('audioWarnSilent'),
    audio.level.clipping && t('audioWarnClip'),
  ].filter(Boolean);
  const readyId = useId();
  const passwordId = useId();
  // Readiness comes from shareAvailability(): its reason names the failing row.
  const firmwareMeta = !radio.connected ? null : radio.reason ? te(radio.reason) : t('firmwareMeta', { name: radio.name });
  // The radio row fails only without a radio; the firmware row carries every other reason.
  const radioTitle = radio.connected ? t('radio') : t('radioMissing');
  // Not active or no inputs: nothing to pick yet, so the select offers an empty "Choose…".
  const selectValue = audio.blank ? '' : audio.inputId;

  return (
    <>
      <p className={S.muted}>{t('intro')}</p>
      <p className={S.muted}>{t('ipNote')}</p>
      {errorKey && <p className={S.error} role="alert"><TriangleAlert className={S.icon} aria-hidden="true" />{t(errorKey)}</p>}

      <section className={S.section} aria-labelledby={readyId}>
        <h3 id={readyId} className={S.sectionLabel}>{t('readyHeading')}</h3>
        <ul className={S.checklist}>
          <li className={S.check}>
            {radio.connected ? <CircleCheck className={S.ok} aria-hidden="true" /> : <TriangleAlert className={S.warn} aria-hidden="true" />}
            <div className={S.checkText}>
              <p className={S.checkTitle}>{radioTitle}</p>
              {/* Without a radio there is no firmware or transport to name, and no cable to advise on. */}
              {radio.connected && <p className={S.muted}>{t('radioMeta', { firmware: radio.version, transport: radio.transport === 'ble' ? 'ble' : 'usb' })}</p>}
              {radio.connected && radio.transport !== 'ble' && <p className={S.muted}>{t('radioUsbHint')}</p>}
            </div>
          </li>
          <li className={S.check}>
            {!radio.connected ? <Circle className={S.neutral} aria-hidden="true" /> : radio.ok ? <CircleCheck className={S.ok} aria-hidden="true" /> : <TriangleAlert className={S.warn} aria-hidden="true" />}
            <div className={S.checkText}>
              <p className={S.checkTitle}>{t('firmware')}</p>
              {firmwareMeta && <p className={S.muted}>{firmwareMeta}</p>}
            </div>
          </li>
          <li className={S.check}>
            {audio.ok && !audio.warn ? <CircleCheck className={S.ok} aria-hidden="true" /> : <TriangleAlert className={S.warn} aria-hidden="true" />}
            <div className={S.checkText}>
              <p className={S.checkTitle}>{audioTitle}</p>
              <p className={S.muted}>{audioWarnings.length ? audioWarnings.join(' ') : t('audioMeta')}</p>
              {audio.micError && <p className={S.error} role="alert"><TriangleAlert className={S.icon} aria-hidden="true" />{audio.micError}</p>}
              <Field label={t('audioSelect')} labelHidden>
                {p => (
                  <Select {...p} ref={selectRef} value={selectValue} onChange={e => audio.select(e.target.value)}>
                    {audio.blank && <option value="">{t('audioChoose')}</option>}
                    {!audio.blank && audio.inputs.length === 0 && <option value={audio.inputId}>{t('audioNone')}</option>}
                    {audio.inputs.map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || t('audioFallback', { n: i + 1 })}</option>)}
                  </Select>
                )}
              </Field>
              <LevelMeter db={audio.level.db} warn={audio.level.silent || audio.level.clipping} />
              {(audio.builtInOnly || audio.micLike || audio.level.silent) && <p className={S.muted}>{t('audioHardware')}</p>}
            </div>
          </li>
        </ul>
      </section>

      <section className={S.section} aria-labelledby={passwordId}>
        <div className={S.labelRow}>
          <h3 id={passwordId} className={S.sectionLabel}>{password.mode === 'generated' ? t('passwordGenerated') : t('passwordOwn')}</h3>
          <Button variant="ghost" size="sm" onClick={password.mode === 'generated' ? password.useOwn : password.useGenerated}>
            {password.mode === 'generated' ? t('useOwn') : t('generateInstead')}
          </Button>
        </div>
        {password.mode === 'generated' ? (
          <>
            <div className={S.generated}>
              {/* data-testid: the e2e suite reads the password a guest types. */}
              <span className={S.plain} data-testid="bridge-password">{password.generated}</span>
              <IconButton icon={copied ? Check : Copy} label={t('copyPassword')} onClick={() => onCopyPassword(password.generated)} />
              <IconButton icon={RefreshCw} label={t('newPassword')} onClick={password.regenerate} />
            </div>
            <p className={S.muted}>{t('passwordHint')}</p>
          </>
        ) : (
          <OwnPassword password={password} />
        )}
      </section>

      <Switch label={t('control')} description={t('controlHint')} checked={setup.control} onChange={setup.setControl} />

      <p className={S.note}><Info className={S.icon} aria-hidden="true" />{t('note')}</p>
    </>
  );
}

function OwnPassword({ password }) {
  const t = useTranslations('Bridge.dialog');
  const [shown, setShown] = useState(false);
  const error = password.error ? t(`error.${password.error.reason}`) : undefined;
  return (
    <Field label={t('passwordOwn')} labelHidden hint={t('ownHint')} error={error}>
      {p => (
        <Input
          {...p}
          type={shown ? 'text' : 'password'}
          value={password.own}
          onChange={e => password.setOwn(e.target.value)}
          onBlur={password.check}
          autoComplete="new-password"
          spellCheck={false}
          end={<IconButton icon={Eye} label={t('showPassword')} pressed={shown} size="sm" onClick={() => setShown(v => !v)} />}
        />
      )}
    </Field>
  );
}
