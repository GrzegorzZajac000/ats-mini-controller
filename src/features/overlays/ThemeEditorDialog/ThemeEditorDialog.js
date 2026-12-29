'use client';

import { Download, Monitor, Palette, Upload } from 'lucide-react';
import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import rgb565ToRgb from '@/functions/rgb565ToRgb';
import rgbToHex from '@/functions/rgbToHex';
import useThemeEditor from '@/hooks/overlays/useThemeEditor';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import EmptyState from '@/ui/EmptyState/EmptyState';
import S from './ThemeEditorDialog.module.scss';

const pad2 = n => String(n).padStart(2, '0');

/**
 * The radio's colour theme: the latest
 * screenshot as the preview, get / preview on radio / export, the theme
 * string, and the 44 colour slots as native colour inputs (keyboard and
 * screen-reader operable; each labelled with its slot number and value).
 * Changes reach the radio only through "Preview on radio". Absent on a
 * firmware with no theme protocol (the opener hides its button too).
 */
export default function ThemeEditorDialog({ open, onClose, connected }) {
  const t = useTranslations('Controller.overlays.theme');
  const tm = useTranslations('ThemeEditorModal');
  const ids = useId();
  const { screenshot } = useDeviceControlContext();
  const {
    themeColors, rawThemeString, setRawThemeString, firmwareType, capabilities,
    getTheme, previewTheme, setColor, loadThemeString, exportTheme,
  } = useThemeEditor({ open, connected });

  if (!capabilities.theme) return null;

  const hasColors = themeColors.length > 0;
  const previewWaiting = connected && hasColors && !firmwareType;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('title')}
      titleIcon={Palette}
      size="lg"
      className={S.dialog}
      footer={(
        <>
          <p className={S.footerNote}>{t('footer')}</p>
          <Button variant="primary" onClick={onClose}>{t('done')}</Button>
        </>
      )}
    >
      <div className={S.columns}>
        <div className={S.side}>
          <h3 className={S.overline}>{t('preview')}</h3>
          <div className={S.preview}>
            {screenshot.screenshot
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={screenshot.screenshot} alt={t('previewAlt')} width={320} height={170} className={S.previewImage} />
              : <p className={S.previewEmpty}>{t('previewEmpty')}</p>}
          </div>
          <Button icon={Download} fullWidth disabled={!connected} onClick={getTheme}>{t('getCurrent')}</Button>
          <Button
            icon={Monitor}
            fullWidth
            disabled={!connected || !hasColors || !firmwareType}
            aria-describedby={previewWaiting ? `${ids}-waiting` : undefined}
            onClick={previewTheme}
          >
            {t('previewOnRadio')}
          </Button>
          {previewWaiting && <p id={`${ids}-waiting`} className={S.note}>{tm('previewWaitingTitle')}</p>}
          <Button icon={Upload} fullWidth disabled={!hasColors} onClick={exportTheme}>{t('export')}</Button>
          <div className={S.field}>
            <label htmlFor={`${ids}-string`} className={S.label}>{t('themeString')}</label>
            <textarea
              id={`${ids}-string`}
              className={S.textarea}
              value={rawThemeString}
              onChange={e => setRawThemeString(e.target.value)}
              placeholder={tm('themeStringPlaceholder')}
              rows={3}
              spellCheck={false}
            />
          </div>
          <Button variant="ghost" className={S.load} disabled={!rawThemeString} onClick={loadThemeString}>{t('load')}</Button>
        </div>

        <section className={S.colours} aria-labelledby={`${ids}-colours`}>
          <div className={S.coloursHeader}>
            <h3 id={`${ids}-colours`} className={S.heading}>{t('colours')}</h3>
            {hasColors && <Badge>{t('slots', { count: themeColors.length })}</Badge>}
            {hasColors && <p className={S.note}>{t('slotsNote')}</p>}
          </div>
          {hasColors ? (
            <ul className={S.grid}>
              {themeColors.map((color, index) => {
                const { r, g, b } = rgb565ToRgb(color);
                const hex = rgbToHex(r, g, b);
                const inputId = `${ids}-c${index}`;
                const name = t('colour', { number: pad2(index + 1) });
                const value = t('colourValue', { rgb565: `0x${color}`, hex: hex.toUpperCase() });
                return (
                  <li key={index} className={S.slot}>
                    <input
                      id={inputId}
                      type="color"
                      className={S.swatch}
                      value={hex}
                      aria-describedby={`${inputId}-value`}
                      onChange={e => setColor(index, e.target.value)}
                    />
                    <span className={S.slotText}>
                      <label htmlFor={inputId} className={S.slotName}>{name}</label>
                      <span id={`${inputId}-value`} className={S.slotValue}>{value}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <EmptyState icon={Palette} title={t('emptyTitle')} description={t('emptyBody')} />
          )}
        </section>
      </div>
    </Dialog>
  );
}
