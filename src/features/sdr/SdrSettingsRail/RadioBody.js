'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, Plus, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  AGC_DECAY_OPTIONS_MS,
  AGC_HANG_OPTIONS_MS,
  AGC_PRESET_IDS,
  AGC_THRESHOLD_MAX_DBFS,
  AGC_THRESHOLD_MIN_DBFS,
  CTCSS_TONES,
  DEEMPHASIS_OPTIONS_US,
  DEVIATION_OPTIONS_KHZ,
  FILTER_SHAPES,
  MAX_MANUAL_NOTCHES,
  NR_PROFILES,
  RAW_OUTPUTS,
  RDS_REGIONS,
  TAIL_OPTIONS_MS,
  TUNING_MODES,
  VFO_MODE_LABELS,
} from '@/sdr/tuning';
import { MODE_STAGES as MODE_ROWS } from '@/sdr/vfo/modeStages';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import IconButton from '@/ui/IconButton/IconButton';
import Input from '@/ui/Input/Input';
import Select from '@/ui/Select/Select';
import cx from '@/ui/cx';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useLevelsWhileShown } from '../surfaceShown';
import { RailChoice, RailGroup, RailRow, RailHelp, RailSlider, RailSwitch } from './RailRow';
import R from './RailRow.module.scss';
import { useFileSession } from '../sdrFile';
import { useSdrFormat } from '../useSdrFormat';
import S from './RadioBody.module.scss';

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

// What the active mode uses: the table the channel runs its
// stages by (src/sdr/vfo/modeStages.js), so a row is shown exactly where its
// stage is live. A control the mode ignores is hidden, not greyed out:
// it would only be a setting that does nothing. The keys
// are the section's mode-dependent rows, in its order; the hidden line
// counts the ones a mode leaves out. Snap, tuning, open on and tail are in
// every mode, so they are not in the count.
/** Which mode-dependent rows `mode` shows, and how many it hides. */
function radioRowsFor(mode) {
  const shows = Object.fromEntries(Object.entries(MODE_ROWS).map(([key, rule]) => [key, rule(mode)]));
  const hidden = Object.values(shows).filter(shown => !shown).length;
  return { shows, hidden };
}

// The caption of the mode's own group (de-emphasis, deviation, stereo, RDS,
// CW pitch or RAW output).
function modeGroupKey(mode) {
  if (mode === 'nfm') return 'fm';
  if (mode === 'wfm') return 'wfm';
  if (MODE_ROWS.cw(mode)) return 'cw';
  if (MODE_ROWS.raw(mode)) return 'raw';
  return null;
}

const parseDecimal = text => {
  const parsed = Number.parseFloat(String(text).replace('−', '-').replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
};

// 2.5 → "2.5", 5 → "5".
const formatKhz = (khz, fmt) => fmt.number(khz, 0, 2);

const formatSignedInt = v => `${v < 0 ? '−' : ''}${Math.abs(Math.round(v))}`;

const formatTail = (t, ms) => {
  if (ms === 0) return t('off');
  if (ms >= 1000) return t('s', { v: ms / 1000 });
  return t('ms', { v: ms });
};

// The caption a vanished control's focus goes to (tabIndex −1).
const CAPTION_ID = 'sdr-radio-caption';

/**
 * Focus never falls to <body> when a mode change takes away the control
 * that held it (WCAG 2.4.3). The mode changes elsewhere (the VFO bar's Mode
 * select, ⌘K, a preset): if focus was on a row of this section that is gone
 * now and nothing else took it, it goes to the section's caption. Focus on
 * the control that changed the mode stays there (it did not vanish).
 */
function useFocusRescue(bodyRef, mode) {
  const lastFocused = useRef(null);
  useLayoutEffect(() => {
    const prev = lastFocused.current;
    const active = document.activeElement;
    if (prev && !prev.isConnected && (active === null || active === document.body)) {
      document.getElementById(CAPTION_ID)?.focus();
    }
  }, [mode]);
  return {
    onFocus: event => { lastFocused.current = event.target; },
    // Leaving for another element of the page: nothing to rescue.
    onBlur: event => {
      if (event.relatedTarget && !bodyRef.current?.contains(event.relatedTarget)) lastFocused.current = null;
    },
  };
}

/**
 * A deleted notch takes its row, and its delete button, with it: focus goes
 * to the delete of the row that slid into its place, else the row before,
 * else Add (WCAG 2.4.3; never <body>). `removed(i)` is called with the
 * row's index just before the service drops it; the move happens once the
 * shorter list is drawn.
 */
function useNotchDeleteFocus(bodyRef, count) {
  const pending = useRef(null);
  useLayoutEffect(() => {
    const want = pending.current;
    if (want === null) return;
    pending.current = null;
    // Some other change of the list (an Add, another VFO): not ours.
    if (count !== want.count) return;
    const { index } = want;
    const body = bodyRef.current;
    if (!body) return;
    const deletes = body.querySelectorAll('[data-sdr-notch-delete]');
    const next = deletes[Math.min(index, deletes.length - 1)] ?? body.querySelector('[data-sdr-notch-add]');
    next?.focus();
  }, [bodyRef, count]);
  return { removed: index => { pending.current = { index, count: count - 1 }; } };
}

/**
 * Stereo in WFM, with the pilot's lock as its state line. Its own
 * component: the lock rides the 10 Hz levels (read only while the rail
 * shows, surfaceShown.js), and only this row needs them.
 */
function StereoRow({ vfo, service, t }) {
  const levels = useLevelsWhileShown();
  const locked = vfo.stereo && levels[vfo.id]?.stereo === true;
  return (
    <RailSwitch
      id="sdr-radio-stereo"
      label={t('stereo.label')}
      tip={t('stereo.note')}
      state={locked ? t('stereo.locked') : null}
      checked={vfo.stereo}
      onChange={value => service.setVfoStereo(vfo.id, value)}
    />
  );
}

/**
 * The Radio section body on the rail's grid: the demodulator's details for the active VFO's mode, in four
 * groups. Demodulator (filter shape, passband shift, snap, tuning),
 * Squelch (open on, tail and, in NFM, the CTCSS tone and the high-pass that
 * hides it), AGC and noise, and the mode's own (FM, Broadcast FM, CW, RAW).
 * Only what the mode uses is there, and the last line says how many rows
 * other modes have. The mode, the bandwidth, the step and the squelch
 * threshold are the VFO bar's: the rail does not repeat them.
 * Explanations sit in the rows' tips. Every control binds straight to
 * the active VFO in SdrService; idle, values persist and apply on connect.
 */
export default function RadioBody() {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrRadio');
  const { activeVfo: vfo, service } = useSdr();
  const [customOpen, setCustomOpen] = useState(false);
  const [notchesOpen, setNotchesOpen] = useState(false);
  const bodyRef = useRef(null);
  const { mode } = vfo;
  // A recording has one centre: nothing follows a tune, so the tuning mode
  // means nothing there and its row is not shown.
  const fileSession = useFileSession();
  const focus = useFocusRescue(bodyRef, `${mode}:${fileSession}`);
  const notchFocus = useNotchDeleteFocus(bodyRef, vfo.manualNotches?.length ?? 0);

  const id = vfo.id;
  const label = VFO_MODE_LABELS[mode] ?? mode;
  const { shows, hidden } = radioRowsFor(mode);
  const notches = vfo.manualNotches ?? [];
  const notchesCapped = notches.length >= MAX_MANUAL_NOTCHES;
  const modeGroup = modeGroupKey(mode);

  return (
    <div ref={bodyRef} className={S.body} onFocus={focus.onFocus} onBlur={focus.onBlur}>
      <RailGroup caption={t('group.demod', { mode: label })} captionId={CAPTION_ID}>
        {shows.shape && (
          <RailChoice
            id="sdr-radio-shape"
            label={t('shape.label')}
            tip={t('shape.tip')}
            options={FILTER_SHAPES.map(shape => ({ value: shape, label: t(`shape.${shape}`) }))}
            value={vfo.filterShape}
            onChange={shape => service.setVfoFilterShape(id, shape)}
          />
        )}
        {shows.passband && (
          <RailRow id="sdr-radio-passband" label={t('passband.label')} layout="beside" tip={t('passband.tip')}>
            {({ id: rowId, describedBy }) => (
              <CommittedNumber
                id={rowId}
                value={vfo.passbandHz}
                format={formatSignedInt}
                parse={parseDecimal}
                clamp={v => Math.max(-9500, Math.min(9500, Math.round(v)))}
                onCommit={value => service.setVfoPassbandHz(id, value)}
                aria-describedby={describedBy}
                end={<span className={S.unit}>{t('passband.unit')}</span>}
                className={R.compact}
              />
            )}
          </RailRow>
        )}
        <RailSwitch
          id="sdr-radio-snap"
          label={t('snap.label')}
          tip={t('snap.note')}
          checked={vfo.stepSnap}
          onChange={value => service.setVfoStepSnap(id, value)}
        />
        {!fileSession && <RailChoice
          id="sdr-radio-tuning"
          label={t('tuning.label')}
          tip={t('tuning.tip')}
          options={TUNING_MODES.map(tuning => ({ value: tuning, label: t(`tuning.${tuning}`) }))}
          value={vfo.tuningMode}
          onChange={tuning => service.setVfoTuningMode(id, tuning)}
        />}
      </RailGroup>

      <RailGroup caption={t('group.squelch')}>
        <RailChoice
          id="sdr-radio-openon"
          label={t('sql.openOn')}
          tip={t('sql.openOnTip')}
          options={[
            { value: 'level', label: t('sql.openLevel') },
            { value: 'snr', label: t('sql.openSnr') },
          ]}
          value={vfo.squelchOpenOn}
          onChange={openOn => service.setVfoSquelchOpenOn(id, openOn)}
        />
        <RailRow id="sdr-radio-tail" label={t('sql.tail')} tip={t('sql.tailTip')}>
          {({ id: rowId, describedBy }) => (
            <Select
              id={rowId}
              value={vfo.squelchTailMs}
              aria-describedby={describedBy}
              onChange={event => service.setVfoSquelchTailMs(id, Number(event.target.value))}
            >
              {TAIL_OPTIONS_MS.map(ms => (
                <option key={ms} value={ms}>{formatTail(t, ms)}</option>
              ))}
            </Select>
          )}
        </RailRow>
        {/* DCS codes come back with the decoders (Golay-coded data,
            not a tone detect); until then the list has no dead entry. */}
        {shows.ctcss && (
          <RailRow id="sdr-radio-ctcss" label={t('sql.ctcss')} tip={t('sql.ctcssTip')}>
            {({ id: rowId, describedBy }) => (
              <Select
                id={rowId}
                value={vfo.ctcssHz}
                aria-describedby={describedBy}
                onChange={event => service.setVfoCtcssHz(id, Number(event.target.value))}
              >
                <option value={0}>{t('off')}</option>
                {CTCSS_TONES.map(hz => (
                  <option key={hz} value={hz}>{fmt.number(hz, 1)} Hz</option>
                ))}
              </Select>
            )}
          </RailRow>
        )}
        {shows.highpass && (
          <RailSwitch
            id="sdr-radio-highpass"
            label={t('hp.label')}
            tip={t('hp.tip')}
            checked={vfo.highpass}
            onChange={value => service.setVfoHighpass(id, value)}
          />
        )}
      </RailGroup>

      {shows.agc && (
        <RailGroup caption={t('group.agc')}>
          <RailRow id="sdr-radio-agc" label={t('agc.label')} tip={t('agc.tip')}>
            {({ id: rowId, describedBy }) => (
              <Select id={rowId} value={vfo.agcPreset} aria-describedby={describedBy} onChange={event => service.setVfoAgcPreset(id, event.target.value)}>
                {AGC_PRESET_IDS.map(preset => (
                  <option key={preset} value={preset}>{t(`agc.${preset}`)}</option>
                ))}
              </Select>
            )}
          </RailRow>

          <div className={S.custom}>
            <button
              type="button"
              className={S.customTrigger}
              aria-expanded={customOpen}
              aria-controls="sdr-radio-custom-agc"
              onClick={() => setCustomOpen(open => !open)}
            >
              <ChevronDown className={cx(S.chevron, customOpen && S.chevronOpen)} aria-hidden="true" />
              <span className={S.customTitle}>{t('custom.title')}</span>
            </button>
            {customOpen && (
              <div role="region" id="sdr-radio-custom-agc" aria-label={t('custom.title')} className={S.customBody}>
                <RailSlider
                  id="sdr-radio-threshold"
                  label={t('custom.threshold')}
                  tip={t('custom.thresholdTip')}
                  min={AGC_THRESHOLD_MIN_DBFS}
                  max={AGC_THRESHOLD_MAX_DBFS}
                  step={1}
                  value={vfo.agcThresholdDbfs}
                  onChange={value => service.setVfoAgcCustom(id, { thresholdDbfs: value })}
                  valueText={fmt.dbfs(Math.round(vfo.agcThresholdDbfs))}
                />
                <RailRow id="sdr-radio-decay" label={t('custom.decay')} tip={t('custom.decayTip')}>
                  {({ id: rowId, describedBy }) => (
                    <Select
                      id={rowId}
                      aria-describedby={describedBy}
                      value={vfo.agcDecayMs}
                      onChange={event => service.setVfoAgcCustom(id, { decayMs: Number(event.target.value) })}
                    >
                      {AGC_DECAY_OPTIONS_MS.map(ms => (
                        <option key={ms} value={ms}>{t('ms', { v: ms })}</option>
                      ))}
                    </Select>
                  )}
                </RailRow>
                <RailRow id="sdr-radio-hang" label={t('custom.hang')} tip={t('custom.hangTip')}>
                  {({ id: rowId, describedBy }) => (
                    <Select
                      id={rowId}
                      aria-describedby={describedBy}
                      value={vfo.agcHangMs}
                      onChange={event => service.setVfoAgcCustom(id, { hangMs: Number(event.target.value) })}
                    >
                      {AGC_HANG_OPTIONS_MS.map(ms => (
                        <option key={ms} value={ms}>{ms === 0 ? t('off') : t('ms', { v: ms })}</option>
                      ))}
                    </Select>
                  )}
                </RailRow>
              </div>
            )}
          </div>

          <RailSwitch
            id="sdr-radio-nr"
            label={t('nr.label')}
            tip={t('nr.note')}
            checked={vfo.nrEnabled}
            onChange={value => service.setVfoNrEnabled(id, value)}
          />
          {vfo.nrEnabled && (
            <RailChoice
              id="sdr-radio-nr-profile"
              label={t('nr.profile')}
              options={NR_PROFILES.map(profile => ({ value: profile, label: t(`nr.${profile}`) }))}
              value={vfo.nrProfile}
              onChange={profile => service.setVfoNrProfile(id, profile)}
            />
          )}
          <RailSwitch
            id="sdr-radio-nb"
            label={t('nb.label')}
            tip={t('nb.note')}
            checked={vfo.nbEnabled}
            onChange={value => service.setVfoNbEnabled(id, value)}
          />
          <RailSwitch
            id="sdr-radio-notch"
            label={t('notch.label')}
            tip={t('notch.note')}
            checked={vfo.autoNotch}
            onChange={value => service.setVfoAutoNotch(id, value)}
          />

          {/* The manual notches are an expert tool used once per whistle:
              a row with their count, the list in a modal
              dialog. */}
          <RailRow
            id="sdr-radio-manual"
            label={t('manual.label')}
            layout="beside"
            kind="group"
            tip={t('manual.tip')}
            state={t('manual.count', { n: notches.length })}
          >
            {({ labelId, describedBy }) => (
              <Button
                variant="secondary"
                size="sm"
                aria-haspopup="dialog"
                aria-describedby={`${labelId} ${describedBy}`}
                data-sdr-notches-open=""
                onClick={() => setNotchesOpen(true)}
              >
                {t('manual.open')}
              </Button>
            )}
          </RailRow>
          {/* Mounted only while open (DeviceInfoDialog's pattern): a closed
              dialog's controls would still be in the section's tree. */}
          {notchesOpen && (
          <Dialog open onClose={() => setNotchesOpen(false)} title={t('manual.label')} size="sm">
            <div className={S.notchDialog}>
              {/* The press that adds the eighth notch reaches the cap under
                  the user's focus: Add stays focusable (a native disabled
                  would drop it on <body>), aria-disabled with the cap shown
                  and read as its reason, and a press adds nothing (the Add
                  VFO rule). */}
              <RailRow
                id="sdr-radio-manual-add"
                label={t('manual.count', { n: notches.length })}
                layout="beside"
                kind="group"
                state={notchesCapped ? t('manual.capped') : null}
              >
                {({ describedBy }) => (
                  <Button
                    variant="ghost"
                    size="md"
                    icon={Plus}
                    data-sdr-notch-add=""
                    // The dialog names the list; at the cap the reason.
                    aria-describedby={describedBy}
                    aria-disabled={notchesCapped || undefined}
                    onClick={() => { if (!notchesCapped) service.addManualNotch(id, 1000); }}
                  >
                    {t('manual.add')}
                  </Button>
                )}
              </RailRow>
              {notches.length > 0 && (
                <ul className={S.notches} aria-label={t('manual.label')}>
                  {notches.map((hz, i) => (
                    <li key={`${hz}-${i}`} className={S.notchRow}>
                      <CommittedNumber
                        aria-label={`${t('manual.label')} ${i + 1}`}
                        value={hz}
                        format={v => String(Math.round(v))}
                        parse={parseDecimal}
                        clamp={v => Math.max(1, Math.min(23999, Math.round(v)))}
                        onCommit={value => service.updateManualNotch(id, i, value)}
                        end={<span className={S.unit}>Hz</span>}
                        className={S.notchField}
                      />
                      <IconButton
                        icon={X}
                        label={`${t('manual.delete')} ${fmt.compactHz(hz)}`}
                        size="sm"
                        data-sdr-notch-delete=""
                        onClick={() => {
                          notchFocus.removed(i);
                          service.removeManualNotch(id, i);
                        }}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Dialog>
          )}
        </RailGroup>
      )}

      {modeGroup && (
        <RailGroup caption={t(`group.${modeGroup}`)}>
          {shows.deemp && (
            <RailChoice
              id="sdr-radio-deemp"
              label={t('deemp.label')}
              tip={mode === 'nfm' ? t('deemp.hintNfm') : t('deemp.hint')}
              options={DEEMPHASIS_OPTIONS_US.map(us => ({ value: us, label: us === 0 ? t('deemp.off') : `${us} µs` }))}
              value={vfo.deEmphasisUs}
              onChange={us => service.setVfoDeEmphasisUs(id, us)}
            />
          )}
          {shows.dev && (
            <RailChoice
              id="sdr-radio-dev"
              label={t('dev.label')}
              tip={t('dev.tip')}
              options={DEVIATION_OPTIONS_KHZ.map(khz => ({ value: khz, label: `${formatKhz(khz, fmt)} kHz` }))}
              value={vfo.deviationKhz}
              onChange={khz => service.setVfoDeviationKhz(id, khz)}
            />
          )}
          {shows.stereo && <StereoRow vfo={vfo} service={service} t={t} />}
          {shows.rds && (
            <RailRow id="sdr-radio-rds" label={t('rds.label')} tip={t('rds.tip')}>
              {({ id: rowId, describedBy }) => (
                <Select
                  id={rowId}
                  value={vfo.rdsRegion}
                  aria-describedby={describedBy}
                  onChange={event => service.setVfoRdsRegion(id, event.target.value)}
                >
                  {RDS_REGIONS.map(region => (
                    <option key={region} value={region}>{t(`rds.${region}`)}</option>
                  ))}
                </Select>
              )}
            </RailRow>
          )}
          {shows.cw && (
            <RailRow id="sdr-radio-cw" label={t('cw.label')} layout="beside" tip={t('cw.tip')}>
              {({ id: rowId, describedBy }) => (
                <CommittedNumber
                  id={rowId}
                  value={vfo.cwPitchHz}
                  format={v => String(Math.round(v))}
                  parse={parseDecimal}
                  clamp={v => Math.max(200, Math.min(2000, Math.round(v)))}
                  onCommit={value => service.setVfoCwPitchHz(id, value)}
                  aria-describedby={describedBy}
                  end={<span className={S.unit}>{t('cw.unit')}</span>}
                  className={R.compact}
                />
              )}
            </RailRow>
          )}
          {shows.raw && (
            <RailRow id="sdr-radio-rawout" label={t('raw.label')} tip={t('raw.tip')}>
              {({ id: rowId, describedBy }) => (
                <Select
                  id={rowId}
                  value={vfo.rawOutput}
                  aria-describedby={describedBy}
                  onChange={event => service.setVfoRawOutput(id, event.target.value)}
                >
                  {RAW_OUTPUTS.map(output => (
                    <option key={output} value={output}>{t(`raw.${output}`)}</option>
                  ))}
                </Select>
              )}
            </RailRow>
          )}
        </RailGroup>
      )}

      {/* One quiet sentence, not a link: the rows are not lost, they
          belong to other modes. */}
      {hidden > 0 && <RailHelp>{t('hidden', { n: hidden, mode: label })}</RailHelp>}
    </div>
  );
}
