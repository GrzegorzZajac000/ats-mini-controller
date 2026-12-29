'use client';

import { AudioWaveform, Binary, Bookmark, Disc3, FileAudio, Plus, Radar, Radio } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import Field from '@/ui/Field/Field';
import Select from '@/ui/Select/Select';
import eventBus from '@/class/EventBus';
import config from '@/const/config';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import sdrServiceDefault, { SDR_STATUS, isSdrSupported } from '@/sdr/SdrService';
import { DRIVERS } from '@/sdr/sources/catalog.js';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useOpenIqFile } from '../SdrIqFile/useOpenIqFile';
import { useCopy } from '../useCopy';
import useSdrPresentation from '../useSdrPresentation';
import useSdrFormat from '../useSdrFormat';
import { clearCancelledPicker, useCancelledPicker } from '../useReconnectLost';
import SdrConnectErrors from './SdrConnectErrors';
import SdrConnectHelp, { BLACKLIST_COMMAND, UDEV_RULE } from './SdrConnectHelp';
import { panelId } from '@/ui/Tabs/Tabs';
import { DEFAULT_OS_TAB, detectOsTab } from './osTab';
import { pairedRowParts } from './pairedRows';
import S from './SdrConnectCard.module.scss';

// What the app opens, from the driver catalog: every
// driver's hardware (`worksWith`), then the hardware a driver opens in basic
// mode (`worksWithBasic`), each of those with the translated "(fewer
// options)" parenthetical. Proper nouns, identical in every locale.
const worksWith = () => [
  ...DRIVERS.flatMap(driver => driver.worksWith.map(name => ({ name, basic: false }))),
  ...DRIVERS.flatMap(driver => (driver.worksWithBasic ?? []).map(name => ({ name, basic: true }))),
];

// What the mode does today (the card promises nothing
// that is not built). "Decoders" came back with the first seven decoders: its
// line names what decodes, so it changes with each decoder that ships.
const FEATURE_ICONS = {
  spectrum: AudioWaveform,
  vfos: Radio,
  recording: Disc3,
  scanner: Radar,
  decoders: Binary,
  bookmarks: Bookmark,
};


function localTodayIso() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

/**
 * The SDR landing state:
 * the connect card (the receivers this browser may use, works-with
 * chips), the "what is" card, and the per-OS driver help. No network
 * source: no rtl_tcp. Connect-failure banners render
 * above the list; while streaming, SdrWorkspace swaps this whole card for
 * the receiver. On a phone the lead says how a stick
 * reaches a phone (a USB-C OTG adapter) instead; the rest of the card is the
 * same, the help keeps its tabs (SdrConnectHelp).
 *
 * One explicit way in (WCAG 3.3.2): with no stick granted to this
 * browser, one primary "Choose your receiver" (the browser's USB dialog);
 * with sticks granted, each plugged-in row has its own Connect (named after
 * its stick) and a secondary "Pair another receiver" opens the dialog for a
 * new one. A remembered stick that is not plugged in is a row without a
 * button: plugged in, it turns into a Connect row by itself (the USB
 * `connect` event refreshes the list). Under them, the second way in:
 * "Open an IQ file", a secondary button described by what it opens
 * and that the file stays on the device; files dropped on the card take
 * the same flow (an extra, 2.5.7: the button stays the way in), and a file
 * dropped anywhere else is cancelled while the card shows (the tab would
 * open it and unload the app). The file needs no WebUSB: without it
 * the stick buttons keep their note and the file button works. A file
 * refused is one alert here, with "Choose again" (useOpenIqFile).
 * Desktop (≥ 1280 px): two columns, connecting at the start, "Before you
 * connect" at the end, so the help sits above the fold at 900 px; tablets and
 * phones one column, in the same reading order.
 */
export default function SdrConnectCard({ service = sdrServiceDefault } = {}) {
  const t = useTranslations('SdrConnect');
  const te = useTranslations('SdrConnect.errors');
  const tf = useTranslations('SdrIqFile');
  const locale = useLocale();
  const fmt = useSdrFormat();
  const { status, error } = useSdr();
  const { toast: { showToast } } = useDeviceControlContext();
  const { copy } = useCopy();
  const phone = useSdrPresentation() === 'phone';
  const [sticks, setSticks] = useState({ granted: [], remembered: [] });
  const [dismissed, setDismissed] = useState(false);
  const pairedId = useId();
  const fileHintId = useId();
  const iq = useOpenIqFile({ inlineAlert: true, service });
  const [dragging, setDragging] = useState(false);
  // Which control started the connect in flight ('choose', 'pair',
  // 'stick:<key>', or 'banner' for an error banner's button): that one shows
  // busy, the card's others say they wait.
  const [pressed, setPressed] = useState(null);
  // The lost banner's picker, closed without a choice: the same quiet line.
  const pickerClosed = useCancelledPicker();
  // The sample rate select. Untouched, it shows the stored
  // rate of the stick most recently used (1.8 MS/s for a new one) and sends
  // nothing: the connect uses the stick's own profile. Touched, the user's
  // choice goes with the connect and wins.
  const [chosenRate, setChosenRate] = useState(null);
  // The tab of the visitor's system (UA-CH, then the user agent; unknown,
  // iPhone and iPad: Windows). This card is client-only (the workspace is a
  // `ssr: false` entry), so the first render already has the right tab: no
  // server default to swap, no jump, no focus moved.
  const [helpTab, setHelpTab] = useState(() => detectOsTab() ?? DEFAULT_OS_TAB);
  // "Show me how" presses, counted: each one moves focus to the Windows
  // steps once React has shown their panel.
  const [helpFocus, setHelpFocus] = useState(0);
  const rootRef = useRef(null);
  // One connect from this card at a time, from the press on (a banner's
  // Try again first asks the browser for the stick as it is plugged in now).
  const inFlight = useRef(false);
  // A connect from this card ended: once the card shows its outcome, focus
  // that fell to <body> with a control that went away comes back here.
  const rescueFocus = useRef(false);

  // The line is shown once: gone with this card.
  useEffect(() => clearCancelledPicker, []);

  // A file dropped outside the card must not reach the browser's default
  // (it opens the file in the tab and unloads the app). Window listeners,
  // capture phase, while the card shows; the card itself reads the drop.
  useEffect(() => {
    const cancel = event => event.preventDefault();
    window.addEventListener('dragover', cancel, true);
    window.addEventListener('drop', cancel, true);
    return () => {
      window.removeEventListener('dragover', cancel, true);
      window.removeEventListener('drop', cancel, true);
    };
  }, []);

  const supported = useMemo(() => isSdrSupported(), []);
  const starting = status === SDR_STATUS.STARTING;
  // While a stick opens no control here may lose its use under the user's
  // focus by a native disabled (focus would fall to <body>): the one they
  // pressed is busy (Button `loading`), the others aria-disabled, and their
  // presses wait. An error banner's Try again (or Continue with basic mode)
  // is the pressed control too: its banner stays through the reopen with
  // that button busy (SdrConnectErrors `busy`), so focus stays where the
  // user left it. A connect started elsewhere (the lost banner's reopen) is
  // no control's here: none is busy (the card cannot know which stick is
  // opening), every way in waits.
  const plugged = sticks.granted;
  const busyOn = starting ? pressed : null;
  const waiting = name => (starting && busyOn !== name ? { 'aria-disabled': 'true' } : {});

  // The card's own failures (a file's are the file flow's), and how many in
  // a row had the same code, in this card's life: a retry that fails again
  // says something new (the attempt, and for WinUSB the other causes)
  // instead of the same banner word for word. A cancel in between is no
  // failure and does not break the row. Adjusted during render, so the
  // banner never shows a stale count.
  const ownError = error && !iq.isOwnError(error) ? error : null;
  const [failures, setFailures] = useState({ error: null, count: 0 });
  if (ownError && ownError !== failures.error) {
    setFailures({ error: ownError, count: ownError.code === failures.error?.code ? failures.count + 1 : 1 });
  }
  // Through a banner's reopen its error stays on screen (the service clears
  // the error at STARTING), the pressed button busy in it.
  const bannerBusy = starting && pressed?.startsWith('banner:') ? pressed.slice('banner:'.length) : null;
  const shownError = bannerBusy ? failures.error : ownError;
  const repeat = shownError && shownError === failures.error ? failures.count : 1;

  const refreshSticks = useCallback(async () => {
    if (!isSdrSupported()) return;
    // getDevices() can reject (a permissions policy, a framed page): then no
    // stick is granted here, and the remembered ones are still listed.
    let granted = [];
    try {
      granted = await service.getPairedDevices();
    } catch {
      granted = [];
    }
    const remembered = service.getRememberedDevices(new Set(granted.map(g => g.key)));
    setSticks({ granted, remembered });
  }, [service]);

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      if (alive) refreshSticks();
    };
    // Mount-only paired-list fetch (the ShellDialogs/useNoaaScales precedent):
    // the sticks must load once even when no USB event ever fires.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refreshSticks();
    navigator.usb?.addEventListener('connect', refresh);
    navigator.usb?.addEventListener('disconnect', refresh);
    return () => {
      alive = false;
      navigator.usb?.removeEventListener('connect', refresh);
      navigator.usb?.removeEventListener('disconnect', refresh);
    };
  }, [refreshSticks]);

  const formatLastUsed = useCallback(iso => {
    if (iso === localTodayIso()) return t('lastUsedToday');
    const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(`${iso}T00:00:00`));
    return t('lastUsedDate', { date });
  }, [locale, t]);

  // A connect that resolves false WITHOUT an error is a picker cancel: not
  // an error state, just the quiet line under the buttons.
  // 'pending' (an error banner's buttons) is the
  // stick the failed attempt chose, as the browser holds it now: after a
  // replug or a Zadig driver swap the old handle only fails again
  // (resolvePendingDevice); none left, and the browser's picker opens.
  const attemptConnect = useCallback(async (device, options, from = 'choose') => {
    if (inFlight.current) return;
    inFlight.current = true;
    setDismissed(false);
    setPressed(from);
    clearCancelledPicker();
    try {
      const target = device === 'pending' ? await service.resolvePendingDevice() : device;
      const ok = await service.connect(target, chosenRate === null ? options : { ...options, sampleRate: chosenRate });
      if (!ok && service.snapshotStatus().error === null) setDismissed(true);
    } finally {
      inFlight.current = false;
      rescueFocus.current = true;
      setPressed(null);
    }
    refreshSticks();
  }, [service, refreshSticks, chosenRate]);

  // After a connect from this card, when the control that held focus went
  // away (a cancelled reopen takes its banner with it), focus goes to the
  // error banner's first action, else the card's first usable button; never
  // left on <body>. Focus that is somewhere real stays.
  useLayoutEffect(() => {
    if (!rescueFocus.current || pressed !== null || starting) return;
    rescueFocus.current = false;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const root = rootRef.current;
    (root?.querySelector('[data-testid^="sdr-error-"] button') ?? root?.querySelector('button:not(:disabled)'))?.focus();
  });

  const showHow = useCallback(() => {
    setHelpTab('windows');
    setHelpFocus(n => n + 1);
  }, []);

  // "Show me how" lands on the Windows steps: the help card scrolls into
  // view and its Windows panel (a focusable tabpanel) takes focus, after
  // React has shown it. On a desktop the steps are often on screen already,
  // so the move of focus is what shows the press did something.
  useEffect(() => {
    if (helpFocus === 0) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.getElementById('sdr-driver-help')?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    document.getElementById(panelId('sdr-help', 'windows'))?.focus({ preventScroll: true });
  }, [helpFocus]);

  const errorActions = useMemo(() => ({
    retry: () => attemptConnect('pending', undefined, 'banner:retry'),
    showHow,
    // The report gets the error's code as its class: no stack, no message, no
    // `detail` (it may carry device text), no serial number.
    report: code => eventBus.emit('report:open', { source: 'connect_failed', error: { name: code } }),
    continueBasic: () => attemptConnect('pending', { basicMode: true }, 'banner:continueBasic'),
    // The engine's message, and the browser's error class under it when
    // there is one: what someone helping needs to tell the causes apart.
    copyDetails: failed => copy(failed?.cause ? `${failed.detail ?? ''} (${failed.cause})` : failed?.detail ?? '', 'details').then(ok => {
      if (ok) showToast(te('detailsCopied'), 'info');
    }),
    copyLink: () => copy(window.location.href, 'link').then(ok => {
      if (ok) showToast(te('linkCopied'), 'info');
    }),
    copyBlacklist: () => copy(BLACKLIST_COMMAND, 'blacklist').then(ok => {
      if (ok) showToast(t('copiedCode'), 'info');
    }),
    copyUdevRule: () => copy(UDEV_RULE, 'udev').then(ok => {
      if (ok) showToast(t('copiedCode'), 'info');
    }),
  }), [attemptConnect, showHow, copy, showToast, t, te]);

  const shownRate = useMemo(() => {
    if (chosenRate !== null) return chosenRate;
    const recent = [...sticks.granted].sort((x, y) => String(y.lastUsed ?? '').localeCompare(String(x.lastUsed ?? '')))[0];
    return (recent && service.storedSampleRate?.(recent)) || config.sdr.defaultSampleRate;
  }, [chosenRate, sticks.granted, service]);

  const allSticks = useMemo(
    () => [...sticks.granted, ...sticks.remembered],
    [sticks],
  );

  const subline = stick => pairedRowParts(stick, t, formatLastUsed).join(' · ');

  const hasFiles = event => [...(event.dataTransfer?.types ?? [])].includes('Files');
  const onDragOver = event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (!dragging) setDragging(true);
  };
  const onDragLeave = event => {
    if (event.currentTarget.contains(event.relatedTarget)) return;
    setDragging(false);
  };
  const onDrop = event => {
    event.preventDefault();
    setDragging(false);
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length === 0 || starting) return;
    iq.openFiles(files, event.currentTarget.querySelector('[data-sdr-open-iq]'));
  };
  // The file's own open running is its button's busy state; any other
  // connect makes it wait like the rest.
  const fileWaiting = starting && !iq.opening ? { 'aria-disabled': 'true' } : {};

  return (
    <div
      ref={rootRef}
      className={S.page}
      data-testid="sdr-connect"
      data-dragging={dragging || undefined}
      onDragEnter={onDragOver}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className={S.startColumn}>
        <Card
          title={t('title')}
          titleAs="h2"
          actions={<Badge tone="info">{t('badge')}</Badge>}
          className={S.card}
        >
          <p className={S.lead}>{phone ? t('leadPhone') : t('lead')}</p>

          <SdrConnectErrors error={shownError} actions={errorActions} busy={bannerBusy} repeat={repeat} />

          {allSticks.length > 0 && (
            <div className={S.paired}>
              <h3 id={pairedId} className={S.pairedTitle}>{t('pairedTitle')}</h3>
              <ul className={S.stickList} aria-labelledby={pairedId}>
                {allSticks.map((stick, index) => {
                  // By position: a key holds a serial number, which may have
                  // spaces (an id list in aria-labelledby splits on them) or
                  // be missing (two such sticks would share an id).
                  const nameId = `${pairedId}-${index}`;
                  const from = `stick:${stick.key}`;
                  return (
                    <li key={stick.key} className={S.stickRow} data-plugged={stick.pluggedIn ? 'true' : 'false'}>
                      <span className={S.stickText}>
                        <span id={nameId} className={S.stickName}>{stick.label}</span>
                        <span className={S.stickSub}>{subline(stick)}</span>
                      </span>
                      {stick.pluggedIn ? (
                        <>
                          <Badge tone="accent" className={S.stickBadge}>{t('pluggedIn')}</Badge>
                          <Button
                            variant="primary"
                            icon={Radio}
                            loading={busyOn === from}
                            disabled={!supported}
                            {...waiting(from)}
                            aria-labelledby={`${nameId}-connect ${nameId}`}
                            onClick={() => { if (!starting) attemptConnect(stick.device, undefined, from); }}
                            className={S.stickConnect}
                          >
                            <span id={`${nameId}-connect`}>{t('connect')}</span>
                          </Button>
                        </>
                      ) : (
                        <Badge tone="neutral" className={S.stickBadge}>{t('notPluggedIn')}</Badge>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <Field label={t('sampleRate')} hint={t('sampleRateHint')} className={S.rateField}>
            {props => (
              <Select {...props} value={shownRate} onChange={event => setChosenRate(Number(event.target.value))}>
                {config.sdr.sampleRates.map(hz => (
                  <option key={hz} value={hz}>{fmt.rate(hz)}</option>
                ))}
              </Select>
            )}
          </Field>

          <div className={S.buttons}>
            {plugged.length === 0 ? (
              <Button
                variant="primary"
                icon={Radio}
                loading={busyOn === 'choose'}
                disabled={!supported}
                {...waiting('choose')}
                onClick={() => { if (!starting) attemptConnect(null, undefined, 'choose'); }}
              >
                {t('chooseReceiver')}
              </Button>
            ) : (
              <Button
                variant="secondary"
                icon={Plus}
                loading={busyOn === 'pair'}
                disabled={!supported}
                {...waiting('pair')}
                onClick={() => { if (!starting) attemptConnect(null, undefined, 'pair'); }}
              >
                {t('pairAnother')}
              </Button>
            )}
          </div>

          {(dismissed || pickerClosed) && !error && (
            <p className={S.quiet} role="status">{t('cancelledQuiet')}</p>
          )}

          <div className={S.fileWay}>
            <Button
              variant="secondary"
              icon={FileAudio}
              loading={iq.opening}
              {...fileWaiting}
              aria-describedby={fileHintId}
              data-sdr-open-iq=""
              onClick={event => { if (!starting && !iq.opening) iq.openPicker(event.currentTarget); }}
            >
              {tf('open')}
            </Button>
            <p id={fileHintId} className={S.fileHint}>{dragging ? tf('dropHere') : tf('openHint')}</p>
            {iq.alert}
            {iq.input}
          </div>
          {iq.dialog}

          <div className={S.worksWith}>
            <p className={S.worksWithLabel}>{t('worksWith')}</p>
            <ul className={S.chips} aria-label={t('worksWith')}>
              {worksWith().map(({ name, basic }) => (
                <li key={name}>
                  <Badge tone="neutral">
                    {basic ? `${name} (${t('fewerOptions')})` : name}
                  </Badge>
                </li>
              ))}
            </ul>
          </div>
        </Card>

        <Card title={t('aboutTitle')} titleAs="h2" className={S.card}>
          <p className={S.lead}>{t('aboutBody')}</p>
          <ul className={S.features} data-sdr-features="">
            {Object.keys(FEATURE_ICONS).map(key => {
              const Icon = FEATURE_ICONS[key];
              return (
                <li key={key} className={S.feature}>
                  <Icon className={S.featureIcon} aria-hidden="true" />
                  <span>{t(`features.${key}`)}</span>
                </li>
              );
            })}
          </ul>
        </Card>
      </div>

      <div className={S.endColumn}>
        <SdrConnectHelp tab={helpTab} onTabChange={setHelpTab} />
      </div>
    </div>
  );
}
