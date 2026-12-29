'use client';

// App code (not a port).

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Download, FileText, Import, Upload } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { BOOKMARK_IMPORT_FORMATS, parseBookmarkFile, serializeBookmarks } from '@/sdr/bookmarkImport';
import { MAX_SCENES } from '@/sdr/SdrService';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import Tabs, { TabPanel } from '@/ui/Tabs/Tabs';
import cx from '@/ui/cx';
import { useSdr } from '../SdrProvider/SdrProvider';
import S from './ImportDialog.module.scss';

const ACCEPT = '.json,.xml,.csv,.txt';
// Bookmark lists are kilobytes. Anything bigger (a dropped IQ recording) is
// refused before a byte of it is read on the main thread.
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const TABS = ['import', 'export'];
// One policy per import. No whole-list replace.
const POLICIES = [
  { value: 'keep', label: 'io.keep' },
  { value: 'replace', label: 'io.replaceMine', hint: 'io.replaceHint' },
  { value: 'skip', label: 'io.skip' },
];

function downloadJson(text) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `sdr-bookmarks-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * The bookmarks Import and export dialog, from the side
 * panel's toolbar.
 *
 * Import: a drop zone that is one button (a press opens the file picker,
 * a drop reads the file: WCAG 2.5.7 has its single-pointer path), the
 * formats it reads, then the file card, a polite status written once per
 * file: "frequencies.xml (SDR#)", "42 bookmarks in 3 groups · 2 already
 * here" (`matches`), and lines of their own for rows repeating an earlier
 * row of the file and rows that could not be read. The duplicate policy
 * (Merge / Replace mine / Skip, Skip first) changes only the count in the
 * Import button, never the card. The preview and the import take ONE
 * options object, so the button's count is what the import then does;
 * the toast's counts add up to the file's rows. The file is read in this
 * browser and never uploaded (said on the tab).
 *
 * Import stays focusable while it cannot run: aria-disabled, with the
 * reason shown next to it (no file yet, or nothing to import with this
 * choice). An unreadable file says why, as an alert (the user must pick
 * another).
 *
 * Export: every bookmark, scenes included, as this app's JSON.
 */
export default function ImportDialog({ open, onClose, service, count }) {
  const t = useTranslations('SdrBookmarks');
  const { toast: { showToast } } = useDeviceControlContext();
  const { settings } = useSdr();
  const ids = useId();
  const fileRef = useRef(null);
  const readToken = useRef(0);
  const [tab, setTab] = useState('import');
  const [file, setFile] = useState(null);
  const [policy, setPolicy] = useState('skip');
  const [dragging, setDragging] = useState(false);

  // While the dialog is open a file dropped anywhere must not reach the
  // browser's default (it opens the file in the tab: the app unloads, the
  // stick stops streaming and a capture ends). Window listeners, capture
  // phase, so the backdrop, the header and the page behind are covered;
  // only the Import panel reads what is dropped on it.
  useEffect(() => {
    if (!open) return undefined;
    const cancel = event => event.preventDefault();
    window.addEventListener('dragover', cancel, true);
    window.addEventListener('drop', cancel, true);
    return () => {
      window.removeEventListener('dragover', cancel, true);
      window.removeEventListener('drop', cancel, true);
    };
  }, [open]);

  const result = file?.result ?? null;
  const entries = result && !result.error ? result.entries : null;
  // The one options object both the preview and the import get.
  const options = useMemo(() => ({ duplicates: policy }), [policy]);
  const bookmarks = settings.bookmarks;
  const preview = useMemo(
    () => (entries?.length ? service.previewImport(entries, options) : null),
    // The list it compares against is the service's: a change to it is a new snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entries, options, service, bookmarks],
  );
  const importable = preview ? preview.added + preview.replaced : 0;
  const reasonKey = tab !== 'import' ? null : !preview ? 'io.needFile' : importable === 0 ? 'io.nothing' : null;
  const reasonId = `${ids}-reason`;
  // A file read without an error has a card, even when no row of it is usable.
  const read = Boolean(entries);
  const unreadable = read ? result.skipped + (entries.length - (preview?.valid ?? 0)) : 0;
  const scenes = bookmarks.filter(bm => bm.kind === 'scene').length;

  const readFile = async picked => {
    const token = ++readToken.current;
    if (picked.size > MAX_IMPORT_BYTES) {
      setFile({ name: picked.name, result: { format: null, entries: [], skipped: 0, error: 'tooLarge' } });
      return;
    }
    let text = null;
    try {
      text = await picked.text();
    } catch {
      if (token === readToken.current) setFile({ name: picked.name, result: { format: null, entries: [], skipped: 0, error: 'unreadable' } });
      return;
    }
    if (token === readToken.current) setFile({ name: picked.name, result: parseBookmarkFile(text) });
  };

  const onFile = event => {
    const [picked] = event.target.files ?? [];
    // Reset so the same file can be picked twice in a row.
    event.target.value = '';
    if (picked) readFile(picked);
  };

  const onDrop = event => {
    event.preventDefault();
    setDragging(false);
    const picked = event.dataTransfer?.files?.[0];
    if (picked) readFile(picked);
  };
  const onDragOver = event => {
    event.preventDefault();
    if (!dragging) setDragging(true);
  };
  // Leaving for a child of the panel (the zone's icon, a line of text) is
  // not leaving: without this the highlight flickered over the icon.
  const onDragLeave = event => {
    if (event.currentTarget.contains(event.relatedTarget)) return;
    setDragging(false);
  };

  const runImport = () => {
    if (reasonKey) return;
    const done = service.importBookmarks(entries, options);
    onClose();
    // Rows the parser could not read never reached the service: they are
    // skipped too, so the counts add up to the file's rows.
    const counts = t(done.folded > 0 ? 'io.doneFolded' : 'io.done', { ...done, skipped: done.skipped + result.skipped });
    const over = done.scenesFull > 0 ? ` ${t('io.scenesFull', { count: done.scenesFull, max: MAX_SCENES })}` : '';
    showToast(`${counts}${over}`, 'success');
  };

  const runExport = () => {
    if (count === 0) return;
    downloadJson(serializeBookmarks(service.bookmarks));
  };

  const formatLabel = format => (BOOKMARK_IMPORT_FORMATS.includes(format) ? t(`io.formats.${format}`) : format);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('io.title')}
      titleIcon={Import}
      size="md"
      footer={(
        <>
          {reasonKey
            ? <p id={reasonId} className={S.reason}>{t(reasonKey)}</p>
            : <span className={S.spacer} />}
          <Button variant="secondary" onClick={onClose}>{t('io.cancel')}</Button>
          {tab === 'import' && (
            <Button
              variant="primary"
              icon={Import}
              onClick={runImport}
              aria-disabled={reasonKey ? 'true' : undefined}
              aria-describedby={reasonKey ? reasonId : undefined}
              className={reasonKey ? S.unavailable : undefined}
            >
              {importable > 0 ? t('io.importN', { count: importable }) : t('io.import')}
            </Button>
          )}
        </>
      )}
    >
      <Tabs
        label={t('io.title')}
        idBase={`${ids}-io`}
        value={tab}
        onChange={setTab}
        tabs={TABS.map(value => ({ value, label: t(value === 'import' ? 'io.tabImport' : 'io.tabExport') }))}
      />
      <TabPanel
        idBase={`${ids}-io`}
        value="import"
        active={tab === 'import'}
        className={S.panel}
        onDragEnter={onDragOver}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <button
          type="button"
          className={cx(S.drop, dragging && S.dragging)}
          data-dragging={dragging || undefined}
          aria-describedby={`${ids}-formats`}
          onClick={() => fileRef.current?.click()}
          onDragLeave={onDragLeave}
        >
          <Upload className={S.dropIcon} aria-hidden="true" />
          {t('io.drop')}
        </button>
        <p id={`${ids}-formats`} className={S.formats}>{t('io.formatsLine')}</p>
        <input
          ref={fileRef}
          type="file"
          accept={ACCEPT}
          hidden
          tabIndex={-1}
          onChange={onFile}
          data-testid="sdr-import-input"
        />

        {/* Written once per file: the policy below never changes it. */}
        <div role="status" className={cx(S.card, read && S.cardOn)} data-testid={read ? 'sdr-import-card' : undefined}>
          {read && (
            <>
              <p className={S.fileLine}>
                <FileText className={S.fileIcon} aria-hidden="true" />
                <span>{t('io.file', { name: file.name, format: formatLabel(result.format) })}</span>
              </p>
              <p className={S.cardLine}>
                {t('io.read', { count: preview?.valid ?? 0, groups: preview?.groups ?? 0, dupes: preview?.matches ?? 0 })}
              </p>
              {preview?.repeats > 0 && <p className={S.cardLine}>{t('io.repeats', { count: preview.repeats })}</p>}
              {preview?.scenesFull > 0 && (
                <p className={S.cardLine}>{t('io.scenesFullPreview', { count: preview.scenesFull, max: MAX_SCENES })}</p>
              )}
              {unreadable > 0 && <p className={S.cardLine}>{t('io.unreadable', { count: unreadable })}</p>}
            </>
          )}
        </div>
        {result?.error && (
          <>
            {/* The file that was refused stays named next to the reason. */}
            <p className={S.fileLine}>
              <FileText className={S.fileIcon} aria-hidden="true" />
              <span>{file.name}</span>
            </p>
            <p className={S.error} role="alert" data-testid="sdr-import-error">
              {t(`io.errors.${result.error}`)}
            </p>
          </>
        )}

        {preview && (
          <div className={S.policy}>
            <span id={`${ids}-policy`} className={S.label}>{t('io.policy')}</span>
            <div role="radiogroup" aria-labelledby={`${ids}-policy`} className={S.options}>
              {POLICIES.map(option => (
                <div key={option.value} className={S.option}>
                  <label className={S.radio}>
                    <input
                      type="radio"
                      name={`${ids}-policy`}
                      value={option.value}
                      checked={policy === option.value}
                      onChange={() => setPolicy(option.value)}
                      aria-describedby={option.hint ? `${ids}-${option.value}-hint` : undefined}
                    />
                    {t(option.label)}
                  </label>
                  {option.hint && <p id={`${ids}-${option.value}-hint`} className={S.hint}>{t(option.hint)}</p>}
                </div>
              ))}
            </div>
          </div>
        )}
        <p className={S.privacy}>{t('io.privacy')}</p>
      </TabPanel>

      <TabPanel idBase={`${ids}-io`} value="export" active={tab === 'export'} className={S.panel}>
        <Button
          variant="secondary"
          icon={Download}
          onClick={runExport}
          aria-disabled={count === 0 ? 'true' : undefined}
          aria-describedby={count === 0 ? `${ids}-empty` : undefined}
          className={cx(S.exportButton, count === 0 && S.unavailable)}
        >
          {t('io.exportAll', { count })}
        </Button>
        {count === 0 && <p id={`${ids}-empty`} className={S.hint}>{t('io.exportEmpty')}</p>}
        {scenes > 0 && <p className={S.hint}>{t('io.exportScenes')}</p>}
      </TabPanel>
    </Dialog>
  );
}
