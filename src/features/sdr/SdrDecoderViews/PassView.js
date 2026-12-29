'use client';

// App code (not a port).

import { memo, useEffect, useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import Field from '@/ui/Field/Field';
import { showOnce } from '../failureToast';
import S from './PassView.module.scss';

// Engineering constant, labelled as such in the copy: elements older
// than this give a warning.
const STALE_DAYS = 14;
const DAY_MS = 86_400_000;
// CelesTrak updates its elements every 2 hours: a set is not asked again
// within that (the service refuses it as `recent` anyway).
const FETCH_INTERVAL_MS = 7_200_000;
const utcTime = ms => new Date(ms).toISOString().slice(11, 16);

// The elements' state in words: the count, the oldest epoch's age, the warning.
const TleState = memo(function TleState({ tle, nowMs }) {
  const t = useTranslations('SdrDecoderMeteor');
  if (!tle || !(tle.count > 0)) return <p className={S.note}>{t('passes.noTle')}</p>;
  const days = Number.isFinite(tle.oldestEpochMs) && Number.isFinite(nowMs) ? Math.max(0, Math.floor((nowMs - tle.oldestEpochMs) / DAY_MS)) : null;
  return (
    <>
      <p className={S.note}>{days === null ? t('passes.tleCount', { count: tle.count }) : t('passes.tleAge', { count: tle.count, days })}</p>
      {days !== null && days > STALE_DAYS ? <p className={S.warn}>{t('passes.tleStale', { days: STALE_DAYS })}</p> : null}
    </>
  );
});

function TleForm({ tleText, fetchedAt, onSetTle, onFetchTle, showToast }) {
  const t = useTranslations('SdrDecoderMeteor');
  const [text, setText] = useState(tleText ?? '');
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);
  const [fetching, setFetching] = useState(false);
  const areaRef = useRef(null);
  const noteId = useId();
  // The fetch waits out the interval: from the stored fetch time, from a
  // `recent` answer's nextAtMs, or 2 h after any HTTP refusal (it counts).
  const [waitUntil, setWaitUntil] = useState(0);
  const nextAt = Math.max(waitUntil, fetchedAt ? Date.parse(fetchedAt) + FETCH_INTERVAL_MS || 0 : 0);
  // `freedAt`: the time up to which the wait is known to be over (mount, then each timer).
  const [freedAt, setFreedAt] = useState(() => Date.now());
  const blocked = nextAt > freedAt;
  useEffect(() => {
    if (!blocked) return undefined;
    const id = setTimeout(() => setFreedAt(nextAt), nextAt - Date.now());
    return () => clearTimeout(id);
  }, [blocked, nextAt]);
  const wait = t('passes.fetchWait', { time: utcTime(nextAt) });
  const [seen, setSeen] = useState(tleText);
  if (seen !== tleText) {
    setSeen(tleText);
    setText(tleText ?? '');
  }
  const answer = (result, from) => {
    if (result?.ok) {
      setError(null);
      setDone(t(from === 'fetch' ? 'passes.fetched' : 'passes.saved', { count: result.count }));
    } else {
      setDone(null);
      const reason = result?.reason;
      setError(t.has(`passes.errors.${reason}`) ? t(`passes.errors.${reason}`) : t('passes.errors.failed'));
      if (from === 'save') areaRef.current?.focus();
    }
  };
  const save = event => {
    event.preventDefault();
    answer(onSetTle(text.trim() === '' ? null : text), 'save');
  };
  // A refused fetch is one polite toast (the field's error is the paste's).
  const refuse = text => (showToast ? showOnce(showToast, 'sdrMeteor:tleFetch', text) : setError(text));
  const fetchNow = async () => {
    if (blocked) return refuse(wait);
    if (fetching) return;
    setFetching(true);
    let result;
    try {
      result = await onFetchTle();
    } catch {
      result = null;
    }
    setFetching(false);
    if (result?.ok) return answer(result, 'fetch');
    setDone(null);
    const reason = result?.reason === 'tooLong' ? 'answerTooLong' : result?.reason;
    if (reason === 'recent') setWaitUntil(result.nextAtMs || 0);
    if (reason === 'status') setWaitUntil(Date.now() + FETCH_INTERVAL_MS);
    refuse(t.has(`passes.errors.${reason}`) ? t(`passes.errors.${reason}`, { time: utcTime(result.nextAtMs || nextAt), status: result.status ?? '' }) : t('passes.errors.failed'));
  };
  return (
    <form className={S.form} onSubmit={save} noValidate>
      <Field label={t('passes.tleLabel')} hint={t('passes.tleHint')} error={error}>
        {p => (
          <textarea
            {...p}
            ref={areaRef}
            className={S.area}
            rows={4}
            value={text}
            spellCheck={false}
            autoComplete="off"
            onChange={event => {
              setText(event.target.value);
              if (error) setError(null);
            }}
          />
        )}
      </Field>
      <div className={S.row}>
        <Button type="submit" size="sm" variant="secondary">{t('passes.save')}</Button>
        {onFetchTle ? (
          <Button size="sm" variant="ghost" loading={fetching} aria-disabled={blocked || fetching || undefined} aria-describedby={noteId} onClick={fetchNow}>
            {t('passes.fetch')}
          </Button>
        ) : null}
      </div>
      {onFetchTle ? <p id={noteId} className={S.note}>{t('passes.fetchNote')}{blocked ? ` ${wait}` : ''}</p> : null}
      {done ? <p className={S.note} role="status">{done}</p> : null}
    </form>
  );
}

/**
 * Meteor-M passes: the Worker's pass table (next 24 h
 * from stream time, max elevation ≥ 10°) with its state, the receiver's
 * locator (the map's own control: the only position, never sent anywhere)
 * and the orbital elements, pasted (stored by the service) or, when the
 * service offers it, fetched on a press. Lazy: its own chunk.
 *
 * Props: `table` ({ columns, rows }), `receiver` (the snapshot's { grid } |
 * null), `tle` (the snapshot's { count, oldestEpochMs } | null), `receiverGrid`
 * and `onSetReceiver`, `tleText` (the stored text), `tleFetchedAt` (its fetch time, ISO, when fetched), `onSetTle(text | null)` →
 * { ok, count } | { ok: false, reason }, `onFetchTle?()` → Promise of the same, `showToast` (fetch refusals, polite),
 * `nowMs` (stream time of the last snapshot, for the elements' age), `labelledBy`;
 * `Table` and `Locator`: the card's DecoderTable and the map's LocatorForm,
 * handed in rather than imported (see LrptView: a new shared chunk otherwise).
 */
function PassView({ Table, Locator, table, receiver, tle, receiverGrid, onSetReceiver, tleText, tleFetchedAt, onSetTle, onFetchTle, showToast, nowMs, labelledBy }) {
  const t = useTranslations('SdrDecoderMeteor');
  const empty = !receiverGrid ? t('passes.needGrid') : !tle ? t('passes.needTle') : t('passes.none');
  return (
    <div className={S.root}>
      <Locator receiver={receiverGrid} onSetReceiver={onSetReceiver} prompt={t('passes.needGrid')} />
      <TleState tle={tle} nowMs={nowMs} />
      {onSetTle ? <TleForm tleText={tleText} fetchedAt={tleFetchedAt} onSetTle={onSetTle} onFetchTle={onFetchTle} showToast={showToast} /> : null}
      <p className={S.note}>{t('passes.minEl')}</p>
      <Table columns={table?.columns} rows={receiver ? table?.rows : []} labelledBy={labelledBy} emptyText={empty} />
    </div>
  );
}

export default memo(PassView);
