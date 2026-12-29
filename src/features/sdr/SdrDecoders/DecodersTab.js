'use client';

// App code (not a port).

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { SDR_STATUS } from '@/sdr/status';
import Button from '@/ui/Button/Button';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { showOnce } from '../failureToast';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useSdrFormat } from '../useSdrFormat';
import AddDecoderMenu from './AddDecoderMenu';
import DecoderCard, { statusText } from './DecoderCard';
import { useDecoderRuns } from './useDecoders';
import S from './DecodersTab.module.scss';

// A status worth one announcement: the first decode of a run, and every move
// into or out of a state that stops it decoding. Listening ↔ decoding later
// on is a keyed transmitter's rhythm, not news (never a ticking region).
const NEWS = new Set(['outside', 'unsupported', 'error']);

const focusAdd = root => root?.querySelector('[data-sdr-decoders-add] button')?.focus();

/**
 * The Output bar's Decoders tab (mounted only while the tab is
 * active, through ONE inline dynamic() in SdrCenterColumn): "Add decoder",
 * then a card per run. Every unawaited service call is guarded: a start never
 * rejects (it answers a reason, shown as one polite toast), and the first
 * start asks for the responsibility notice and
 * starts once it is acknowledged. A plain line under "Add decoder" says
 * the same in short.
 *
 * `freqHz`: "Decode here"'s frequency (sdrOpenDecoders), where the iq
 * decoders start; null = the active VFO's. `onClearFreq` forgets it.
 *
 * Focus never lands on <body>: Stop moves it to "Add decoder" before the
 * card goes, and a card that leaves by itself (its VFO removed) while focus
 * is inside hands it there too. A run that stops without the user's Stop
 * says so in a polite toast (never silent).
 */
export default function DecodersTab({ freqHz = null, onClearFreq, onNotice }) {
  const t = useTranslations('SdrDecoders');
  const fmt = useSdrFormat();
  const { service, status, activeVfo, vfos, settings } = useSdr();
  const { toast: { showToast } } = useDeviceControlContext();
  const runs = useDecoderRuns();
  const running = status === SDR_STATUS.RUNNING && service !== null;
  const items = service?.listDecoders?.({ freqHz }) ?? [];
  const infoById = new Map(items.map(item => [item.id, item]));
  const nameOf = useCallback(item => t(`names.${item?.titleKey ?? 'probe'}`), [t]);
  const rootRef = useRef(null);
  // The status region (written, not rendered: one announcement per change).
  const sayRef = useRef(null);

  const refuse = (item, reason) => {
    const known = ['notRunning', 'unknown', 'running', 'limit', 'rate', 'mode', 'outside', 'noVfo', 'notice', 'hopping', 'span', 'max', 'duplicate'];
    const needs = item.needs ?? {};
    // A captureIq entry takes one exact rate.
    const key = reason === 'rate' && item.tap === 'captureIq' ? 'rateExact' : known.includes(reason) ? reason : 'failed';
    const rate = (key === 'rateExact' ? fmt.rateExact : fmt.rate)(Math.max(needs.minCaptureRateHz ?? 0, item.tap === 'iq' || item.tap === 'captureIq' ? Math.max(needs.rateHz ?? 0, item.tap === 'iq' ? needs.bwHz ?? 0 : 0) : 0));
    // A capture entry outside says where to centre the capture.
    const fixed = item.tap === 'capture' && key === 'outside' && Number.isFinite(needs.fixedHz);
    showOnce(showToast, `sdrDecoders:${item.id}:${key}`, fixed
      ? t('refused.centreOn', { name: nameOf(item), freq: fmt.freqMhzExact(needs.fixedHz) })
      : t(`refused.${key}`, { name: nameOf(item), rate, freq: fmt.freqMhzExact(freqHz ?? activeVfo?.freqHz ?? 0), max: needs.channels?.max ?? 0, span: fmt.compactHz(needs.channels?.spanHz ?? 0) }));
  };

  // The capture taps read the capture at a frequency, as iq does.
  const targetFor = item => (item.tap === 'iq' || item.tap === 'capture' || item.tap === 'captureIq'
    ? { kind: 'freq', freqHz: item.needs?.fixedHz ?? freqHz ?? activeVfo?.freqHz }
    : { kind: 'vfo', vfoId: activeVfo?.id });

  // CW starts at the VFO's own CW pitch.
  const startSettings = (item, target) => {
    const vfo = target?.kind === 'vfo' ? vfos.find(v => v.id === target.vfoId) : null;
    const pitch = vfo?.cwPitchHz;
    return item.settings?.some(row => row.key === 'pitchHz') && Number.isFinite(pitch) ? { pitchHz: pitch } : {};
  };

  // "Decode here" on a running multi-channel entry adds a channel; a
  // channel's Remove takes one away. Both answer at once (no promise).
  const setChannels = (item, freqsHz, freqHz, added) => {
    let result;
    try {
      result = service.setDecoderChannels(item.id, freqsHz);
    } catch {
      result = { ok: false, reason: 'failed' };
    }
    const name = nameOf(item);
    const freq = fmt.freqMhzExact(freqHz);
    const max = item.needs?.channels?.max ?? 0;
    if (result?.ok) {
      showOnce(showToast, `sdrDecoders:${item.id}:${added ? 'added' : 'removed'}:${freqHz}`, t(added ? 'channelAdded' : 'channelRemoved', { name, freq }), 'info');
    } else {
      const key = ['span', 'max', 'duplicate', 'notRunning'].includes(result?.reason) ? result.reason : 'failed';
      showOnce(showToast, `sdrDecoders:${item.id}:${key}`, t(`refused.${key}`, { name, freq, max, span: fmt.compactHz(item.needs?.channels?.spanHz ?? 0) }));
    }
  };
  const channelsOf = run => (run?.channels ?? []).map(c => c.freqHz);
  // The card's Remove stays one stable callback (the cards are memo'd).
  const chanRef = useRef(null);
  useLayoutEffect(() => {
    chanRef.current = { runs, infoById, setChannels };
  });
  const removeChannel = useCallback((id, freqHz) => {
    const now = chanRef.current;
    const run = now?.runs.find(r => r.id === id);
    const item = now?.infoById.get(id);
    if (!run || !item) return;
    now.setChannels(item, channelsOf(run).filter(hz => hz !== freqHz), freqHz, false);
  }, []);

  const start = async (item, target = targetFor(item)) => {
    if (!service) return;
    const run = runs.find(r => r.id === item.id);
    if (run && item.needs?.channels && target?.kind === 'freq') {
      setChannels(item, [...channelsOf(run), target.freqHz], target.freqHz, true);
      return;
    }
    let result;
    try {
      result = await service.startDecoder(item.id, target, { settings: startSettings(item, target) });
    } catch {
      result = { ok: false, reason: 'failed' };
    }
    if (result?.ok) return;
    if (result?.reason === 'notice') {
      // The notice is the host's (SdrCenterColumn): "I understand" stores
      // the acknowledgement and retries this start; Cancel starts nothing.
      // The window that asked (the PiP Output window or the page)
      // gets the notice, and focus goes back to its own Add decoder.
      const root = rootRef.current;
      onNotice?.({
        name: nameOf(item),
        doc: root?.ownerDocument ?? null,
        returnFocus: () => focusAdd(root),
        onAccept: () => {
          service.acknowledgeDecoderNotice();
          start(item, target);
        },
      });
      return;
    }
    refuse(item, result?.reason);
  };

  // The user's own Stops: their card leaves without a toast.
  const userStops = useRef(new Set());
  const stop = useCallback(id => {
    userStops.current.add(id);
    focusAdd(rootRef.current);
    const result = service?.stopDecoder?.(id);
    if (result && !result.ok) userStops.current.delete(id);
  }, [service]);

  // Transitions: the announcement (once per change worth it), the toast for
  // a run that stopped by itself, and focus out of a card that went.
  // A run already running when the tab mounts (a trip to another tab, the
  // language switch's remount) is known: its first decode is not news again.
  const seen = useRef(null);
  if (seen.current === null) {
    seen.current = new Map(runs.map(run => [run.id, { status: run.status, partly: run.reason === 'partlyOutside', decoded: run.status === 'decoding' }]));
  }
  const latest = useRef(null);
  useLayoutEffect(() => {
    latest.current = { running, nameOf, infoById, showToast, t, fmt };
  });
  useEffect(() => {
    const now = latest.current;
    const prev = seen.current;
    const next = new Map();
    let news = '';
    for (const run of runs) {
      const before = prev.get(run.id);
      const partly = run.reason === 'partlyOutside';
      const entry = { status: run.status, partly, decoded: (before?.decoded ?? false) || run.status === 'decoding' };
      next.set(run.id, entry);
      const firstDecode = run.status === 'decoding' && !before?.decoded;
      const moved = before && ((before.status !== run.status && (NEWS.has(run.status) || NEWS.has(before.status))) || before.partly !== partly);
      if (firstDecode || moved) {
        news = now.t('announce', { name: now.nameOf(run), status: statusText(now.t, now.fmt, run, now.infoById.get(run.id)) });
      }
    }
    for (const [id] of prev) {
      if (next.has(id)) continue;
      if (userStops.current.delete(id)) continue;
      if (now.running) {
        showOnce(now.showToast, `sdrDecoders:${id}:stopped`, now.t('stopped', { name: now.nameOf(now.infoById.get(id) ?? { titleKey: id }) }), 'info');
      }
    }
    seen.current = next;
    if (news && sayRef.current) sayRef.current.textContent = news;
  }, [runs]);

  // A card that leaves under focus (React drops it, and no blur follows):
  // focus to "Add decoder". Where focus last went is tracked document-wide.
  const inCard = useRef(false);
  useEffect(() => {
    const onIn = event => {
      const root = rootRef.current;
      inCard.current = Boolean(root?.contains(event.target) && event.target.closest?.('[data-decoder-id]'));
    };
    document.addEventListener('focusin', onIn);
    return () => document.removeEventListener('focusin', onIn);
  }, []);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (inCard.current && (!active || active === document.body)) {
      inCard.current = false;
      focusAdd(rootRef.current);
    }
  }, [runs]);

  const targetText = run => {
    if (run.target?.kind === 'vfo') {
      const vfo = vfos.find(v => v.id === run.target.vfoId);
      return t('card.target.vfo', { id: run.target.vfoId, freq: vfo ? fmt.freqMhz(vfo.freqHz) : '—' });
    }
    const freqs = run.target?.kind === 'freqs' ? run.target.freqsHz : null;
    if (freqs && freqs.length > 1) return t('card.target.freqs', { count: freqs.length, list: freqs.map(hz => fmt.freqMhzExact(hz)).join(' · ') });
    return t('card.target.freq', { freq: fmt.freqMhzExact(freqs?.[0] ?? run.target?.freqHz ?? 0) });
  };
  const receiverGrid = settings?.decoders?.receiverGrid ?? null;
  const setReceiver = useCallback(grid => { service?.setDecoderReceiver?.(grid); }, [service]);
  // The stored orbital elements, pasted (or fetched on a press) in the pass view.
  const tleText = settings?.decoders?.tle?.text ?? '';
  const setTle = useCallback(text => service?.setDecoderTle?.(text) ?? { ok: false }, [service]);
  const canFetch = typeof service?.fetchDecoderTle === 'function';
  const fetchTle = useCallback(() => service.fetchDecoderTle(), [service]);
  const setRunSettings = useCallback((id, patch) => { service?.setDecoderSettings?.(id, patch); }, [service]);
  // Listen on a run; a refusal is one polite toast.
  const setListen = useCallback((id, on) => {
    const result = service?.setDecoderListen?.(id, on);
    const now = latest.current;
    if (result && result.ok === false && now) {
      showOnce(now.showToast, `sdrDecoders:${id}:listen`, now.t('listenRefused', { name: now.nameOf(now.infoById.get(id) ?? { titleKey: id }) }), 'info');
    }
  }, [service]);

  return (
    <div ref={rootRef} className={S.root} data-testid="sdr-decoders">
      <div className={S.head}>
        <AddDecoderMenu
          items={items}
          activeVfo={activeVfo}
          iqFreqHz={freqHz}
          runs={runs}
          notRunning={!running}
          onStart={item => { start(item); }}
        />
        {freqHz !== null && (
          <p className={S.decodeAt}>
            <span>{t('decodeAt', { freq: fmt.freqMhzExact(freqHz) })}</span>
            <Button variant="ghost" size="sm" onClick={onClearFreq}>{t('useActive')}</Button>
          </p>
        )}
      </div>
      <p className={S.responsibility}>{t('responsibility')}</p>
      {runs.length === 0 ? (
        <p className={S.empty}>{t('empty')}</p>
      ) : (
        <ul className={S.cards}>
          {runs.map(run => {
            const info = infoById.get(run.id);
            return (
              <li key={run.id}>
                <DecoderCard
                  run={run}
                  info={info}
                  name={nameOf(info ?? run)}
                  target={targetText(run)}
                  receiverGrid={receiverGrid}
                  onSetReceiver={setReceiver}
                  tleText={tleText}
                  tleFetchedAt={settings?.decoders?.tle?.fetched?.at}
                  onSetTle={setTle}
                  onFetchTle={canFetch ? fetchTle : undefined}
                  showToast={showToast}
                  onStop={stop}
                  onSettings={setRunSettings}
                  onListen={setListen}
                  onRemoveChannel={removeChannel}
                />
              </li>
            );
          })}
        </ul>
      )}
      <VisuallyHidden ref={sayRef} role="status" />
    </div>
  );
}
