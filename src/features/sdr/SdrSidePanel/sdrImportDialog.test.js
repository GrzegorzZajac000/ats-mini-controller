/* Contract: the Import and export dialog. Import: a drop
 * zone that is one button (and takes a drop), the file card announced once
 * per file, the three duplicate policies with the count in the
 * button, the privacy note, one options object for the preview and the
 * import, the outcome toasted with counts that add up. Export: the list as
 * re-importable JSON. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sdrService from '@/sdr/SdrService';
import { BOOKMARK_EXPORT_TYPE } from '@/sdr/bookmarkImport';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrSidePanel from './SdrSidePanel';

// An SDR# frequencies.xml: 42 entries in three groups of 14. Two of them
// are bookmarks the list already holds (same Hz, the name in another case).
const entry = (name, group, hz, mode = 'AM') => `  <MemoryEntry>
    <IsFavourite>false</IsFavourite>
    <Name>${name}</Name>
    <GroupName>${group}</GroupName>
    <Frequency>${hz}</Frequency>
    <DetectorType>${mode}</DetectorType>
    <FilterBandwidth>8000</FilterBandwidth>
    <Shift>0</Shift>
  </MemoryEntry>`;
const sdrSharp = rows => `<?xml version="1.0" encoding="utf-8"?>
<ArrayOfMemoryEntry>
${rows.join('\n')}
</ArrayOfMemoryEntry>`;
const ROWS = [
  entry('TOWER', 'Airband', 118_300_000),
  ...Array.from({ length: 13 }, (_, i) => entry(`Air ${i + 1}`, 'Airband', 119_000_000 + i * 25_000)),
  entry('channel 16', 'Marine', 156_800_000, 'NFM'),
  ...Array.from({ length: 13 }, (_, i) => entry(`Marine ${i + 1}`, 'Marine', 156_025_000 + i * 50_000, 'NFM')),
  ...Array.from({ length: 14 }, (_, i) => entry(`Rep ${i + 1}`, 'Repeaters', 145_600_000 + i * 12_500, 'NFM')),
];
const xmlFile = (rows = ROWS, name = 'frequencies.xml') => new File([sdrSharp(rows)], name, { type: 'text/xml' });

function seed() {
  sdrService.addBookmark({ freqHz: 118_300_000, mode: 'am', name: 'Tower', group: 'Airband', notes: 'mine' });
  sdrService.addBookmark({ freqHz: 156_800_000, mode: 'nfm', name: 'Channel 16', group: 'Marine' });
  sdrService.addBookmark({ freqHz: 144_800_000, mode: 'nfm', name: 'APRS' });
}

describe('Import and export dialog', () => {
  const savedBookmarks = sdrService.bookmarks.map(b => ({ ...b }));
  beforeEach(() => {
    sdrService.bookmarks = [];
  });
  afterEach(() => {
    sdrService.bookmarks = savedBookmarks.map(b => ({ ...b }));
    sdrService.persistBookmarks();
    vi.restoreAllMocks();
  });

  async function openDialog() {
    const view = renderWithDevice(<SdrSidePanel onCollapse={() => {}} />, { wrapper: SdrProvider });
    await view.user.click(screen.getByRole('button', { name: 'Import, export' }));
    const dialog = await screen.findByRole('dialog', { name: 'Import and export' });
    return { ...view, dialog };
  }

  const importButton = () => screen.getByRole('button', { name: /^Import( \d+ bookmarks?)?$/ });

  it('has two tabs, Import first, with the privacy note', async () => {
    const { dialog } = await openDialog();
    const tabs = within(dialog).getAllByRole('tab');
    expect(tabs.map(tab => tab.textContent)).toEqual(['Import', 'Export']);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(within(dialog).getByText('Nothing is uploaded: the file is read in this browser.')).toBeInTheDocument();
  });

  it('with no file the Import button is unavailable, says why, and a press imports nothing', async () => {
    seed();
    const run = vi.spyOn(sdrService, 'importBookmarks');
    const { user } = await openDialog();
    const button = importButton();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    expect(button).toHaveAccessibleDescription('Choose a file with bookmarks first.');
    expect(screen.getByText('Choose a file with bookmarks first.')).toBeVisible();
    await user.click(button);
    expect(run).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Import and export' })).toBeInTheDocument();
  });

  it('the drop zone is one button that opens the file picker, described by the formats', async () => {
    const { dialog } = await openDialog();
    const zone = within(dialog).getByRole('button', { name: 'Drop a file here or choose one' });
    expect(zone).toHaveAccessibleDescription('JSON (this app) · CSV · SDR# frequencies.xml · SDR++ frequency manager · GQRX bookmarks.csv');
    const input = screen.getByTestId('sdr-import-input');
    const pick = vi.spyOn(input, 'click').mockImplementation(() => {});
    fireEvent.click(zone);
    expect(pick).toHaveBeenCalledTimes(1);
  });

  it('a dropped file is read like a chosen one', async () => {
    seed();
    const { dialog } = await openDialog();
    const zone = within(dialog).getByRole('button', { name: 'Drop a file here or choose one' });
    fireEvent.dragOver(zone, { dataTransfer: { files: [], types: ['Files'] } });
    expect(zone).toHaveAttribute('data-dragging', 'true');
    fireEvent.drop(zone, { dataTransfer: { files: [xmlFile()], types: ['Files'] } });
    expect(zone).not.toHaveAttribute('data-dragging');
    expect(await screen.findByText('frequencies.xml (SDR#)')).toBeInTheDocument();
  });

  it('after a file: the card says what it holds, once, and Skip (the default) counts what will come in', async () => {
    seed();
    const { user } = await openDialog();
    await user.upload(screen.getByTestId('sdr-import-input'), xmlFile());
    const card = await screen.findByTestId('sdr-import-card');
    expect(card).toHaveAttribute('role', 'status');
    expect(within(card).getByText('frequencies.xml (SDR#)')).toBeInTheDocument();
    expect(within(card).getByText('42 bookmarks in 3 groups · 2 already here')).toBeInTheDocument();
    const policy = screen.getByRole('radiogroup', { name: 'When a bookmark already exists' });
    expect(within(policy).getByRole('radio', { name: 'Skip' })).toBeChecked();
    expect(importButton()).toHaveAccessibleName('Import 40 bookmarks');
    expect(importButton()).not.toHaveAttribute('aria-disabled');
    // The count follows the policy; the card (a live region) does not change.
    await user.click(within(policy).getByRole('radio', { name: 'Merge (keep both)' }));
    expect(importButton()).toHaveAccessibleName('Import 42 bookmarks');
    await user.click(within(policy).getByRole('radio', { name: 'Replace mine' }));
    expect(importButton()).toHaveAccessibleName('Import 42 bookmarks');
    expect(within(policy).getByRole('radio', { name: 'Replace mine' }))
      .toHaveAccessibleDescription(/Only what the file states is overwritten/);
    expect(within(card).getByText('42 bookmarks in 3 groups · 2 already here')).toBeInTheDocument();
  });

  it('Import runs with the very options object the preview used, closes and toasts counts that add up', async () => {
    seed();
    const preview = vi.spyOn(sdrService, 'previewImport');
    const run = vi.spyOn(sdrService, 'importBookmarks');
    const { control, user } = await openDialog();
    await user.upload(screen.getByTestId('sdr-import-input'), xmlFile());
    await screen.findByTestId('sdr-import-card');
    await user.click(importButton());
    expect(run).toHaveBeenCalledTimes(1);
    const [entries, options] = run.mock.calls[0];
    expect(entries).toHaveLength(42);
    expect(options).toEqual({ duplicates: 'skip' });
    expect(options).toBe(preview.mock.calls.at(-1)[1]);
    expect(sdrService.bookmarks).toHaveLength(43);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Import and export' })).not.toBeInTheDocument());
    expect(control.toast.showToast).toHaveBeenCalledWith('40 added · 0 replaced · 2 skipped or unreadable', 'success');
  });

  it('Replace mine overwrites the matching bookmarks in place, keeping their ids', async () => {
    seed();
    const tower = sdrService.bookmarks.find(b => b.name === 'Tower');
    const { control, user } = await openDialog();
    await user.upload(screen.getByTestId('sdr-import-input'), xmlFile());
    await screen.findByTestId('sdr-import-card');
    await user.click(screen.getByRole('radio', { name: 'Replace mine' }));
    await user.click(importButton());
    const replaced = sdrService.bookmarks.find(b => b.id === tower.id);
    expect(replaced.name).toBe('TOWER');
    expect(sdrService.bookmarks.indexOf(replaced)).toBe(0);
    expect(control.toast.showToast).toHaveBeenCalledWith('40 added · 2 replaced · 0 skipped or unreadable', 'success');
  });

  it('a file that repeats its own rows says so on a line of its own, and folded rows are counted', async () => {
    const { control, user } = await openDialog();
    const rows = [entry('Rep 1', 'Repeaters', 145_600_000, 'NFM'), entry('REP 1', 'Repeaters', 145_600_000, 'NFM'), entry('Rep 2', 'Repeaters', 145_612_500, 'NFM')];
    await user.upload(screen.getByTestId('sdr-import-input'), xmlFile(rows, 'reps.xml'));
    const card = await screen.findByTestId('sdr-import-card');
    expect(within(card).getByText('3 bookmarks in 1 group · 0 already here')).toBeInTheDocument();
    expect(within(card).getByText('1 row repeats an earlier row of the file.')).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Replace mine' }));
    expect(importButton()).toHaveAccessibleName('Import 2 bookmarks');
    await user.click(importButton());
    expect(control.toast.showToast).toHaveBeenCalledWith(
      '2 added · 0 replaced · 1 merged with an earlier row of the file · 0 skipped or unreadable', 'success',
    );
  });

  it('with Skip and nothing new, the button says why it is unavailable', async () => {
    seed();
    const { user } = await openDialog();
    const rows = [entry('Tower', 'Airband', 118_300_000)];
    await user.upload(screen.getByTestId('sdr-import-input'), xmlFile(rows, 'one.xml'));
    await screen.findByTestId('sdr-import-card');
    expect(importButton()).toHaveAttribute('aria-disabled', 'true');
    expect(importButton()).toHaveAccessibleDescription('With this choice nothing would be imported.');
  });

  it('an unknown file says why, as an alert, keeps its name in view, and the button stays unavailable', async () => {
    const { user } = await openDialog();
    await user.upload(screen.getByTestId('sdr-import-input'), new File(['just some words'], 'notes.txt'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Unknown format');
    expect(screen.getByText('notes.txt')).toBeVisible();
    expect(importButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('a file over 5 MB is refused before it is read (a dropped IQ recording never reaches the main thread)', async () => {
    const { dialog } = await openDialog();
    const big = new File(['x'], 'capture.wav', { type: 'audio/wav' });
    Object.defineProperty(big, 'size', { value: 6 * 1024 * 1024 });
    const text = vi.spyOn(big, 'text');
    const zone = within(dialog).getByRole('button', { name: 'Drop a file here or choose one' });
    fireEvent.drop(zone, { dataTransfer: { files: [big], types: ['Files'] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('That file is too large for a bookmark list (over 5 MB).');
    expect(screen.getByText('capture.wav')).toBeVisible();
    expect(text).not.toHaveBeenCalled();
  });

  it('rows the parser could not read are counted with the skipped ones', async () => {
    const { control, user } = await openDialog();
    const rows = [entry('Rep 1', 'Repeaters', 145_600_000, 'NFM'), entry('No frequency', 'Repeaters', 0, 'NFM')];
    await user.upload(screen.getByTestId('sdr-import-input'), xmlFile(rows, 'part.xml'));
    const card = await screen.findByTestId('sdr-import-card');
    expect(within(card).getByText('1 row could not be read.')).toBeInTheDocument();
    await user.click(importButton());
    expect(control.toast.showToast).toHaveBeenCalledWith('1 added · 0 replaced · 1 skipped or unreadable', 'success');
  });

  it('scenes past the cap are on the card before the import', async () => {
    const real = sdrService.previewImport.bind(sdrService);
    vi.spyOn(sdrService, 'previewImport').mockImplementation((rows, options) => ({ ...real(rows, options), scenesFull: 2 }));
    const { user } = await openDialog();
    await user.upload(screen.getByTestId('sdr-import-input'), xmlFile());
    const card = await screen.findByTestId('sdr-import-card');
    expect(within(card).getByText('2 scenes would be left out: 100 is the most there can be.')).toBeInTheDocument();
  });

  it('while open, a drop anywhere is cancelled (the browser must not open the file); only the Import panel reads it', async () => {
    seed();
    const { dialog } = await openDialog();
    const files = [xmlFile()];
    // The header, outside the Import panel: cancelled, not read.
    const title = within(dialog).getByRole('heading', { name: 'Import and export' });
    expect(fireEvent.dragOver(title, { dataTransfer: { files, types: ['Files'] } })).toBe(false);
    expect(fireEvent.drop(title, { dataTransfer: { files, types: ['Files'] } })).toBe(false);
    // The page behind (the backdrop's side of the modal): cancelled too.
    expect(fireEvent.drop(document.body, { dataTransfer: { files, types: ['Files'] } })).toBe(false);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(screen.queryByTestId('sdr-import-card')).not.toBeInTheDocument();
    // The privacy line, inside the Import panel but off the zone: read.
    const privacy = within(dialog).getByText('Nothing is uploaded: the file is read in this browser.');
    expect(fireEvent.drop(privacy, { dataTransfer: { files, types: ['Files'] } })).toBe(false);
    expect(await screen.findByText('frequencies.xml (SDR#)')).toBeInTheDocument();
  });

  it('the window lets drops be once the dialog is gone', async () => {
    const { user } = await openDialog();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Import and export' })).not.toBeInTheDocument());
    expect(fireEvent.drop(document.body, { dataTransfer: { files: [], types: ['Files'] } })).toBe(true);
  });

  it('the drag highlight holds while the pointer crosses the zone\'s own icon', async () => {
    const { dialog } = await openDialog();
    const zone = within(dialog).getByRole('button', { name: 'Drop a file here or choose one' });
    fireEvent.dragEnter(zone, { dataTransfer: { files: [], types: ['Files'] } });
    expect(zone).toHaveAttribute('data-dragging', 'true');
    // jsdom has no DragEvent (Testing Library would drop relatedTarget): a
    // MouseEvent named dragleave carries it, and React reads it the same.
    const leave = relatedTarget => act(() => {
      zone.dispatchEvent(new MouseEvent('dragleave', { bubbles: true, relatedTarget }));
    });
    leave(zone.querySelector('svg'));
    expect(zone).toHaveAttribute('data-dragging', 'true');
    leave(document.body);
    expect(zone).not.toHaveAttribute('data-dragging');
  });

  it('Export downloads every bookmark as re-importable JSON, scenes included', async () => {
    seed();
    sdrService.addBookmark({ kind: 'scene', name: 'Night watch' });
    let blob = null;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(b => { blob = b; return 'blob:x'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { dialog, user } = await openDialog();
    await user.click(within(dialog).getByRole('tab', { name: 'Export' }));
    expect(within(dialog).getByText('Scenes are included; other apps read them as plain bookmarks.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Download all 4 bookmarks (JSON)' }));
    expect(anchorClick).toHaveBeenCalledTimes(1);
    const saved = JSON.parse(await blob.text());
    expect(saved.type).toBe(BOOKMARK_EXPORT_TYPE);
    expect(saved.bookmarks).toHaveLength(4);
    expect(saved.bookmarks.filter(b => b.kind === 'scene')).toHaveLength(1);
  });

  it('with nothing to export the download is unavailable and says why', async () => {
    const { dialog, user } = await openDialog();
    await user.click(within(dialog).getByRole('tab', { name: 'Export' }));
    const button = within(dialog).getByRole('button', { name: 'Download bookmarks (JSON)' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAccessibleDescription('There are no bookmarks to export yet.');
  });
});
