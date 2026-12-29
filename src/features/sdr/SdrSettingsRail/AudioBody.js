'use client';

import { useEffect, useRef, useState } from 'react';
import { Headphones, Volume2, VolumeX } from 'lucide-react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { AUDIO_FILTERS, TONE_MAX_DB, TONE_MIN_DB, vfoColourToken } from '@/sdr/tuning';
import IconButton from '@/ui/IconButton/IconButton';
import Input from '@/ui/Input/Input';
import Select from '@/ui/Select/Select';
import { useSdr } from '../SdrProvider/SdrProvider';
import { RailGroup, RailRow, RailSlider, RailSwitch } from './RailRow';
import R from './RailRow.module.scss';
import { useSdrFormat } from '../useSdrFormat';
import S from './AudioBody.module.scss';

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
  const parsed = Number.parseFloat(String(text).replace('−', '-').replace(',', '.').replace('+', ''));
  return Number.isFinite(parsed) ? parsed : null;
};

const BAR_COUNT = 24;
const VOLUME_STEP = 5;

/**
 * The master-bus mini spectrum (aria-hidden decoration): 24 log bars from
 * the service's sdrAudioSpectrum events (~20 fps, never through React
 * state). Silent while idle — no stream, no bars.
 */
function AudioSpectrum() {
  const canvasRef = useRef(null);
  const barsRef = useRef(new Float32Array(BAR_COUNT));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    let raf = 0;
    let dirty = false;
    const draw = () => {
      raf = 0;
      if (!dirty) return;
      dirty = false;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const { clientWidth: w, clientHeight: h } = canvas;
      if (w === 0 || h === 0) return;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      // Theme-aware bar colour via the canvas's own `color` (cached per
      // frame; the token flips with the theme for free).
      ctx.fillStyle = getComputedStyle(canvas).color || '#5DD68B';
      const bars = barsRef.current;
      const gap = 2;
      const bw = (w - gap * (BAR_COUNT - 1)) / BAR_COUNT;
      for (let b = 0; b < BAR_COUNT; b++) {
        const bh = Math.max(2, bars[b] * h);
        ctx.fillRect(b * (bw + gap), h - bh, bw, bh);
      }
    };
    const onSpectrum = next => {
      if (next?.length !== BAR_COUNT) return;
      barsRef.current = next;
      dirty = true;
      if (!raf) raf = requestAnimationFrame(draw);
    };
    eventBus.on('sdrAudioSpectrum', onSpectrum);
    return () => {
      eventBus.off('sdrAudioSpectrum', onSpectrum);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  return <canvas ref={canvasRef} className={S.spectrum} aria-hidden="true" />;
}

/**
 * The Audio section body on the rail's grid, in three
 * groups: the output (master volume, output device), the tone (master
 * filter, bass and treble, the mini spectrum) and the per-VFO mute/solo
 * rows. Background play and Wake Lock moved to Preferences
 * (PreferencesDialog.js). Explanations sit in the rows'
 * tips. A setting this browser cannot honour stays on screen and
 * focusable, aria-disabled, with the reason as its state line.
 */
export default function AudioBody() {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrAudio');
  const { service, settings, vfos } = useSdr();
  const [outputs, setOutputs] = useState([]);
  const routingSupported = service.isOutputRoutingSupported();

  useEffect(() => {
    let live = true;
    const load = async () => {
      const list = await service.listAudioOutputs();
      if (live) setOutputs(list);
    };
    load();
    globalThis.navigator?.mediaDevices?.addEventListener?.('devicechange', load);
    return () => {
      live = false;
      globalThis.navigator?.mediaDevices?.removeEventListener?.('devicechange', load);
    };
  }, [service]);

  return (
    <div className={S.body}>
      <RailGroup caption={t('group.output')}>
        {/* The slider's own -/+ buttons are the single-pointer alternative
            to dragging (WCAG 2.5.7); on a 0-100 scale a step of 1 is too
            small to be of use, so a press moves by 5 while the range keeps
            arrow-key steps of 1. */}
        <RailSlider
          id="sdr-audio-volume"
          label={t('vol.label')}
          min={0}
          max={100}
          step={1}
          value={settings.volume}
          onChange={(value, source) => {
            if (source === 'range') service.setVolume(value);
            else service.setVolume(settings.volume + (source === 'increase' ? VOLUME_STEP : -VOLUME_STEP));
          }}
          valueText={t('vol.value', { v: settings.volume })}
        />
        <RailRow
          id="sdr-audio-output"
          label={t('out.label')}
          tip={t('out.tip')}
          state={routingSupported ? null : t('out.unsupported')}
        >
          {({ id, describedBy }) => (
            <Select
              id={id}
              value={settings.outputDeviceId}
              aria-describedby={describedBy}
              aria-disabled={routingSupported ? undefined : 'true'}
              onChange={event => { if (routingSupported) service.setOutputDeviceId(event.target.value); }}
            >
              <option value="default">{t('out.default')}</option>
              {outputs.filter(o => o.deviceId !== 'default').map((o, i) => (
                <option key={o.deviceId} value={o.deviceId}>
                  {o.label || t('out.numbered', { n: i + 1 })}
                </option>
              ))}
            </Select>
          )}
        </RailRow>
      </RailGroup>

      <RailGroup caption={t('group.tone')}>
        <RailRow id="sdr-audio-filter" label={t('filter.label')} tip={t('filter.tip')}>
          {({ id, describedBy }) => (
            <Select
              id={id}
              value={settings.audioFilter}
              aria-describedby={describedBy}
              onChange={event => service.setAudioFilter(event.target.value)}
            >
              {AUDIO_FILTERS.map(preset => (
                <option key={preset} value={preset}>{t(`filter.${preset}`)}</option>
              ))}
            </Select>
          )}
        </RailRow>
        {[['bass', settings.bassDb, value => service.setBassDb(value)], ['treble', settings.trebleDb, value => service.setTrebleDb(value)]].map(([key, value, set]) => (
          <RailRow key={key} id={`sdr-audio-${key}`} label={t(`${key}.label`)} layout="beside" tip={t(`${key}.tip`)}>
            {({ id, describedBy }) => (
              <CommittedNumber
                id={id}
                value={value}
                format={v => fmt.plus(v, 0)}
                parse={parseDecimal}
                clamp={v => Math.max(TONE_MIN_DB, Math.min(TONE_MAX_DB, Math.round(v)))}
                onCommit={set}
                aria-describedby={describedBy}
                end={<span className={S.unit}>{t('db')}</span>}
                className={R.compact}
              />
            )}
          </RailRow>
        ))}
        <AudioSpectrum />
      </RailGroup>

      <RailGroup caption={t('perVfo.label')} captionId="sdr-audio-pervfo">
        <ul className={S.vfoList} aria-labelledby="sdr-audio-pervfo">
          {vfos.map(vfo => (
            <li key={vfo.id} className={S.vfoRow}>
              <span
                className={S.dot}
                style={{ backgroundColor: `var(${vfoColourToken(vfo.id)})` }}
                aria-hidden="true"
              />
              <span className={S.vfoName}>
                VFO {vfo.id} · {fmt.freqMhz(vfo.freqHz)}
              </span>
              <IconButton
                icon={vfo.muted ? VolumeX : Volume2}
                label={t('perVfo.mute', { id: vfo.id })}
                pressed={vfo.muted}
                onClick={() => service.setVfoMuted(vfo.id, !vfo.muted)}
              />
              <IconButton
                icon={Headphones}
                label={t('perVfo.solo', { id: vfo.id })}
                pressed={vfo.solo}
                onClick={() => service.setVfoSolo(vfo.id, !vfo.solo)}
              />
            </li>
          ))}
        </ul>
      </RailGroup>
    </div>
  );
}
