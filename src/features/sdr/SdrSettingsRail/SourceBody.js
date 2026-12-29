'use client';

import { useState } from 'react';
import { File, Power, Usb } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { SDR_STATUS } from '@/sdr/SdrService';
import { DECIMATION_OPTIONS } from '@/sdr/tuning';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import Input from '@/ui/Input/Input';
import Select from '@/ui/Select/Select';
import Slider from '@/ui/Slider/Slider';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useSettingGuard } from '../settingFailure';
import { useSdrCapabilities } from '../useSdrCapabilities';
import BiasTDialog from './BiasTDialog';
import CalibrateDialog from './CalibrateDialog';
import DeviceInfoDialog from './DeviceInfoDialog';
import TunerFilterDialog from './TunerFilterDialog';
import { RailChoice, RailGroup, RailHelp, RailLink, RailReadout, RailRow, RailSlider, RailSwitch } from './RailRow';
import R from './RailRow.module.scss';
import { useSdrFormat } from '../useSdrFormat';
import { fileFacts, isFileCaps } from '../sdrFile';
import S from './SourceBody.module.scss';

// V4 notch bands, MHz (the V4 switches its FM+DAB notch itself, on
// outside 85–112 and 172–242 MHz). Display only — the app never writes it.
const NOTCH_OFF_BANDS = [[85, 112], [172, 242]];

/** Text input that commits a number on blur/Enter and reverts on Escape. */
function CommittedNumber({ value, format, parse, clamp, onCommit, ...rest }) {
  const [text, setText] = useState(null);
  const commit = () => {
    if (text === null) return;
    const parsed = parse(text);
    if (parsed !== null) onCommit(clamp(parsed));
    setText(null);
  };
  return (
    <Input
      value={text ?? format(value)}
      onChange={event => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={event => {
        if (event.key === 'Enter') commit();
        else if (event.key === 'Escape' && text !== null) {
          // The revert is this Escape's whole job: not the overlay's too.
          event.preventDefault();
          setText(null);
        }
      }}
      inputMode="decimal"
      autoComplete="off"
      spellCheck={false}
      {...rest}
    />
  );
}

const parseDecimal = text => {
  const parsed = Number.parseFloat(String(text).replace('−', '-').replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
};

const clampPpm = v => Math.max(-1000, Math.min(1000, Math.round(v * 10) / 10));
const clampConvMhz = v => Math.max(-2000, Math.min(2000, Math.round(v * 1000) / 1000));

// The stored table's verdicts the hint names (SdrService tunerFilter.reason).
const NOT_ACCEPTED = ['tuner', 'fingerprint', 'calibration', 'version', 'invalid'];

// The one line that says why the stick-only tools wait (no stick, or lost).
const NEEDS_STICK_ID = 'sdr-source-needs-stick';

// The fields show the page's decimal sign (de "+1,5", "−28,800"); parseDecimal
// reads a comma and a point alike.
const formatPpm = (v, fmt) => `${v < 0 ? '−' : v > 0 ? '+' : ''}${fmt.number(Math.abs(v), 0, 1)}`;
const formatConvMhz = (v, fmt) => `${v < 0 ? '−' : ''}${fmt.number(Math.abs(v), 3)}`;
// A recording's centre, MHz to the Hz: three decimals, more only where it has them.
const formatCentreMhz = (hz, fmt) => fmt.number(hz / 1e6, 3, 6);
const MAX_FILE_CENTRE_MHZ = 2000;
const clampCentreMhz = v => Math.max(0, Math.round(v * 1e6) / 1e6);

/**
 * The Source section of a file session: "Connection · File",
 * the recording's name and facts as a list of label and value (1.3.1), its
 * centre frequency as a field (a guessed one says so: the file name holds
 * the active VFO's frequency, not the centre), the note that nothing of
 * the session is kept, and "Close the file". The stick's rows (rate,
 * decimation, gain, tuner, HF, bias-T, converter) have nothing to act on;
 * the IQ clean-up switches stay with the caller (they work on a file too).
 * Closing goes through disconnect(): the workspace then gives way to the
 * connect card, which takes the focus (the plain Disconnect's rule).
 */
function FileSource({ deviceInfo, service, t, fmt }) {
  const file = deviceInfo?.file ?? null;
  const facts = fileFacts(file, { t, fmt });
  return (
    <RailGroup caption={t('file.group')}>
      <RailReadout id="sdr-source-connection" label={t('mode.label')} value={t('mode.file')} />
      <div className={S.device}>
        <div className={S.deviceRow}>
          <File className={S.deviceIcon} aria-hidden="true" />
          <p className={S.deviceTexts}>
            <span className={S.deviceName}>{deviceInfo?.label}</span>
          </p>
        </div>
      </div>
      <dl className={S.facts}>
        {facts.map(fact => (
          <div key={fact.id} className={S.fact}>
            <dt className={S.factLabel}>{fact.label}</dt>
            <dd className={S.factValue}>{fact.value}</dd>
          </div>
        ))}
      </dl>
      {file && (
        <RailRow
          id="sdr-file-centre"
          label={t('file.centre.label')}
          tipName={t('file.centre.tipName')}
          tip={t('file.centre.tip')}
          state={file.centreApprox ? t('file.centre.approx') : null}
        >
          {({ id, describedBy }) => (
            <CommittedNumber
              id={id}
              value={file.centreHz}
              format={hz => formatCentreMhz(hz, fmt)}
              parse={text => {
                const mhz = parseDecimal(text);
                // The open dialog's rule: 0 < centre ≤ 2 GHz, the
                // frequency field's ceiling; anything else keeps the value.
                return mhz === null || mhz <= 0 || mhz > MAX_FILE_CENTRE_MHZ ? null : mhz;
              }}
              clamp={clampCentreMhz}
              onCommit={mhz => service.setFileCentre(Math.round(mhz * 1e6))}
              aria-describedby={describedBy}
              end={<span className={S.unit}>{t('file.centre.unit')}</span>}
            />
          )}
        </RailRow>
      )}
      <RailHelp>{t('file.notSaved')}</RailHelp>
      <div className={S.fileActions}>
        <Button variant="secondary" size="sm" icon={Power} onClick={() => service.disconnect()}>
          {t('file.close')}
        </Button>
      </div>
    </RailGroup>
  );
}

/**
 * The Source section body
 * on the rail's grid (RailRow.js): the connection and the
 * device; the capture (sample rate, decimation, gain with its advanced
 * stages, the RTL AGC); the tuner (correction, tuner bandwidth, HF path,
 * offset tuning, bias-T, converter offset, the V4's read-only notch); the IQ
 * clean-up switches. Every explanation sits in its row's (i) tip; the
 * visible lines under the controls say only what the user must know now,
 * and the tools (Test USB, Calibrate, Measure tuner filter) are inline links
 * at their ends. Rows the receiver lacks are gated on its capabilities
 * (useSdrCapabilities), not on the stick's name. Every control
 * binds straight to SdrService.
 */
export default function SourceBody() {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrSource');
  const { deviceInfo, service, settings, status } = useSdr();
  const caps = useSdrCapabilities();
  const { toast: { showToast } } = useDeviceControlContext();
  // Every write the stick may refuse: one polite toast, the control back on
  // the value the service holds (settingFailure.js).
  const guard = useSettingGuard();
  const [stagesOpen, setStagesOpen] = useState(false);
  const [biasTConfirm, setBiasTConfirm] = useState(false);
  const [calibrateOpen, setCalibrateOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);

  const fileSession = isFileCaps(caps);
  const canTest = status === SDR_STATUS.RUNNING && service.getRadio() != null;
  // "Measure tuner filter" owns the stick: the whole section waits.
  const measuring = settings.exclusive != null;

  const flipBiasT = async value => {
    // A refused flip (forced stick, GPIO failure) toasts — never silent.
    const ok = !value
      ? await service.setBiasT(false)
      : settings.biasTConfirmed
        ? await service.setBiasT(true)
        : null;
    if (value && ok === null) setBiasTConfirm(true);
    else if (ok === false) showToast(t('biasT.error'), 'warning');
  };
  const confirmBiasT = async dontAsk => {
    setBiasTConfirm(false);
    if (dontAsk) service.setBiasTConfirmed();
    if (!await service.setBiasT(true)) showToast(t('biasT.error'), 'warning');
  };

  const basicMode = deviceInfo?.basicMode ?? false;
  const tuner = deviceInfo?.tuner ?? caps.chip ?? null;
  const fullName = deviceInfo?.label?.match(/^RTL-SDR/i)
    ? deviceInfo.label
    : `RTL-SDR ${deviceInfo?.label ?? ''}`.trim();
  const subParts = [tuner ?? t('device.unknownTuner')];
  if (caps.tcxo) subParts.push('TCXO');
  if (deviceInfo?.serialNumber) subParts.push(`SN ${deviceInfo.serialNumber}`);

  const gainManual = settings.gainMode === 'manual';
  const manualGain = caps.gain.manual && 'minDb' in caps.gain.manual ? caps.gain.manual : null;
  const stages = caps.gain.stages;
  const notchOn = !NOTCH_OFF_BANDS.some(([lo, hi]) => {
    const mhz = settings.captureCenterHz / 1e6;
    return mhz >= lo && mhz <= hi;
  });
  // Offset tuning exists only on E4000/FC tuners, which the engine does not
  // support yet: hidden everywhere it would do nothing.
  const offsetCapable = /E4000|FC001[23]/i.test(tuner ?? '');

  // A mode the receiver does not offer (a V4 stored on direct sampling) shows
  // as Auto, which is what the service runs it as.
  const hfOptions = caps.hf?.options ?? [];
  const hfValue = hfOptions.includes(settings.hfMode) ? settings.hfMode : (hfOptions.includes('auto') ? 'auto' : hfOptions[0]);
  // A receiver with no HF path yet (a Blog V4L, basic support): the row
  // stays, focusable, aria-disabled with the reason (never native disabled).
  const hfUnavailable = caps.hf?.unavailable ?? null;
  const biasTForced = caps.biasT?.forced ?? null;

  // Tuner bandwidth (the clean-room R8xx IF filter): the options the
  // stored measurement allows at this rate, the selected one always among
  // them, and a state line saying what the tuner does with the choice.
  const bwOptions = settings.tunerBandwidthOptions
    ?? (caps.bandwidth?.optionsHz ?? []).map(hz => ({
      hz,
      enabled: hz === 0 || hz === settings.tunerBandwidth,
      effectiveWidthHz: null,
      reason: hz === 0 ? null : 'measure',
    }));
  // A width that is not offered says why in its own label (a native
  // option cannot carry a description); the selected one shows the width
  // it actually gets whenever that is known.
  const bwLabel = ({ hz, enabled, effectiveWidthHz, reason }) => {
    if (hz === 0) return t('tunerBw.auto');
    const nominal = fmt.compactHz(hz);
    const selected = hz === settings.tunerBandwidth;
    const effective = Number.isFinite(effectiveWidthHz)
      && (selected || (enabled && Math.abs(effectiveWidthHz - hz) > Math.max(100_000, 0.1 * hz)));
    if (effective) return t('tunerBw.optionEffective', { nominal, effective: fmt.compactHz(effectiveWidthHz) });
    if (reason === 'measure') return t('tunerBw.optionMeasureFirst', { width: nominal });
    if (reason === 'stick') return t('tunerBw.optionUnavailable', { width: nominal });
    if (reason === 'rate') return t('tunerBw.optionRateUnavailable', { width: nominal });
    return nominal;
  };
  // Widths the measured filter cannot give here are not offered: said once,
  // in the state line (each such option also says why in its label).
  const someUnavailable = bwOptions.some(o => o.reason === 'stick' || o.reason === 'rate');
  // The measure link stays focusable when it cannot act (the dialog's
  // close returns focus to it, also mid-run), with the reason visible.
  const measureBlocked = measuring || !canTest;
  const measureReasonId = measuring ? 'sdr-measuring-note' : !canTest ? NEEDS_STICK_ID : undefined;
  const filter = settings.tunerFilter ?? { measured: false, accepted: false, reason: 'none' };
  const bwState = settings.tunerBandwidthState ?? null;
  const selectedBw = bwOptions.find(o => o.hz === settings.tunerBandwidth) ?? null;
  let bwHint = null;
  if (!filter.measured) {
    bwHint = t('tunerBw.notMeasured');
  } else if (!filter.accepted && NOT_ACCEPTED.includes(filter.reason)) {
    bwHint = t(`tunerBw.notAccepted.${filter.reason}`);
  } else if (bwState) {
    const width = bwState.passband ? fmt.compactHz(bwState.passband.widthHz) : null;
    if (bwState.mode === 'auto' && width) bwHint = t('tunerBw.autoMeasured', { width });
    else if (bwState.mode === 'manual' && width) {
      bwHint = bwState.reason === 'clamped' ? t('tunerBw.clamped', { width }) : t('tunerBw.manualMeasured', { width });
    } else bwHint = settings.tunerBandwidth > 0 ? t('tunerBw.noFit') : t('tunerBw.autoDefault');
    if (bwState.warnings?.includes('lo-limit')) bwHint = `${bwHint} ${t('tunerBw.loLimit')}`;
  } else {
    // Not connected: what the stored measurement gives at this rate.
    const width = selectedBw?.effectiveWidthHz ? fmt.compactHz(selectedBw.effectiveWidthHz) : null;
    if (settings.tunerBandwidth === 0) bwHint = width ? t('tunerBw.autoMeasured', { width }) : t('tunerBw.autoDefault');
    else bwHint = width ? t('tunerBw.manualMeasured', { width }) : t('tunerBw.noFit');
  }

  // The tuner bandwidth row sits outside the disabled fieldsets (its
  // measure link must stay focusable during a run, see below), so it lives
  // between two of them inside the Tuner group.
  const tunerBandwidthRow = caps.bandwidth && (
    <RailRow
      id="sdr-tuner-bw"
      label={t('tunerBw.label')}
      tip={t('tunerBw.needsMeasure')}
      state={basicMode ? null : (
        <>
          <span id="sdr-tuner-bw-hint">{bwHint}</span>
          {someUnavailable && <span id="sdr-tuner-bw-unavailable"> {t('tunerBw.someUnavailable')}</span>}
        </>
      )}
      action={!basicMode && caps.tools.tunerFilter && (
        <RailLink
          onClick={() => setFilterOpen(true)}
          unavailable={measureBlocked}
          describedBy={measureReasonId}
        >
          {t('tunerBw.measure')}
        </RailLink>
      )}
    >
      {({ id, describedBy }) => (
        <Select
          id={id}
          value={settings.tunerBandwidth}
          onChange={event => guard('tunerBw', () => service.setTunerBandwidth(Number(event.target.value)))}
          disabled={basicMode || measuring}
          // The tip and the state (its hint and the "not offered" sentence,
          // each once), never the measure link's own reason.
          aria-describedby={basicMode ? undefined : describedBy}
        >
          {bwOptions.map(option => (
            <option key={option.hz} value={option.hz} disabled={!option.enabled}>{bwLabel(option)}</option>
          ))}
        </Select>
      )}
    </RailRow>
  );

  // The IQ clean-up switches work on a recording as on a stick.
  const signalGroup = (
    <fieldset disabled={measuring} aria-describedby={measuring ? 'sdr-measuring-note' : undefined} className={S.fieldset}>
      <RailGroup caption={t('group.signal')}>
        <RailSwitch id="sdr-dc" label={t('dc')} tip={t('dcTip')} checked={settings.dcRemove} onChange={value => service.setDcRemove(value)} />
        <RailSwitch id="sdr-iq" label={t('iq')} tip={t('iqTip')} checked={settings.iqCorrect} onChange={value => service.setIqCorrect(value)} />
        <RailSwitch id="sdr-swap" label={t('swap')} tip={t('swapTip')} checked={settings.swapIQ} onChange={value => service.setSwapIQ(value)} />
      </RailGroup>
    </fieldset>
  );

  if (fileSession) {
    return (
      <div className={S.body}>
        <FileSource deviceInfo={deviceInfo} service={service} t={t} fmt={fmt} />
        {signalGroup}
      </div>
    );
  }

  return (
    <div className={S.body}>
      {measuring && (
        <RailHelp id="sdr-measuring-note" className={S.measuring}>{t('tunerBw.measuringNote')}</RailHelp>
      )}
      {/* The three stick-only tools (Device info, Test USB, Measure tuner
          filter) stay focusable without a live stick (a stick lost under the
          user's focus must not drop it on <body>): aria-disabled, all three
          described by this one visible line, said once at the top. */}
      {!canTest && <RailHelp id={NEEDS_STICK_ID}>{t('device.needsStick')}</RailHelp>}
      <RailGroup caption={t('group.device')}>
        {/* The one source until the IQ file returns: a readout,
            no switch. No network source (rtl_tcp, SpyServer):
            decided 2026-10-14. */}
        <RailReadout id="sdr-source-connection" label={t('mode.label')} value={t('mode.usb')} />
        <div className={S.device}>
          <div className={S.deviceRow}>
            <Usb className={S.deviceIcon} aria-hidden="true" />
            <p className={S.deviceTexts}>
              <span className={S.deviceName}>{fullName}</span>
              <span className={S.deviceSub}>{subParts.join(' · ')}</span>
            </p>
            {/* No Device info button here: the name was said
                three times over; Radio tools and the chip menu open it. */}
          </div>
        </div>
      </RailGroup>

      {/* Disabled fieldsets disable every control inside at once, and say
          why (the note above). The dialogs stay outside them (a disabled
          fieldset would disable their buttons too), and so does the tuner
          bandwidth row: its measure link is the dialog's trigger, which
          must stay focusable while a run is on. */}
      <fieldset disabled={measuring} aria-describedby={measuring ? 'sdr-measuring-note' : undefined} className={S.fieldset}>
        <RailGroup caption={t('group.capture')}>
          <RailRow
            id="sdr-sample-rate"
            label={t('sampleRate.label')}
            // What the rate is, then this stick's own limit where it has one.
            tip={caps.unstableAboveHz != null
              ? `${t('sampleRate.tip')} ${t('sampleRate.note', { max: fmt.rate(caps.unstableAboveHz) })}`
              : t('sampleRate.tip')}
            action={caps.tools.usbTest && (
              <RailLink
                onClick={() => setInfoOpen(true)}
                unavailable={!canTest}
                describedBy={!canTest ? NEEDS_STICK_ID : undefined}
              >
                {t('sampleRate.testUsb')}
              </RailLink>
            )}
          >
            {({ id, describedBy }) => (
              <Select
                id={id}
                value={settings.sampleRate}
                aria-describedby={describedBy}
                onChange={event => guard('sampleRate', () => service.setSampleRate(Number(event.target.value)))}
              >
                {caps.sampleRates.map(rate => (
                  <option key={rate} value={rate}>{fmt.rate(rate)}</option>
                ))}
              </Select>
            )}
          </RailRow>

          <RailRow id="sdr-decimation" label={t('decimation.label')} tip={t('decimation.tip')}>
            {({ id, describedBy }) => (
              <Select
                id={id}
                value={settings.decimation}
                aria-describedby={describedBy}
                onChange={event => guard('decimation', () => service.setDecimation(Number(event.target.value)))}
              >
                {DECIMATION_OPTIONS.map(factor => (
                  <option key={factor} value={factor}>{factor === 1 ? t('decimation.off') : factor}</option>
                ))}
              </Select>
            )}
          </RailRow>

          {(caps.gain.auto || manualGain) && (
            <div className={S.gain}>
              <RailChoice
                id="sdr-gain"
                label={t('gain.label')}
                tip={t('gain.tip')}
                options={[
                  ...(caps.gain.auto ? [{ value: 'auto', label: t('gain.auto') }] : []),
                  ...(manualGain ? [{ value: 'manual', label: t('gain.manual') }] : []),
                ]}
                value={settings.gainMode}
                onChange={mode => guard('gain', () => service.setGainMode(mode))}
                ariaDisabled={basicMode}
              />
              {gainManual && manualGain && !basicMode && (
                <>
                  <p className={S.gainValue} aria-hidden="true">{fmt.number(settings.gain, 1)} dB</p>
                  <Slider
                    label={t('gain.label')}
                    labelledOutside
                    min={manualGain.minDb}
                    max={manualGain.maxDb}
                    step={manualGain.stepDb}
                    value={settings.gain}
                    onChange={value => guard('gain', () => service.setGain(Math.round(value * 10) / 10))}
                    valueText={`${fmt.number(settings.gain, 1)} dB`}
                    // Named by the visible "Gain" over the mode choice.
                    rangeProps={{ 'aria-labelledby': 'sdr-gain-label' }}
                  />
                  <p className={S.minmax} aria-hidden="true">
                    <span>{manualGain.minDb}</span>
                    <span>{fmt.number(manualGain.maxDb, 1)} dB</span>
                  </p>
                  {stages.length > 0 && (
                    // The stages are a set-and-forget expert tool:
                    // a button with their values, the sliders in
                    // a modal dialog.
                    <RailRow
                      id="sdr-advanced-gain"
                      label={t('advanced.title')}
                      layout="beside"
                      kind="group"
                      // A value readout, not prose: the rail's prose budget
                      // leaves it out.
                      state={(
                        <span data-rail-readout="">
                          {stages.map(stage => `${t(stage.labelKey)} ${settings.stageGain?.[stage.id] ?? ''}`).join(' · ')}
                        </span>
                      )}
                    >
                      {({ labelId, describedBy }) => (
                        <Button
                          variant="secondary"
                          size="sm"
                          aria-haspopup="dialog"
                          aria-describedby={`${labelId} ${describedBy}`}
                          onClick={() => setStagesOpen(true)}
                        >
                          {t('advanced.open')}
                        </Button>
                      )}
                    </RailRow>
                  )}
                </>
              )}
            </div>
          )}

          {caps.digitalAgc && (
            <RailSwitch
              id="sdr-rtl-agc"
              label={t('rtlAgc.label')}
              tip={t('rtlAgc.hint')}
              checked={settings.rtlAgc}
              onChange={value => guard('rtlAgc', () => service.setRtlAgc(value))}
            />
          )}
        </RailGroup>
      </fieldset>

      <RailGroup caption={t('group.tuner')}>
        {caps.ppm && (
          <fieldset disabled={measuring} aria-describedby={measuring ? 'sdr-measuring-note' : undefined} className={S.fieldset}>
            <RailRow
              id="sdr-correction"
              label={t('correction.label')}
              layout="beside"
              tip={caps.tcxo ? `${t('correction.tip')} ${t('correction.tcxoNote')}` : t('correction.tip')}
              action={caps.tools.calibrate && (
                <RailLink onClick={() => setCalibrateOpen(true)}>{t('correction.calibrate')}</RailLink>
              )}
            >
              {({ id, describedBy }) => (
                <CommittedNumber
                  id={id}
                  value={settings.ppm}
                  format={v => formatPpm(v, fmt)}
                  parse={parseDecimal}
                  clamp={clampPpm}
                  onCommit={value => guard('correction', () => service.setPpm(value))}
                  aria-describedby={describedBy}
                  end={<span className={S.unit}>{t('correction.unit')}</span>}
                  className={R.compact}
                />
              )}
            </RailRow>
          </fieldset>
        )}

        {tunerBandwidthRow}

        <fieldset disabled={measuring} aria-describedby={measuring ? 'sdr-measuring-note' : undefined} className={S.fieldset}>
          {caps.hf && (
            <RailRow id="sdr-hf" label={t('hf.label')} tip={t('hf.hint')} state={hfUnavailable ? t(`hf.unavailable.${hfUnavailable}`) : null}>
              {({ id, describedBy }) => (
                <Select
                  id={id}
                  value={hfValue}
                  aria-describedby={describedBy}
                  aria-disabled={hfUnavailable ? true : undefined}
                  onChange={event => {
                    if (hfUnavailable) return;
                    // A path that cannot reach the centre moves the capture; the
                    // workspace announces where (sdrHfRecentred). A refused switch
                    // (the stick said no) is said here, politely and once while
                    // it repeats (arrow keys on the select ask at every press).
                    const mode = event.target.value;
                    guard('hf', () => service.setHfMode(mode), t('hf.error'));
                  }}
                  disabled={basicMode}
                >
                  {hfOptions.map(mode => (
                    <option key={mode} value={mode}>
                      {mode === 'auto' && caps.hf.upconverterHz ? t('hf.autoV4') : t(`hf.${mode}`)}
                    </option>
                  ))}
                </Select>
              )}
            </RailRow>
          )}

          {/* Only where the tuner has it (E4000, FC0012/13), which the engine
              does not drive yet: on every supported tuner it is hidden, not a
              dead switch. */}
          {offsetCapable && (
            <RailSwitch
              id="sdr-offset-tuning"
              label={t('offset.label')}
              checked={settings.offsetTuning}
              onChange={value => service.setOffsetTuning(value)}
            />
          )}

          {caps.biasT && (
            <RailSwitch
              id="sdr-bias-t"
              label={biasTForced ? (
                <>{t('biasT.label')} <Badge tone="support">{t('biasT.hardwiredBadge')}</Badge></>
              ) : t('biasT.label')}
              tipName={t('biasT.label')}
              tip={biasTForced ? null : t('biasT.note')}
              state={biasTForced ? t('biasT.hardwired', { product: deviceInfo?.label ?? caps.label }) : null}
              checked={biasTForced ? true : settings.biasT}
              onChange={biasTForced ? () => {} : flipBiasT}
              ariaDisabled={Boolean(biasTForced)}
            />
          )}

          <RailRow id="sdr-converter" label={t('converter.label')} tip={t('converter.hint')}>
            {({ id, describedBy }) => (
              <CommittedNumber
                id={id}
                value={settings.converterOffsetMhz}
                format={v => formatConvMhz(v, fmt)}
                parse={parseDecimal}
                clamp={clampConvMhz}
                onCommit={value => guard('converter', () => service.setConverterOffset(value))}
                aria-describedby={describedBy}
                end={<span className={S.unit}>{t('converter.unit')}</span>}
              />
            )}
          </RailRow>

          {/* The notch filters are the Blog V4's (they ride with its
              upconverter); a V4L has a TCXO and no notch. */}
          {caps.tcxo && Boolean(caps.hf?.upconverterHz) && (
            <RailSwitch
              id="sdr-notch"
              label={t('notch.label')}
              tip={t('notch.note')}
              state={t('notch.state')}
              checked={notchOn}
              onChange={() => {}}
              ariaDisabled
            />
          )}
        </fieldset>
      </RailGroup>

      {signalGroup}
      <CalibrateDialog open={calibrateOpen} onClose={() => setCalibrateOpen(false)} />
      <BiasTDialog open={biasTConfirm} onClose={() => setBiasTConfirm(false)} onConfirm={confirmBiasT} />
      {infoOpen && <DeviceInfoDialog open onClose={() => setInfoOpen(false)} />}
      {stagesOpen && (
      <Dialog open onClose={() => setStagesOpen(false)} title={t('advanced.stages')} size="sm">
        <div className={S.stages}>
          {stages.map(stage => (
            <RailSlider
              key={stage.id}
              id={`sdr-stage-${stage.id}`}
              label={t(stage.labelKey)}
              tip={t(`${stage.labelKey}Tip`)}
              min={stage.min}
              max={stage.max}
              step={stage.step}
              value={settings.stageGain?.[stage.id] ?? stage.min}
              onChange={value => guard('gain', () => service.setStageGain(stage.id, value))}
              valueText={String(settings.stageGain?.[stage.id] ?? stage.min)}
            />
          ))}
        </div>
      </Dialog>
      )}
      {filterOpen && <TunerFilterDialog open onClose={() => setFilterOpen(false)} />}
    </div>
  );
}
