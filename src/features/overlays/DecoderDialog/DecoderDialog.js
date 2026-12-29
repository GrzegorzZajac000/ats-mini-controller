'use client';

import { AudioWaveform, Copy, Download, Headphones, ImageDown, Info, Trash2 } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import Waterfall from '@/components/DecoderPanel/Waterfall';
import useDecoderControls, {
  DECODER_MAX_FREQ, DECODER_MODES, RTTY_BAUDS, RTTY_SHIFTS,
} from '@/hooks/overlays/useDecoderControls';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import EmptyState from '@/ui/EmptyState/EmptyState';
import Field from '@/ui/Field/Field';
import Input from '@/ui/Input/Input';
import Readout, { ReadoutList } from '@/ui/Readout/Readout';
import Select from '@/ui/Select/Select';
import Switch from '@/ui/Switch/Switch';
import Tabs, { TabPanel } from '@/ui/Tabs/Tabs';
import S from './DecoderDialog.module.scss';

const clamp = (value, min, fallback) => Math.max(min, Math.min(DECODER_MAX_FREQ, Number(value) || fallback));
const FT8_LINE = /^(\d\d:\d\d:\d\d)\s+(\d+) Hz\s+(.*)$/;
const SCALE = ['0', '800', '1 600', '2 400', '3 200 Hz'];

// The UTC wall clock for the FT8 slot line, ticking once a second while shown.
function useUtcSeconds(active) {
  const [now, setNow] = useState(null);
  useEffect(() => {
    if (!active) return undefined;
    const tick = () => setNow(new Date().toISOString().slice(11, 19));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

/**
 * Digital decoder (CW / RTTY / FT8 / SSTV, experimental): the radio's audio decoded in the browser.
 * Logic in useDecoderControls (shared with the current UI); the waterfall is
 * the same canvas, with the frequency also typed in a field. Decoded text is
 * a role="log" (FT8 as time / audio / message rows); slot and image progress
 * are progress bars with a polite status line. The copy, download and clear
 * actions sit in the dialog footer with the radio hint.
 */
export default function DecoderDialog({ open, onClose, audioStreamRef, onOpenSound }) {
  const t = useTranslations('DecoderPanel');
  const to = useTranslations('Controller.overlays.decoder');
  const ids = useId();
  // Destructured, not held as one object: the result carries refs, and the
  // React compiler's lint treats every field of a ref-holding object as a ref.
  const {
    audioState, sampleRate, analyserRef, text, stats, clearText, running,
    mode, setMode, cwPitch, setCwPitch, rttyBaud, setRttyBaud, rttyShift, setRttyShift,
    rttyCenter, setRttyCenter, rttyReverse, setRttyReverse,
    copied, sstvCanvasRef, textAreaRef, onTextScroll, onPickFreq,
    copyText, downloadText, saveSstvPng, markerFreq,
  } = useDecoderControls({ active: open, audioStreamRef });
  const utc = useUtcSeconds(open && running && mode === 'ft8');

  const snr = stats.snrDb != null ? Math.max(0, Math.round(stats.snrDb)) : 0;
  const slotPct = Math.round((stats.ft8SlotProgress ?? 0) * 100);
  const sstvReceiving = stats.sstvState === 'image';
  let signalLine = '';
  if (running && mode === 'ft8') signalLine = stats.ft8Busy ? t('ft8Decoding') : to('ft8Listening', { pct: slotPct });
  else if (running && mode === 'sstv') {
    signalLine = sstvReceiving
      ? t('sstvReceiving', { mode: stats.sstvMode ?? '?', line: stats.sstvLine ?? 0, total: stats.sstvTotal ?? 0 })
      : stats.sstvComplete ? t('sstvComplete', { mode: stats.sstvMode ?? '?' }) : t('sstvWaiting');
  }

  const waterfall = (
    <div className={S.waterfall}>
      <Waterfall
        analyserRef={analyserRef}
        sampleRate={sampleRate}
        maxFreq={DECODER_MAX_FREQ}
        markerFreq={markerFreq}
        onPickFreq={markerFreq != null ? onPickFreq : null}
        markerSpread={mode === 'rtty' ? rttyShift : 0}
        showScale={false}
        label={t('waterfallLabel')}
      />
      <div className={S.scale} aria-hidden="true">{SCALE.map(s => <span key={s}>{s}</span>)}</div>
      {markerFreq != null && <p className={S.hint}>{mode === 'rtty' ? to('markerHintRtty') : to('markerHint')}</p>}
    </div>
  );

  const textLog = (
    <div
      ref={textAreaRef}
      className={S.log}
      role="log"
      aria-live="polite"
      aria-label={t('decodedLabel')}
      tabIndex={0}
      onScroll={onTextScroll}
    >
      {text || <span className={S.placeholder}>{t('waiting')}</span>}
    </div>
  );

  const ft8Rows = text.split('\n').filter(Boolean).map(line => FT8_LINE.exec(line) ?? [line, '', '', line]);
  const ft8Log = (
    <div ref={textAreaRef} className={S.table} role="log" aria-live="polite" aria-label={t('decodedLabel')} tabIndex={0} onScroll={onTextScroll}>
      <div className={S.tableHead} aria-hidden="true">
        <span>{to('colUtc')}</span><span>{to('colAudio')}</span><span>{to('colMessage')}</span>
      </div>
      {ft8Rows.length === 0 && <span className={S.placeholder}>{t('waiting')}</span>}
      {ft8Rows.map(([, time, hz, message], i) => (
        <div key={i} className={S.tableRow}>
          <span className={S.muted}>{time}</span>
          <span className={S.muted}>{hz ? `${Number(hz).toLocaleString('en').replace(',', ' ')} Hz` : ''}</span>
          <span>{message}</span>
        </div>
      ))}
    </div>
  );

  const panels = {
    cw: (
      <>
        {waterfall}
        <div className={S.settings}>
          <Field label={t('cwPitch')} className={S.narrow}>
            {p => <Input {...p} type="number" min={200} max={DECODER_MAX_FREQ} step={10} value={cwPitch} onChange={e => setCwPitch(clamp(e.target.value, 200, 700))} />}
          </Field>
          <ReadoutList className={S.readouts}>
            <Readout label={to('snr')} value={to('snrValue', { snr })} />
            <Readout label={to('speed')} value={to('wpm', { wpm: stats.wpm ?? '—' })} />
          </ReadoutList>
        </div>
        {textLog}
      </>
    ),
    rtty: (
      <>
        {waterfall}
        <div className={S.settings}>
          <Field label={t('rttyBaud')} className={S.compact}>
            {p => (
              <Select {...p} value={rttyBaud} onChange={e => setRttyBaud(Number(e.target.value))}>
                {RTTY_BAUDS.map(b => <option key={b} value={b}>{b}</option>)}
              </Select>
            )}
          </Field>
          <Field label={t('rttyShift')} className={S.compact}>
            {p => (
              <Select {...p} value={rttyShift} onChange={e => setRttyShift(Number(e.target.value))}>
                {RTTY_SHIFTS.map(s => <option key={s} value={s}>{s} Hz</option>)}
              </Select>
            )}
          </Field>
          <Field label={t('rttyCenter')} className={S.compact}>
            {p => <Input {...p} type="number" min={400} max={DECODER_MAX_FREQ} step={5} value={rttyCenter} onChange={e => setRttyCenter(clamp(e.target.value, 400, 2210))} />}
          </Field>
          <Switch checked={rttyReverse} onChange={setRttyReverse} label={t('rttyReverse')} className={S.reverse} />
          <ReadoutList className={S.readouts}>
            <Readout label={to('snr')} value={to('snrValue', { snr })} />
          </ReadoutList>
        </div>
        {textLog}
      </>
    ),
    ft8: (
      <>
        {waterfall}
        <div className={S.slot}>
          <p className={S.signal} aria-live="polite">{signalLine}</p>
          <div className={S.bar} role="progressbar" aria-label={to('slotLabel')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={slotPct}>
            <span style={{ width: `${slotPct}%` }} />
          </div>
          {utc && <span className={S.clock}>{to('utc', { time: utc })}</span>}
        </div>
        <p className={S.info}>
          <Info className={S.infoIcon} aria-hidden="true" />
          <span>{t('ft8Info')} {to('ft8Clock')}</span>
        </p>
        {ft8Log}
      </>
    ),
    sstv: (
      <>
        {waterfall}
        <div className={S.slot}>
          <p className={S.signal} aria-live="polite">{signalLine}</p>
          {sstvReceiving && stats.sstvTotal > 0 && (
            <div className={S.bar} role="progressbar" aria-label={to('imageLabel')} aria-valuemin={0} aria-valuemax={stats.sstvTotal} aria-valuenow={stats.sstvLine ?? 0}>
              <span style={{ width: `${(100 * (stats.sstvLine ?? 0)) / stats.sstvTotal}%` }} />
            </div>
          )}
        </div>
        <div className={S.sstv}>
          <canvas ref={sstvCanvasRef} width={320} height={256} className={S.sstvCanvas} role="img" aria-label={t('sstvImageLabel')} />
          <div className={S.sstvInfo}>
            <p className={S.info}>{t('sstvInfo')}</p>
            <ReadoutList className={S.sstvReadouts}>
              <Readout label={to('sstvMode')} value={stats.sstvMode ?? '—'} />
              <Readout label={to('sstvLine')} value={stats.sstvTotal ? to('lineValue', { line: stats.sstvLine ?? 0, total: stats.sstvTotal }) : '—'} />
            </ReadoutList>
            <Button icon={ImageDown} onClick={saveSstvPng}>{t('savePng')}</Button>
          </div>
        </div>
      </>
    ),
  };

  const noAudio = (
    <EmptyState
      className={S.empty}
      icon={Headphones}
      title={audioState === 'starting' ? t('audioStarting') : to('noAudioTitle')}
      description={audioState === 'starting' ? undefined : to('noAudioBody')}
      action={audioState !== 'starting' && <Button variant="primary" icon={Headphones} onClick={onOpenSound}>{t('connectAudio')}</Button>}
    />
  );

  const textActions = running && mode !== 'sstv';
  const footer = (
    <>
      <p className={S.footerHint}>{t(`radioHint.${mode}`)}</p>
      {textActions && (
        <div className={S.actions}>
          <Button variant="ghost" icon={Copy} disabled={!text} onClick={copyText}>{copied ? t('copied') : t('copy')}</Button>
          <Button variant="ghost" icon={Download} disabled={!text} onClick={downloadText}>{t('downloadTxt')}</Button>
          <Button variant="ghost" icon={Trash2} disabled={!text} onClick={clearText}>{t('clear')}</Button>
        </div>
      )}
    </>
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={to('title')}
      titleIcon={AudioWaveform}
      headerExtra={<Badge tone="info">{to('experimental')}</Badge>}
      size="lg"
      className={S.dialog}
      footer={footer}
    >
      <Tabs
        label={to('modes')}
        tabs={DECODER_MODES.map(value => ({ value, label: t(`modes.${value}`) }))}
        value={mode}
        onChange={setMode}
        idBase={ids}
      />
      <p className={S.description}>{to('description')}</p>
      {DECODER_MODES.map(value => (
        <TabPanel key={value} idBase={ids} value={value} active={mode === value} className={S.panel} data-track-area="decoder">
          {mode === value && (running ? panels[value] : noAudio)}
        </TabPanel>
      ))}
    </Dialog>
  );
}
