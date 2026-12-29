'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { Bookmark, Disc, Headphones, Settings2, Volume2, VolumeX } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { SDR_STATUS } from '@/sdr/status';
import { STEP_OPTIONS_HZ, VFO_MODE_LABELS, VFO_MODE_MORE, VFO_MODE_ORDER } from '@/sdr/tuning';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import IconButton from '@/ui/IconButton/IconButton';
import InfoTip from '@/ui/InfoTip/InfoTip';
import Select from '@/ui/Select/Select';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { ptyLabel } from '../SdrCenterColumn/rdsNames';
import RecordingBody from '../SdrSettingsRail/RecordingBody';
import { toastStartRefusal } from '../recordingToast';
import { useSdr, useSdrLevels } from '../SdrProvider/SdrProvider';
import { useRecordingsLive } from '../useRecordingsLive';
import useRds from '../useRds';
import { outsideRecordingMessage, showTuneFailure } from '../tuneFailure';
import { EIBI_MAX_HZ, useEibiAt } from '../stations/sdrEibi';
import FreqSpinbutton from './FreqSpinbutton';
import PresetMenu from './PresetMenu';
import SignalMeter from './SignalMeter';
import SquelchField from './SquelchField';
import BandwidthField from './BandwidthField';
import ToneLine from './ToneLine';
import { useSdrFormat } from '../useSdrFormat';
import { useFileSession } from '../sdrFile';
import S from './VfoBar.module.scss';

/**
 * The Record toggle: one name, aria-pressed while a capture runs. With no
 * stick it stays focusable and says why (visible reason rule): a press
 * toasts the reason and starts nothing. Its own component so the 1 Hz
 * recording ticks re-render only this button.
 */
function RecordButton({ reasonId, tip = false, variant, size }) {
  const t = useTranslations('SdrTune');
  const tr = useTranslations('SdrRecording');
  const { service, status } = useSdr();
  const { toast: { showToast } } = useDeviceControlContext();
  const { recording } = useRecordingsLive();
  // A double press is one action; the service coalesces too, but a failed
  // start would toast twice.
  const pressing = useRef(false);
  const blocked = status !== SDR_STATUS.RUNNING && !recording;
  const button = (
    <IconButton
      icon={Disc}
      variant={variant}
      size={size}
      label={t('record.label')}
      pressed={recording}
      aria-disabled={blocked ? 'true' : undefined}
      aria-describedby={blocked ? reasonId : undefined}
      onClick={async () => {
        // The same toast rule as the R key and the rail (recordingToast.js).
        if (blocked) {
          toastStartRefusal(showToast, tr, { ok: false, reason: 'notRunning' });
          return;
        }
        if (pressing.current) return;
        pressing.current = true;
        try {
          toastStartRefusal(showToast, tr, await service.toggleRecording());
        } catch {
          toastStartRefusal(showToast, tr, null);
        } finally {
          pressing.current = false;
        }
      }}
    />
  );
  return (
    <>
      {tip ? <InfoTip variant="label" label={t('record.label')}>{button}</InfoTip> : button}
      {blocked && <VisuallyHidden id={reasonId}>{tr('startError.notRunning')}</VisuallyHidden>}
    </>
  );
}

/**
 * Recording settings beside Record: the format, file name,
 * stop and schedule options (RecordingBody, the rail's former Recording
 * section) in a dialog of their own, next to the button they shape. The
 * body mounts only while the dialog is open, so its live reads (the
 * session's size and time) cost nothing while closed; the native dialog
 * hands focus back to this button when it closes.
 */
function RecordSettingsButton({ tip, variant, size }) {
  const t = useTranslations('SdrTune');
  const [open, setOpen] = useState(false);
  const label = t('recordSettings.label');
  const button = (
    <IconButton
      icon={Settings2}
      variant={variant}
      size={size}
      label={label}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={() => setOpen(true)}
    />
  );
  return (
    <>
      {tip ? <InfoTip variant="label" label={label}>{button}</InfoTip> : button}
      <Dialog open={open} onClose={() => setOpen(false)} title={t('recordSettings.title')} titleIcon={Disc} size="md">
        {open && <RecordingBody />}
      </Dialog>
    </>
  );
}

/**
 * The RDS glance line under the field: "PS · PTY" and the RadioText. The
 * decode belongs to the active VFO (the one this bar shows), WFM only. Only
 * while the stick streams (the RDS tab explains the other states), only this
 * VFO's decode, and PTY names follow this VFO's region. PTY 0 is "none":
 * nothing worth a lone word. Its own component reading useRds: a decode (up
 * to twice a second) re-renders this line, not the bar.
 */
function RdsLine({ vfo, streaming }) {
  const t = useTranslations('SdrTune');
  const tOut = useTranslations('SdrOutput');
  const { rds: decoded } = useRds();
  const rds = streaming && vfo.mode === 'wfm' && decoded && (decoded.vfoId == null || decoded.vfoId === vfo.id)
    ? decoded
    : null;
  const rdsPty = rds && rds.ptyCode !== 0 ? ptyLabel(tOut, { ...rds, region: vfo.rdsRegion }) : null;
  const rdsName = rds?.ps?.trim() ?? '';
  const rdsText = rds?.rt?.trim() ?? '';
  if (!rds || !(rdsName || rdsPty || rdsText)) return null;
  return (
    <p className={S.rds}>
      {(rdsName || rdsPty) && (
        <span className={S.rdsName}>
          {rdsName && rdsPty ? t('rds.line', { ps: rdsName, pty: rdsPty }) : rdsName || rdsPty}
        </span>
      )}
      {rdsText && (
        <>
          {' '}
          <VisuallyHidden>. </VisuallyHidden>
          <span className={S.rdsText}>{rdsText}</span>
        </>
      )}
    </p>
  );
}

/**
 * The EiBi station on the air now on this frequency, under it ("Radio Romania Int. · EiBi"; several: the first and "+N"). Only
 * what this browser already holds: useEibiAt reads the SDR EiBi store,
 * which peeks at the cache and never downloads (the Stations
 * tab's press is the one way to fetch). Plain text, not a live region: it
 * changes with a tune or a schedule's minute. A long name ends in an
 * ellipsis; the tooltip shows it whole to a sighted pointer user (the text
 * in the DOM is already whole for assistive tech, so nothing else names
 * it), and the Stations tab lists every station. Its own component: the
 * store and its minute clock re-render this line, not the bar.
 */
function EibiLine({ freqHz }) {
  const t = useTranslations('SdrTune');
  const match = useEibiAt(freqHz);
  if (!match) return null;
  const [station, ...more] = match.names;
  const text = more.length ? t('eibi.more', { station, count: more.length }) : t('eibi.line', { station });
  return <span className={S.eibi} title={text}>{text}</span>;
}

/**
 * "Re-centre here", on the row that says the VFO is outside the capture. A
 * re-centre that lands brings the VFO back inside: the next meter tick drops
 * the row and this button with it, whether it was pressed directly or the
 * "leave the others behind?" dialog handed focus back to it. Focus must not
 * fall to <body> then (WCAG 2.4.3): it goes to the frequency field, the
 * place to carry on tuning. Done in the layout clean-up, which React runs
 * before it takes the row out of the DOM, so the button still holds the
 * focus it had. A refused re-centre keeps the row, the button and its focus.
 */
function RecentreButton({ onPress, children }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const button = ref.current;
    return () => {
      if (button && button === document.activeElement) {
        document.querySelector('[data-sdr-freq]')?.focus();
      }
    };
  }, []);
  return (
    <Button ref={ref} variant="secondary" onClick={onPress}>
      {children}
    </Button>
  );
}

// The step as the phone's narrow select says it (the design, "Step
// 12.5k"): the k / M / G suffix of the typed entry, whole hertz below 1 kHz
// ("Step 100 Hz": a bare 100 would read as kHz to anyone who types "7074k").
function shortHz(hz, fmt) {
  const text = fmt.compactHz(hz);
  return hz >= 1000 ? text.replace(/ ([kMG])Hz$/, '$1') : text;
}

/**
 * A rejected tune or width change is a toast, not an unhandled rejection;
 * the promise resolves false so the spinbutton re-announces the real value.
 * Polite, and one toast while failures repeat (a held key or a retry would
 * stack them otherwise): the rule every tune surface shares (tuneFailure.js,
 * one per VFO), so the field and the spectrum never double up. A refused
 * width keys on its message (`vfoId` null): each width says its own.
 */
function useAttempt() {
  const { toast: { showToast } } = useDeviceControlContext();
  return async (work, failure, vfoId = null) => {
    try {
      await work();
      return true;
    } catch (error) {
      showTuneFailure(showToast, failure(error), vfoId);
      return false;
    }
  };
}

// The typed-entry tip's text: one VFO bar shows at a time.
const ENTRY_TIP_ID = 'sdr-freq-entry-tip';

/**
 * The tuning row:
 * the frequency spinbutton, the unit with the matching bookmark
 * or EiBi station, the S-meter, then the RDS glance line and, for a VFO
 * outside the capture, the line that says so with "Re-centre here". The
 * squelch state is the meter's word ("Open" / "Closed" beside the bar;
 * the badge that said it in the mode row, and on the phone under the name,
 * is gone), so no state adds or drops a line here.
 */
export function VfoTuningRow({ vfo, scanState = null, layout = 'card' }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrTune');
  const { service, status } = useSdr();
  const { toast: { showToast } } = useDeviceControlContext();
  const { levels } = useSdrLevels();
  const attempt = useAttempt();
  const bookmark = service.matchingBookmark(vfo.freqHz, vfo.stepHz);
  const modeLabel = VFO_MODE_LABELS[vfo.mode] ?? vfo.mode;
  // A hopping scan's sweep freezes every VFO's level entry at its last
  // value before the sweep, marked `sweeping`: judged live,
  // the outside line and its Re-centre button would blink at the hop rate
  // (WCAG 2.2.2), and a press would stop the scan. The bar says Scanning
  // instead and holds still.
  const sweeping = levels[vfo.id]?.sweeping === true;
  const outside = !sweeping && levels[vfo.id]?.outside === true;
  // A recording's capture never moves: no "Re-centre here".
  const fileSession = useFileSession();
  const streaming = status === SDR_STATUS.RUNNING;
  // A recording's band when the tune left it, else the frequency
  // that failed.
  const tuneFailure = freqHz => error => outsideRecordingMessage(error, t, fmt)
    ?? t('freq.tuneFailed', { id: vfo.id, freq: fmt.freqMhz(freqHz) });

  const field = (
    <FreqSpinbutton
      vfoId={vfo.id}
      describedBy={ENTRY_TIP_ID}
      freqHz={vfo.freqHz}
      stepHz={vfo.stepHz}
      mode={modeLabel}
      onTune={freqHz => attempt(() => service.tune(vfo.id, freqHz), tuneFailure(freqHz), vfo.id)}
      onCommit={({ freqHz, bandwidthHz }) => attempt(async () => {
        await service.tune(vfo.id, freqHz);
        // A typed frequency is one the user meant: the keypad's
        // recent list offers it again. Only this typed path, never a
        // step, a swipe or the wheel; and only once the tune has landed
        // (a refused one is not a frequency the VFO had). A refused
        // width after it leaves the frequency remembered: it was tuned.
        service.rememberRecentTune(freqHz, vfo.mode);
        if (bandwidthHz) await service.setVfoBandwidth(vfo.id, bandwidthHz);
      }, tuneFailure(freqHz), vfo.id)}
    />
  );
  // A bookmark of the user's wins over the schedule's name. EiBi lists
  // nothing above HF: a VHF VFO does not even read the cache. The name is a
  // span of its own inside the flex row, so a long one ends in an ellipsis
  // (text-overflow does nothing on a flex container's bare text).
  const name = bookmark ? (
    <span className={S.bookmark}>
      <Bookmark className={S.bookmarkIcon} aria-hidden="true" />
      <span className={S.bookmarkName} title={bookmark.name}>{bookmark.name}</span>
    </span>
  ) : vfo.freqHz <= EIBI_MAX_HZ && <EibiLine freqHz={vfo.freqHz} />;
  const meter = <SignalMeter vfoId={vfo.id} scanState={scanState} layout={layout} />;
  const split = layout === 'split';
  // "MHz" and, after it, the (i) that names the typed grammar;
  // its text, in the DOM while closed, describes the field.
  const unit = (
    <span className={S.unitLine}>
      <span className={S.unit}>{t('unit')}</span>
      <InfoTip label={t('freq.entryTipLabel')} id={ENTRY_TIP_ID}>{t('freq.entryTip')}</InfoTip>
    </span>
  );

  // The field sits at the same place in the tree in both layouts (its box
  // is `display: contents` in the card), so a rotation or a resize across
  // 640 px keeps it mounted: its focus and a half-typed entry survive.
  return (
    <>
      <div className={split ? S.tuningRowSplit : S.tuningRow} data-sdr-tuning-row="">
        <div className={split ? S.freqLine : S.fieldBox}>
          {field}
          {split && unit}
        </div>
        {split ? (
          // The phone: the bookmark or EiBi name, the
          // RDS line, the S-meter (with the squelch word) across the card,
          // each on a line of its own, so nothing reflows when a name comes
          // or goes on a tune.
          <>
            <div className={S.nameSlot}>{name}</div>
            <RdsLine vfo={vfo} streaming={streaming} />
            <ToneLine vfoId={vfo.id} ctcssHz={vfo.ctcssHz} />
            {meter}
          </>
        ) : (
          <>
            <div className={S.unitBox}>
              {unit}
              {name}
            </div>
            <div className={S.meter}>{meter}</div>
            {/* The actions at the row's end edge, in one row:
                under the mode row they took a line of their own. */}
            <VfoActions vfo={vfo} />
          </>
        )}
      </div>
      {split ? null : <RdsLine vfo={vfo} streaming={streaming} />}
      {split ? null : <ToneLine vfoId={vfo.id} ctcssHz={vfo.ctcssHz} />}
      {outside && (
        <p className={S.outside}>
          <span>{t('vfo.outside', { capture: fmt.compactHz(service.captureWidthHz()), id: vfo.id })}</span>
          {!fileSession && <RecentreButton
            onPress={() => {
              // The same path as clicking the tab: it asks before leaving
              // other VFOs behind unless "always re-centre" is set.
              try {
                service.requestVfo(vfo.id);
              } catch {
                showToast(
                  t('freq.tuneFailed', { id: vfo.id, freq: fmt.freqMhz(vfo.freqHz) }),
                  'warning',
                  6000,
                  null,
                  { live: 'polite' },
                );
              }
            }}
          >
            {t('vfo.recentreHere')}
          </RecentreButton>}
        </p>
      )}
    </>
  );
}

/**
 * The VFO's actions. The card: Record, Bookmark, Mute and Solo at the
 * end of its mode row, each an icon button with a visible label tip on hover
 * and focus (InfoTip's label variant); Solo shows a "Solo" badge while it is on,
 * so Mute and Solo are never two look-alike icons. Remove is not here: it
 * sits after the VFO tabs, beside Add (SdrTuning), the one place VFOs come
 * and go. The split layout (the phone): a row of its own, a group named
 * "VFO A actions" (the phone has no R or B key), no tips (a touch screen
 * has no hover; the names are the buttons' own); the mute moves to the
 * volume row, beside the volume it acts with. 48 px buttons on a touch
 * screen, the primitive's touch size. On the phone the row starts
 * with the Preset menu ("Preset · Custom", the design); the card has it
 * in the mode row.
 */
export function VfoActions({ vfo, layout = 'card' }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrTune');
  const { service } = useSdr();
  // The dock is the phone's named row of ghost buttons, with the
  // mute kept (its volume row is the master volume) and with label tips (a
  // desktop dock has hover); no Preset, no recording settings.
  const dock = layout === 'dock';
  const split = layout === 'split' || dock;
  const tips = !split || dock;
  const tipped = (label, button) => (tips ? <InfoTip variant="label" label={label}>{button}</InfoTip> : button);
  // The card's actions are filled; the phone's row keeps
  // its ghost buttons.
  const look = split ? undefined : 'secondary';
  // Compact on the card (32 px on a fine pointer; the
  // primitive keeps the 44 px target on a touch screen).
  const size = split ? undefined : 'sm';
  const soloLabel = t('vfo.soloButton', { id: vfo.id });
  return (
    <div
      className={split ? S.actionsRow : S.actions}
      data-sdr-vfo-actions=""
      {...(split ? { role: 'group', 'aria-label': t('actions.label', { id: vfo.id }) } : {})}
    >
      {split && !dock && <PresetMenu vfo={vfo} layout="split" />}
      <RecordButton reasonId={`sdr-vfo-record-why-${vfo.id}`} tip={tips} variant={look} size={size} />
      {!dock && <RecordSettingsButton tip={!split} variant={look} size={size} />}
      {tipped(t('bookmarkAdd.label'), (
        <IconButton
          icon={Bookmark}
          variant={look}
          size={size}
          label={t('bookmarkAdd.label')}
          onClick={() => service.addBookmark({
            freqHz: vfo.freqHz,
            mode: vfo.mode,
            name: `${fmt.freqMhz(vfo.freqHz)} ${VFO_MODE_LABELS[vfo.mode]}`,
          })}
        />
      ))}
      {(!split || dock) && tipped(t('mute.label'), (
        <IconButton
          icon={vfo.muted ? VolumeX : Volume2}
          variant={look}
          size={size}
          label={t('mute.label')}
          pressed={vfo.muted}
          onClick={() => service.setVfoMuted(vfo.id, !vfo.muted)}
        />
      ))}
      <span className={S.solo}>
        {tipped(soloLabel, (
          <IconButton
            icon={Headphones}
            variant={look}
            size={size}
            label={soloLabel}
            pressed={vfo.solo === true}
            onClick={() => service.setVfoSolo(vfo.id, !vfo.solo)}
          />
        ))}
        {/* The pressed state is the button's (aria-pressed); the badge
            only shows it, so it is not read twice. */}
        {vfo.solo === true && (
          <Badge tone="accent" className={S.soloBadge} data-sdr-solo-badge="" aria-hidden="true">
            {t('vfo.solo')}
          </Badge>
        )}
      </span>
    </div>
  );
}

// A select with its overline label above it (the VFO bar's selects
// had no visible label). The <label> names the select (2.5.3: the visible
// label is the name).
function LabelledSelect({ id, label, children, ...rest }) {
  return (
    <div className={S.field}>
      <label htmlFor={id} className={S.overline}>{label}</label>
      <Select id={id} className={S.select} {...rest}>{children}</Select>
    </div>
  );
}

/**
 * The mode row. The card: Mode, Bandwidth (a number in kHz,
 * BandwidthField, since 2026-11-03), Step and Preset,
 * each with its overline, then the squelch field ([SQL] [− −62 dBFS +]
 * [Auto]: the toggle's "SQL" is its visible label) and the actions. They
 * wrap in that order; at 1280 px the selects and Preset share the first
 * line and the squelch and the actions the second, so the bar is no taller
 * than with the earlier badge (the height budget). The split layout (the
 * phone, the design) is Mode, the bandwidth field and Step, 48 px
 * tall, the selects with their short labels inside ("Step 12.5k"), wrapping
 * where a line is too narrow for the three, then the squelch field on a line
 * of its own; Preset leads the actions row.
 */
export function VfoModeRow({ vfo, layout = 'card' }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrTune');
  const { service } = useSdr();
  const split = layout === 'split';
  const modeSelect = {
    value: vfo.mode,
    onChange: event => service.setVfoMode(vfo.id, event.target.value),
    children: (
      <>
        {VFO_MODE_ORDER.map(mode => (
          <option key={mode} value={mode}>{VFO_MODE_LABELS[mode]}</option>
        ))}
        <optgroup label={t('mode.moreGroup')}>
          {VFO_MODE_MORE.map(mode => (
            <option key={mode} value={mode}>{VFO_MODE_LABELS[mode]}</option>
          ))}
        </optgroup>
      </>
    ),
  };
  const stepSelect = {
    value: vfo.stepHz,
    onChange: event => service.setVfoStep(vfo.id, Number(event.target.value)),
    children: STEP_OPTIONS_HZ.map(hz => (
      <option key={hz} value={hz}>
        {split ? t('step.short', { step: shortHz(hz, fmt) }) : fmt.compactHz(hz)}
      </option>
    )),
  };
  if (split) {
    return (
      <div className={S.modeRowSplit}>
        <Select aria-label={t('mode.label')} className={S.select} {...modeSelect} />
        {/* The width is a number, not a select: typed in
            kHz, ↑/↓ and −/+ step through the mode's preset widths. */}
        <BandwidthField vfo={vfo} split />
        <Select aria-label={t('step.label')} className={S.select} {...stepSelect} />
        <SquelchField vfo={vfo} layout="split" />
      </div>
    );
  }
  return (
    <div className={S.modeRow}>
      <LabelledSelect id="sdr-vfo-mode" label={t('mode.label')} {...modeSelect} />
      <div className={S.field}>
        <label htmlFor="sdr-vfo-bandwidth" id="sdr-vfo-bandwidth-label" className={S.overline}>{t('bandwidth.label')}</label>
        <BandwidthField vfo={vfo} inputId="sdr-vfo-bandwidth" labelledBy="sdr-vfo-bandwidth-label" />
      </div>
      <LabelledSelect id="sdr-vfo-step" label={t('step.label')} {...stepSelect} />
      <PresetMenu vfo={vfo} />
      <SquelchField vfo={vfo} />
    </div>
  );
}

/**
 * The active VFO's card. `layout`: 'card'
 * (tablet and desktop) is the tuning row over the mode row with the Preset
 * menu, the squelch field and the actions; 'split' (the phone's Radio view)
 * is the tuning row alone, and the column places VfoModeRow and
 * VfoActions under the spectrum in DOM order (WCAG 1.3.2: no CSS `order`).
 * The meter-rate piece (the S-meter and its squelch word) reads the fast
 * context. `scanState`: the scanner's state when this VFO is the scan VFO
 * ('sweeping' | 'holding' | 'paused'), else null.
 */
export default function VfoBar({ vfo, scanState = null, layout = 'card' }) {
  // The content pages' dock: the phone's stacked rows in one
  // column of the 400 px panel (DOM order is the reading order), the
  // actions without Preset and the recording settings.
  if (layout === 'dock') {
    return (
      <div className={`${S.bar} ${S.barSplit}`} data-sdr-vfo-layout="dock">
        <VfoTuningRow vfo={vfo} scanState={scanState} layout="split" />
        <VfoModeRow vfo={vfo} layout="split" />
        <VfoActions vfo={vfo} layout="dock" />
      </div>
    );
  }
  if (layout === 'split') {
    return (
      <div className={`${S.bar} ${S.barSplit}`}>
        <VfoTuningRow vfo={vfo} scanState={scanState} layout="split" />
      </div>
    );
  }
  return (
    <div className={S.bar}>
      <VfoTuningRow vfo={vfo} scanState={scanState} />
      <VfoModeRow vfo={vfo} />
    </div>
  );
}
