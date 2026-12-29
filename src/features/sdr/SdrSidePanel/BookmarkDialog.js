'use client';

// App code (not a port).

import { Bookmark, Check, Layers, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Fragment, useId, useState } from 'react';
import { MAX_SCENES } from '@/sdr/SdrService';
import { BOOKMARK_COLOURS } from '@/sdr/tuning';
import { isVfoMode, VFO_MODES } from '@/sdr/vfo/demod-factory';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import Input from '@/ui/Input/Input';
import Select from '@/ui/Select/Select';
import Switch from '@/ui/Switch/Switch';
import { VFO_MODE_LABELS } from '@/sdr/tuning';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useSdrCapabilities } from '../useSdrCapabilities';
import { useSdrFormat } from '../useSdrFormat';
import { bookmarkColourCss, EXTRA_BOOKMARK_COLOURS, isHexColour, lowContrastThemes } from './bookmarkColours';
import S from './BookmarkDialog.module.scss';

// The fields start from the stored values in the page's locale ("145,5" in
// German); the parsers below read a comma and a point alike.
const trimMhz = (hz, fmt) => fmt.number(hz / 1e6, 0, 6);

// Up to the source's top (capabilities.maxTuneHz).
const parseMhz = (text, maxHz) => {
  const value = Number.parseFloat(String(text).replace(/\s/g, '').replace(',', '.'));
  if (!Number.isFinite(value) || value <= 0 || value * 1e6 > maxHz) return null;
  return Math.round(value * 1e6);
};

const parseKhz = text => {
  const clean = String(text).replace(/\s/g, '').replace(',', '.');
  if (clean === '') return null;
  const value = Number.parseFloat(clean);
  if (!Number.isFinite(value) || value <= 0 || value > 1000) return undefined;
  return Math.round(value * 1000);
};

const parseDb = text => {
  const clean = String(text).replace(/\s/g, '').replace(',', '.');
  if (clean === '') return null;
  const value = Number.parseFloat(clean);
  if (!Number.isFinite(value) || value > 0 || value < -120) return undefined;
  return Math.round(value * 10) / 10;
};

// The colour radiogroup's value for a stored colour: a token name, one of
// the extra colours' hex, or 'custom' for any other hex.
const CUSTOM = 'custom';
function colourChoice(colour) {
  if (isHexColour(colour)) {
    const hex = colour.toLowerCase();
    return EXTRA_BOOKMARK_COLOURS.some(c => c.hex === hex) ? hex : CUSTOM;
  }
  return BOOKMARK_COLOURS.includes(colour) ? colour : 'accent';
}

// "145.200–147.600 MHz · 2.4 MS/s": what a scene's capture spans.
function sceneSummary(t, scene, fmt) {
  const width = scene.sampleRate / Math.max(1, scene.decimation ?? 1);
  return t('scene.summary', {
    count: scene.vfos?.length ?? 0,
    from: fmt.freqMhz(scene.centerHz - width / 2),
    to: fmt.freqMhz(scene.centerHz + width / 2),
    rate: fmt.rate(scene.sampleRate),
  });
}

/**
 * The bookmark editor: name,
 * frequency (MHz, like the calibration reference — the design's grouped
 * "145.500.000" with a MHz unit mixes Hz digits with a MHz label),
 * mode/bandwidth/squelch, group (existing groups plus "New group…"),
 * tags, the six colour swatches (a native radiogroup: free arrow keys),
 * notes and the two switches. Footer: Delete (existing only) + Cancel +
 * Save. New bookmarks start from the active VFO.
 *
 * Scenes. A new bookmark saves "This frequency" or "The whole
 * receiver (scene)" (a native radiogroup; at MAX_SCENES the scene choice
 * stays focusable, aria-disabled, with the reason shown). A scene is the
 * receiver, so its editor has only what the service keeps for it: name,
 * group, tags and notes (no frequency, mode, width, squelch, colour,
 * spectrum or scan fields), plus what it holds and, when editing, "Update
 * from the receiver" (`recapture` on Save).
 */
export default function BookmarkDialog({ open, onClose, bookmark, groups, initial, onSave, onDelete }) {
  const fmt = useSdrFormat();
  const { maxTuneHz } = useSdrCapabilities();
  const t = useTranslations('SdrBookmarks');
  const { activeVfo, service, vfos } = useSdr();
  const ids = useId();
  const isNew = !bookmark;
  const [kind, setKind] = useState(bookmark?.kind === 'scene' ? 'scene' : 'frequency');
  const isScene = kind === 'scene';
  // Read when the editor opens: the cap does not move while it is open.
  const [scenesFull] = useState(() => isNew && Boolean(service?.scenesFull?.()));
  const [recapture, setRecapture] = useState(false);
  const [name, setName] = useState(bookmark?.name ?? initial?.name ?? '');
  const [freq, setFreq] = useState(trimMhz(bookmark?.freqHz ?? initial?.freqHz ?? 0, fmt));
  const [mode, setMode] = useState(bookmark?.mode ?? initial?.mode ?? '');
  const startWidth = bookmark ? bookmark.bandwidthHz : initial?.bandwidthHz;
  const [bw, setBw] = useState(startWidth ? fmt.number(startWidth / 1000, 0, 3) : '');
  const [sq, setSq] = useState(Number.isFinite(bookmark?.squelchDb) ? fmt.number(bookmark.squelchDb, 0, 1) : '');
  const [group, setGroup] = useState(bookmark?.group ?? initial?.group ?? groups[0] ?? '');
  const [newGroup, setNewGroup] = useState('');
  const [tags, setTags] = useState(bookmark?.tags ?? []);
  const [tagDraft, setTagDraft] = useState('');
  const [colour, setColour] = useState(() => colourChoice(bookmark?.colour));
  // The custom colour's hex text; a stored custom hex starts it.
  const [customHex, setCustomHex] = useState(() => (
    isHexColour(bookmark?.colour) && colourChoice(bookmark.colour) === CUSTOM ? bookmark.colour.toLowerCase() : '#2e8bc0'
  ));
  const customValid = isHexColour(customHex);
  const [notes, setNotes] = useState(bookmark?.notes ?? '');
  const [show, setShow] = useState(bookmark?.showOnSpectrum ?? true);
  const [scan, setScan] = useState(bookmark?.includeInScan ?? true);

  const freqHz = parseMhz(freq, maxTuneHz);
  const bwHz = parseKhz(bw);
  const sqDb = parseDb(sq);
  const groupName = group === '' ? newGroup.trim() : group;
  // Why Save cannot run yet: every field that is wrong, in form order, each
  // reason a sentence of the line beside Save. A wrong field is marked
  // aria-invalid and described by its own sentence; Save by the whole line.
  const problems = [
    name.trim() === '' && ['name', 'edit.needName'],
    !isScene && freqHz === null && ['freq', 'edit.needFrequency'],
    !isScene && bwHz === undefined && ['bw', 'edit.badBandwidth'],
    !isScene && sqDb === undefined && ['sq', 'edit.badSquelch'],
    group === '' && newGroup.trim() === '' && ['group', 'edit.needGroup'],
    !isScene && colour === CUSTOM && !customValid && ['hex', 'edit.badHex'],
  ].filter(Boolean);
  const invalidKey = problems.length > 0 ? problems[0][1] : null;
  const wrong = key => problems.some(([which]) => which === key);
  const problemId = key => `${ids}-invalid-${key}`;
  const invalidProps = key => (wrong(key)
    ? { 'aria-invalid': true, 'aria-describedby': problemId(key) }
    : {});
  const valid = invalidKey === null;

  // The scene's default name, after the active VFO's frequency: the station
  // the user is on. The centre the scene stores sits off it (off DC),
  // so it would name a frequency nobody tuned.
  const sceneName = () => t('scene.defaultName', { freq: fmt.freqMhz(activeVfo.freqHz) });
  const chooseKind = next => {
    if (next === kind || (next === 'scene' && scenesFull)) return;
    // A name the user has not touched follows the choice.
    if (next === 'scene' && name === (initial?.name ?? '')) setName(sceneName());
    if (next === 'frequency' && name === sceneName()) setName(initial?.name ?? '');
    setKind(next);
  };

  const save = () => {
    if (!valid) return;
    if (isScene) {
      const fields = { name: name.trim(), group: groupName, tags, notes };
      onSave(isNew ? { kind: 'scene', ...fields } : { ...fields, recapture });
      return;
    }
    onSave({
      name: name.trim(),
      freqHz,
      mode: mode === '' ? null : mode,
      bandwidthHz: bwHz,
      squelchDb: sqDb,
      group: groupName,
      tags,
      colour: colour === CUSTOM ? customHex.toLowerCase() : colour,
      notes,
      showOnSpectrum: show,
      includeInScan: scan,
    });
  };

  const addTag = () => {
    const tag = tagDraft.trim().slice(0, 24);
    if (tag !== '' && !tags.includes(tag) && tags.length < 8) setTags([...tags, tag]);
    setTagDraft('');
  };
  const low = colour === CUSTOM && customValid ? lowContrastThemes(customHex) : [];
  const lowKey = low.length === 2 ? 'edit.lowContrastBoth' : low[0] === 'dark' ? 'edit.lowContrastDark' : 'edit.lowContrastLight';

  const field = key => `${ids}-${key}`;
  const modes = VFO_MODES.filter(isVfoMode);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={isNew ? t('edit.titleNew') : isScene ? t('edit.titleScene') : t('edit.title')}
      titleIcon={isScene ? Layers : Bookmark}
      size="md"
      footer={(
        <>
          {!isNew && (
            <Button variant="ghost" icon={Trash2} onClick={onDelete}>{t('edit.delete')}</Button>
          )}
          {/* Save stays focusable while it cannot run (aria-disabled), with the reason beside it. */}
          {invalidKey
            ? (
              <p id={field('invalid')} className={S.reason}>
                {problems.map(([which, key], i) => (
                  <Fragment key={which}>
                    {i > 0 && ' '}
                    <span id={problemId(which)}>{t(key, { max: fmt.number(maxTuneHz / 1e6, 0, 3) })}</span>
                  </Fragment>
                ))}
              </p>
            )
            : <span className={S.spacer} />}
          <Button variant="secondary" onClick={onClose}>{t('edit.cancel')}</Button>
          <Button
            variant="primary"
            icon={Check}
            onClick={save}
            aria-disabled={invalidKey ? 'true' : undefined}
            aria-describedby={invalidKey ? field('invalid') : undefined}
            className={invalidKey ? S.blocked : undefined}
          >
            {t('edit.save')}
          </Button>
        </>
      )}
    >
      {isNew && (
        <div className={S.kind}>
          <span id={field('kind')} className={S.label}>{t('scene.kind')}</span>
          <div role="radiogroup" aria-labelledby={field('kind')} className={S.kindOptions}>
            <label className={S.kindOption}>
              <input
                type="radio"
                name={`${ids}-kind`}
                value="frequency"
                checked={kind === 'frequency'}
                onChange={() => chooseKind('frequency')}
              />
              {t('scene.kindFrequency')}
            </label>
            <label className={S.kindOption + (scenesFull ? ` ${S.unavailable}` : '')}>
              <input
                type="radio"
                name={`${ids}-kind`}
                value="scene"
                checked={kind === 'scene'}
                aria-disabled={scenesFull || undefined}
                aria-describedby={scenesFull ? field('full') : undefined}
                onChange={() => chooseKind('scene')}
                onClick={event => { if (scenesFull) event.preventDefault(); }}
              />
              {t('scene.kindScene')}
            </label>
          </div>
          {scenesFull && <p id={field('full')} className={S.hint}>{t('scene.full', { max: MAX_SCENES })}</p>}
        </div>
      )}
      <div className={S.field}>
        <label htmlFor={field('name')} className={S.label}>{t('edit.name')}</label>
        <Input id={field('name')} value={name} onChange={event => setName(event.target.value)} maxLength={80} autoComplete="off" {...invalidProps('name')} />
      </div>
      {isScene && (
        <p className={S.hint}>
          {isNew
            ? t('scene.captures', { count: vfos.length })
            : bookmark?.scene ? sceneSummary(t, bookmark.scene, fmt) : null}
        </p>
      )}
      {!isScene && (
      <>
      <div className={S.duo}>
        <div className={S.field}>
          <label htmlFor={field('freq')} className={S.label}>{t('edit.frequency')}</label>
          <Input
            id={field('freq')}
            value={freq}
            onChange={event => setFreq(event.target.value)}
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            end={<span className={S.unit}>{t('edit.unit')}</span>}
            {...invalidProps('freq')}
          />
        </div>
        <div className={S.field}>
          <label htmlFor={field('mode')} className={S.label}>{t('edit.mode')}</label>
          <Select id={field('mode')} value={mode} onChange={event => setMode(event.target.value)}>
            <option value="">{t('edit.modeKeep')}</option>
            {modes.map(m => <option key={m} value={m}>{VFO_MODE_LABELS[m]}</option>)}
          </Select>
        </div>
      </div>
      <div className={S.duo}>
        <div className={S.field}>
          <label htmlFor={field('bw')} className={S.label}>{t('edit.bandwidth')}</label>
          <Input
            id={field('bw')}
            value={bw}
            onChange={event => setBw(event.target.value)}
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            placeholder={t('edit.bwEmpty')}
            end={<span className={S.unit}>{t('edit.bwUnit')}</span>}
            {...invalidProps('bw')}
          />
        </div>
        <div className={S.field}>
          <label htmlFor={field('sq')} className={S.label}>{t('edit.squelch')}</label>
          <Input
            id={field('sq')}
            value={sq}
            onChange={event => setSq(event.target.value)}
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            placeholder={t('edit.sqEmpty')}
            end={<span className={S.unit}>{t('edit.sqUnit')}</span>}
            {...invalidProps('sq')}
          />
        </div>
      </div>
      </>
      )}
      <div className={S.field}>
        <label htmlFor={field('group')} className={S.label}>{t('edit.group')}</label>
        <Select id={field('group')} value={group} onChange={event => setGroup(event.target.value)}>
          {groups.map(g => <option key={g} value={g}>{g}</option>)}
          <option value="">{t('edit.newGroup')}</option>
        </Select>
        {group === '' && (
          <Input
            aria-label={t('edit.newGroupName')}
            {...invalidProps('group')}
            value={newGroup}
            onChange={event => setNewGroup(event.target.value)}
            maxLength={40}
            autoComplete="off"
            className={S.newGroup}
          />
        )}
      </div>
      <div className={S.field}>
        <span className={S.label} id={field('tags')}>{t('edit.tags')}</span>
        <div className={S.tags} role="group" aria-labelledby={field('tags')}>
          {/* A chip per tag with its × always shown: the button removes
              the tag and is named for it. */}
          {tags.map(tag => (
            <button
              key={tag}
              type="button"
              className={S.tag}
              aria-label={t('edit.removeTag', { tag })}
              onClick={() => setTags(tags.filter(x => x !== tag))}
            >
              <span aria-hidden="true">{tag}</span>
              <span className={S.tagX} aria-hidden="true">×</span>
            </button>
          ))}
        </div>
        {/* The new tag: Enter or Add adds it (an explicit control, not a
            field that appears and saves on its own). */}
        <label className={S.tagLabel} htmlFor={field('tagNew')}>{t('edit.tagName')}</label>
        <div className={S.tagAdd}>
          <Input
            id={field('tagNew')}
            value={tagDraft}
            onChange={event => setTagDraft(event.target.value)}
            maxLength={24}
            autoComplete="off"
            className={S.tagInput}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault();
                addTag();
              }
            }}
          />
          <Button variant="secondary" icon={Plus} aria-label={t('edit.addTag')} onClick={addTag}>
            {t('edit.add')}
          </Button>
        </div>
      </div>
      {!isScene && (
      <div className={S.field}>
        <span className={S.label} id={field('colour')}>{t('edit.colour')}</span>
        <div className={S.swatches} role="radiogroup" aria-labelledby={field('colour')}>
          {[
            ...BOOKMARK_COLOURS.map(c => ({ value: c, css: `var(--color-fg-${c})`, name: c })),
            ...EXTRA_BOOKMARK_COLOURS.map(c => ({ value: c.hex, css: c.hex, name: c.name })),
            { value: CUSTOM, css: 'transparent', name: CUSTOM },
          ].map(c => (
            <label
              key={c.value}
              className={S.swatch + (colour === c.value ? ` ${S.swatchOn}` : '') + (c.value === CUSTOM ? ` ${S.swatchCustom}` : '')}
              style={{ '--swatch': c.css }}
              title={t(`colours.${c.name}`)}
            >
              <input
                type="radio"
                name={`${ids}-colour`}
                value={c.value}
                checked={colour === c.value}
                onChange={() => setColour(c.value)}
                className={S.swatchInput}
              />
              <span className={S.srOnly}>{t(`colours.${c.name}`)}</span>
            </label>
          ))}
        </div>
        {colour === CUSTOM && (
          <div className={S.custom}>
            {/* The native picker and the hex field edit one value; the
                swatch before them shows it, the note under them says
                when it falls under 3:1 on a theme's panel (1.4.11). */}
            <span className={S.customSwatch} style={{ '--swatch': bookmarkColourCss(customValid ? customHex : null) }} aria-hidden="true" />
            <input
              type="color"
              aria-label={t('edit.pickColour')}
              value={customValid ? customHex.toLowerCase() : '#000000'}
              onChange={event => setCustomHex(event.target.value)}
              className={S.picker}
            />
            <Input
              aria-label={t('edit.hex')}
              value={customHex}
              onChange={event => setCustomHex(event.target.value.trim())}
              maxLength={7}
              autoComplete="off"
              spellCheck={false}
              className={S.hex}
              {...invalidProps('hex')}
            />
          </div>
        )}
        {low.length > 0 && <p className={S.hint}>{t(lowKey)}</p>}
      </div>
      )}
      <div className={S.field}>
        <label htmlFor={field('notes')} className={S.label}>{t('edit.notes')}</label>
        <textarea
          id={field('notes')}
          value={notes}
          onChange={event => setNotes(event.target.value)}
          maxLength={500}
          rows={2}
          className={S.notes}
        />
      </div>
      {!isScene && (
        <>
          <Switch checked={show} onChange={setShow} label={t('edit.showOnSpectrum')} />
          <Switch checked={scan} onChange={setScan} label={t('edit.includeInScan')} />
        </>
      )}
      {isScene && !isNew && (
        <Switch
          checked={recapture}
          onChange={setRecapture}
          label={t('scene.recapture')}
          description={t('scene.recaptureHint')}
        />
      )}
    </Dialog>
  );
}
