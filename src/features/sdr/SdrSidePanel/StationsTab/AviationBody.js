'use client';

// App code (not a port).

import { LocateFixed, MapPin, Play, Radio, Search } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import IconButton from '@/ui/IconButton/IconButton';
import Input from '@/ui/Input/Input';
import MenuButton from '@/ui/MenuButton/MenuButton';
import Switch from '@/ui/Switch/Switch';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { MAX_VFOS } from '@/sdr/SdrService';
import { useSdr } from '../../SdrProvider/SdrProvider';
import { getAviationLabelsShown, setAviationLabelsShown } from '../../stations/aviationLabels';
import { useTuneGuard } from '../../tuneFailure';
import { useSdrCapabilities } from '../../useSdrCapabilities';
import { useSdrFormat } from '../../useSdrFormat';
import { recordingScanBand } from '../ScannerTab/ScanForm';
import { startErrorText } from '../ScannerTab/ScannerTab';
import { airTuning, demodSnapshot, freqType, monitorEntries, restoreDemod, useAviation, vfoFit } from './useAviation';
import S from './AviationBody.module.scss';

/** Tests only: "Show on the spectrum" back on (the store keeps it). */
export function resetAviationBody() {
  setAviationLabelsShown(true);
}

const km = (fmt, value) => (value < 10 ? fmt.number(value, 1, 1) : fmt.number(value, 0, 0));
const degrees = value => `${Math.round(value) % 360}`;

function useCountryName() {
  const locale = useLocale();
  return useMemo(() => {
    let names = null;
    try {
      names = new Intl.DisplayNames([locale], { type: 'region' });
    } catch {
      names = null;
    }
    return code => {
      try {
        return (code && names?.of(code)) || code || '';
      } catch {
        return code || '';
      }
    };
  }, [locale]);
}

function spacingWords(t, spacing) {
  if (spacing === 8.33) return t('freq.spacing833');
  if (spacing === 25) return t('freq.spacing25');
  return t('freq.spacingNone');
}

/** One published frequency: type, channel as published, its spacing, the description, Tune. */
function FreqRow({ ident, freq, onTune }) {
  const t = useTranslations('SdrAviation');
  const fmt = useSdrFormat();
  const type = freqType(freq);
  return (
    <li className={S.freq}>
      <span className={S.type}>{type}</span>
      <span className={S.channel}>{freq.channel}</span>
      <span className={S.badges}>
        {freq.spacing !== null && <Badge tone="neutral" aria-hidden="true">{fmt.number(freq.spacing, 0, 2)}</Badge>}
        {freq.band === 'uhf' && <Badge tone="support" aria-hidden="true">{t('freq.uhf')}</Badge>}
      </span>
      <span className={S.desc} title={freq.description || undefined}>{freq.description}</span>
      <IconButton
        icon={Play}
        className={S.tune}
        label={t('freq.tune', { ident, type, channel: freq.channel, spacing: spacingWords(t, freq.spacing) })}
        onClick={() => onTune(freq)}
      />
    </li>
  );
}

/**
 * One airport: a heading (ident and name), where it is, "Monitor ▾"
 * and its frequencies. Memoised on its fields: the body renders on every
 * settings snapshot (useSdr), the rows only when what they show changed.
 */
const AirportCard = memo(function AirportCard({ entry, scanCount, fit, onTune, onScan, onVfos }) {
  const t = useTranslations('SdrAviation');
  const fmt = useSdrFormat();
  const country = useCountryName();
  const { airport } = entry;
  const where = [airport.city, country(airport.country), t('airport.distance', { km: km(fmt, entry.km), deg: degrees(entry.bearingDeg) })]
    .filter(Boolean).join(' · ');
  let vfoItem;
  if (fit.room === 0) {
    vfoItem = { disabledReason: t('monitor.vfosFull', { max: MAX_VFOS }) };
  } else if (fit.add === 0) {
    vfoItem = {
      disabledReason: t('monitor.vfosNone', {
        span: fmt.number(fit.spanHz / 1e6, 0, 2),
        width: fmt.number(fit.widthHz / 1e6, 0, 2),
      }),
    };
  } else if (fit.add < fit.fits) {
    vfoItem = { description: t('monitor.vfosRoom', { fits: fit.fits, n: fit.n, add: fit.add }) };
  } else if (fit.add < fit.n) {
    vfoItem = { description: t('monitor.vfosPartial', { k: fit.add, n: fit.n }) };
  } else {
    vfoItem = { description: t('monitor.vfosAll', { count: fit.add }) };
  }
  const items = [
    {
      id: 'scan',
      icon: Radio,
      label: t('monitor.scan'),
      description: t('monitor.scanDescription', { count: scanCount }),
      onSelect: () => onScan(airport),
      ...(scanCount === 0 ? { description: undefined, disabledReason: t('monitor.scanNone') } : {}),
    },
    { id: 'vfos', label: t('monitor.vfos'), onSelect: () => onVfos(airport), ...vfoItem },
  ];
  return (
    <div className={S.airport} data-airport={airport.ident}>
      <div className={S.airportHead}>
        <h3 className={S.airportName}>
          <span className={S.ident}>{airport.ident}</span>
          {' '}
          <span className={S.name}>{airport.name}</span>
        </h3>
        <MenuButton
          variant="secondary"
          align="end"
          className={S.monitor}
          label={<>{t('monitor.label')}{' '}<VisuallyHidden>{airport.ident}</VisuallyHidden></>}
          items={items}
        />
      </div>
      <p className={S.where}>{where}</p>
      <ul className={S.freqs} aria-label={t('airport.frequencies', { ident: airport.ident })}>
        {airport.frequencies.map((freq, i) => (
          <FreqRow key={`${freq.hz}|${freq.code}|${freq.raw}|${i}`} ident={airport.ident} freq={freq} onTune={onTune} />
        ))}
      </ul>
    </div>
  );
}, (a, b) => a.entry.airport === b.entry.airport
  && a.entry.km === b.entry.km
  && a.entry.bearingDeg === b.entry.bearingDeg
  && a.scanCount === b.scanCount
  && a.fit.room === b.fit.room && a.fit.add === b.fit.add && a.fit.fits === b.fit.fits && a.fit.n === b.fit.n
  && a.fit.spanHz === b.fit.spanHz && a.fit.widthHz === b.fit.widthHz && a.fit.vfoCount === b.fit.vfoCount
  && a.onTune === b.onTune && a.onScan === b.onScan && a.onVfos === b.onVfos);

const NavaidRow = memo(function NavaidRow({ entry, onTune }) {
  const t = useTranslations('SdrAviation');
  const fmt = useSdrFormat();
  const { navaid } = entry;
  const freq = navaid.hz >= 30e6
    ? `${fmt.number(navaid.hz / 1e6, 2, 2)} MHz`
    : `${fmt.number(navaid.hz / 1e3, 0, 1)} kHz`;
  return (
    <li className={S.navaid}>
      <span className={S.type}>{navaid.ident}</span>
      <span className={S.navText}>
        <span className={S.navName}>{navaid.name}</span>
        <span className={S.where}>
          {navaid.type} · {freq} · {t('airport.distance', { km: km(fmt, entry.km), deg: degrees(entry.bearingDeg) })}
        </span>
      </span>
      <IconButton
        icon={Play}
        className={S.tune}
        label={t('navaids.tune', { ident: navaid.ident, type: navaid.type, freq })}
        onClick={() => onTune(navaid)}
      />
    </li>
  );
}, (a, b) => a.entry.navaid === b.entry.navaid && a.entry.km === b.entry.km && a.entry.bearingDeg === b.entry.bearingDeg && a.onTune === b.onTune);

function placeName(t, origin) {
  if (!origin) return '';
  return origin.place?.key ? t(`place.${origin.place.key}`) : origin.place?.text ?? '';
}

/**
 * Stations → Aviation: "Not for navigation" and the data's
 * credit at the top, always; the search (ICAO, IATA, a locator, "lat, lon",
 * a name near a place already found); "Use my location" (asks the browser
 * on the press only) and the site's saved location when there is one; then
 * the nearest airports, each with its frequencies and "Monitor ▾", and the
 * navaids nearby. One polite line says what a search found, a failure, or
 * a refused location; nothing ticks.
 *
 * Mounted only while Aviation is chosen and the tab is shown (StationsTab):
 * the query lives in module memory (useAviation). The airport labels on the
 * spectrum (aviationLabels.js) belong to the last result and the "Show on
 * the spectrum" switch, not to this body: they stay while it is hidden or
 * unmounted.
 */
export default function AviationBody() {
  const t = useTranslations('SdrAviation');
  const tScan = useTranslations('SdrScanner');
  const fmt = useSdrFormat();
  const locale = useLocale();
  const caps = useSdrCapabilities();
  const { service, settings, vfos } = useSdr();
  const { toast: { showToast } } = useDeviceControlContext();
  const guard = useTuneGuard();
  const ids = useId();
  const say = useCallback((key, values) => t(key, values), [t]);
  const av = useAviation(say);
  const [labelsOn, setLabelsOn] = useState(getAviationLabelsShown);

  // Handlers that every row shares: stable, so a memoised row does not render
  // again for them; they read the live service and copy through refs.
  const live = useRef({});
  useLayoutEffect(() => {
    live.current = { service, guard, showToast, t, tScan, fmt, maxHz: caps.maxTuneHz };
  });

  const tuneWith = useCallback((freqHz, apply) => {
    const { service: svc, guard: run } = live.current;
    if (!svc) return;
    const vfoId = svc.activeVfoId;
    run(async () => {
      await svc.tune(vfoId, freqHz);
      const vfo = svc.vfos.find(v => v.id === vfoId);
      if (vfo) apply(svc, vfo);
    }, vfoId, freqHz);
    eventBus.emit('radio:tuneStarted', { freqHz });
  }, []);

  const onTuneFreq = useCallback(freq => {
    const { freqHz, mode, bandwidth, stepHz } = airTuning(freq);
    tuneWith(freqHz, (svc, vfo) => {
      if (vfo.mode !== mode || vfo.bandwidth !== bandwidth) svc.setVfoMode(vfo.id, mode, bandwidth);
      if (stepHz && vfo.stepHz !== stepHz) svc.setVfoStep(vfo.id, stepHz);
    });
  }, [tuneWith]);

  const onTuneNavaid = useCallback(navaid => {
    tuneWith(navaid.hz, (svc, vfo) => {
      if (vfo.mode !== 'am') svc.setVfoMode(vfo.id, 'am');
    });
  }, [tuneWith]);

  const onScan = useCallback(async airport => {
    const { service: svc, showToast: toast, t: tr, tScan: ts, fmt: f, maxHz } = live.current;
    if (!svc) return;
    const entries = monitorEntries(airport.frequencies, maxHz);
    if (!entries.length) return;
    const vfoId = svc.activeVfoId;
    const scanner = svc.settings.scanner;
    const before = {
      source: scanner.source,
      list: scanner.list.map(e => ({ ...e })),
      running: svc.scanStatus?.state !== 'idle',
    };
    // The VFO's demodulator as it was: Airband below changes it.
    const vfoBefore = svc.vfos.find(v => v.id === vfoId);
    const demod = vfoBefore ? demodSnapshot(vfoBefore) : null;
    // The plan's own keys are refused while a scan runs.
    if (before.running) svc.stopScan('user');
    if (svc.vfos.find(v => v.id === vfoId)?.mode !== 'am') await svc.applyPreset('builtin:air', vfoId);
    svc.setScannerOption('list', entries);
    svc.setScannerOption('source', 'list');
    const result = await svc.startScan();
    eventBus.emit('sdrOpenSidePanel', { tab: 'scanner' });
    // Undo: the scan stopped, the old plan and the VFO's demodulator back,
    // and a scan that ran before started again. A scan that was paused or
    // holding restarts as a fresh sweep of its plan (accepted: the
    // service has no "resume where it was" across a plan change).
    const undo = () => {
      svc.stopScan('user');
      svc.setScannerOption('list', before.list);
      svc.setScannerOption('source', before.source);
      if (demod) restoreDemod(svc, vfoId, demod);
      if (before.running) svc.startScan();
    };
    const message = result?.ok
      ? tr('monitor.scanning', { count: entries.length, ident: airport.ident })
      : startErrorText(ts, result, vfoId, f, recordingScanBand(svc));
    toast(message, result?.ok ? 'info' : 'warning', 8000, { label: tr('monitor.undo'), onClick: undo }, { live: 'polite' });
  }, []);

  const onVfos = useCallback(airport => {
    const { service: svc, showToast: toast, t: tr, fmt: f, maxHz } = live.current;
    if (!svc) return;
    const entries = monitorEntries(airport.frequencies, maxHz);
    const fit = vfoFit(entries, { centreHz: svc.displayCentreHz(), rateHz: svc.effectiveRate(), vfoCount: svc.vfos.length });
    // The list was drawn for another capture or VFO count: say why nothing is added.
    if (!fit.add.length) {
      const why = fit.room === 0
        ? tr('monitor.vfosFull', { max: MAX_VFOS })
        : tr('monitor.vfosNone', { span: f.number(fit.spanHz / 1e6, 0, 2), width: f.number(fit.widthHz / 1e6, 0, 2) });
      toast(why, 'info', 6000, null, { live: 'polite' });
      return;
    }
    for (const entry of fit.add) {
      const freq = airport.frequencies.find(fr => fr.hz === entry.freqHz);
      const { bandwidth, stepHz } = airTuning(freq);
      svc.addVfo(entry.freqHz, 'am', { bandwidth, ...(stepHz ? { stepHz } : {}) });
    }
    toast(tr('monitor.added', { count: fit.add.length, ident: airport.ident }), 'info', 6000, null, { live: 'polite' });
  }, []);

  const list = av.list;
  const centreHz = settings?.captureCenterHz ?? 0;
  const rateHz = service?.effectiveRate() ?? settings?.sampleRate ?? 0;

  // The labels themselves are published by the result (useAviation) and
  // kept by the store while this body is hidden or gone.
  const toggleLabels = on => {
    setAviationLabelsShown(on);
    setLabelsOn(on);
  };

  const hintId = `${ids}-hint`;
  const problemId = `${ids}-problem`;
  const noteId = `${ids}-note`;
  const navId = `${ids}-navaids`;
  const invalid = av.problem?.key === 'noMatch';
  const date = av.sourceDate
    ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${av.sourceDate}T00:00:00Z`))
    : null;
  const submit = event => {
    event.preventDefault();
    av.find();
  };

  return (
    <div className={S.body} data-testid="sdr-aviation">
      <div className={S.notice}>
        <p className={S.noticeTitle}>{t('notice')}</p>
        <p className={S.noticeText}>{t('noticeText')}</p>
        <p className={S.credit}>{date ? t('attribution', { date }) : t('attributionNoDate')}</p>
      </div>

      <form role="search" className={S.search} onSubmit={submit}>
        <Input
          icon={Search}
          type="search"
          autoComplete="off"
          className={S.field}
          aria-label={t('search.label')}
          placeholder={t('search.placeholder')}
          aria-describedby={[invalid ? problemId : null, hintId].filter(Boolean).join(' ')}
          aria-invalid={invalid || undefined}
          value={av.text}
          onChange={event => av.setText(event.target.value)}
        />
        <Button type="submit" variant="secondary" className={S.find}>{t('search.submit')}</Button>
      </form>
      {av.problem && <p id={problemId} className={S.problem}>{t(av.problem.key, av.problem.values)}</p>}
      <p id={hintId} className={S.hint}>{t('hint')}</p>

      <div className={S.locate}>
        <Button
          size="sm"
          variant="ghost"
          icon={LocateFixed}
          aria-describedby={noteId}
          onClick={av.locate}
        >
          {t('useLocation')}
        </Button>
        {av.saved && (
          <Button size="sm" variant="ghost" icon={MapPin} aria-describedby={noteId} onClick={av.fromSaved}>
            {t('useSaved', { grid: av.saved.grid })}
          </Button>
        )}
      </div>
      <p id={noteId} className={S.hint}>{t('locationNote')}</p>

      <VisuallyHidden role="status" data-testid="sdr-aviation-status">{av.news}</VisuallyHidden>

      {av.status === 'error' && av.problem?.key !== 'loadFailed' && <p className={S.problem}>{t('loadFailed')}</p>}
      {av.status === 'loading' && !list && <p className={S.hint}>{t('loading')}</p>}

      {list && (
        <>
          <p className={S.results}>{t('results', { count: list.airports.length, place: placeName(t, av.origin) })}</p>
          <Switch className={S.labels} label={t('showLabels')} checked={labelsOn} onChange={toggleLabels} />
          <ul className={S.airports} aria-label={t('airports')}>
            {list.airports.map(entry => {
              const entries = monitorEntries(entry.airport.frequencies, caps.maxTuneHz);
              const fitted = vfoFit(entries, { centreHz, rateHz, vfoCount: vfos.length });
              const fit = {
                room: fitted.room, add: fitted.add.length, fits: fitted.fitting.length, n: fitted.n,
                spanHz: fitted.spanHz, widthHz: fitted.widthHz, vfoCount: vfos.length,
              };
              return (
                <li key={entry.airport.ident}>
                  <AirportCard entry={entry} scanCount={entries.length} fit={fit} onTune={onTuneFreq} onScan={onScan} onVfos={onVfos} />
                </li>
              );
            })}
          </ul>
          <h3 id={navId} className={S.sectionTitle}>{t('navaids.title')}</h3>
          {list.navaids.length > 0 ? (
            <ul className={S.navaids} aria-labelledby={navId}>
              {list.navaids.map(entry => (
                <NavaidRow key={`${entry.navaid.ident}|${entry.navaid.hz}`} entry={entry} onTune={onTuneNavaid} />
              ))}
            </ul>
          ) : <p className={S.hint}>{t('navaids.none')}</p>}
        </>
      )}
    </div>
  );
}
