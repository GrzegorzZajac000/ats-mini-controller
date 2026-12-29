/* Contract: the bookmarks tab lists, tunes, searches, adds, edits and
 * deletes bookmarks, grouped with counts and a Tuned badge; scenes
 * have their own group, chip, row and editor, and apply only to a
 * streaming receiver. A row's Tune and a scene's Apply say
 * `radio:tuneStarted` once, right after they ask (the phone sheet
 * closes on it). The import dialog: sdrImportDialog.test.js. */
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import BookmarksTab from './BookmarksTab';
import SdrSidePanel from './SdrSidePanel';
import SP from './SdrSidePanel.module.scss';
import { setMedia } from '../../../../tests/setup/browserStubs';

function seed() {
  sdrService.addBookmark({ freqHz: 145500000, mode: 'nfm', name: 'S20 · 2 m calling', bandwidthHz: 12500, group: 'Favourites' });
  sdrService.addBookmark({ freqHz: 144800000, mode: 'nfm', name: 'APRS', group: 'Favourites' });
  sdrService.addBookmark({ freqHz: 118300000, mode: 'am', name: 'Tower', group: 'Airband' });
}

describe('Bookmarks tab', () => {
  const savedBookmarks = sdrService.bookmarks.map(b => ({ ...b }));
  const savedVfos = JSON.parse(JSON.stringify(sdrService.vfos));
  const savedActive = sdrService.activeVfoId;
  afterEach(() => {
    sdrService.bookmarks = savedBookmarks.map(b => ({ ...b }));
    sdrService.vfos = JSON.parse(JSON.stringify(savedVfos));
    sdrService.activeVfoId = savedActive;
    sdrService.persistBookmarks();
  });

  // With the device contexts: a refused bookmark tune toasts through them.
  function renderPanel() {
    return renderWithDevice(<SdrSidePanel onCollapse={() => {}} />, { wrapper: SdrProvider });
  }

  it('groups rows with counts, sublines and the Tuned badge', () => {
    seed();
    sdrService.getActiveVfo().freqHz = 145500000;
    renderPanel();
    expect(screen.getByRole('tab', { name: /Bookmarks 3/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: /FAVOURITES 2/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /AIRBAND 1/ })).toBeInTheDocument();
    const row = screen.getByRole('button', { name: /^Edit S20 · 2 m calling,/ });
    expect(within(row).getByText('145.500.000 · NFM · 12.5k')).toBeInTheDocument();
    // The name holds the shown line too, in words (label in name, SC 2.5.3).
    expect(row).not.toHaveAttribute('aria-label');
    expect(row).toHaveAccessibleName('Edit S20 · 2 m calling, 145.500 MHz, NFM, 12.5 kHz');
    expect(screen.getByText('Tuned')).toBeInTheDocument();
  });

  // An empty list says how to add one, in all three
  // ways; the three tabs share the panel's width.
  it('the empty list names the three ways to add a bookmark', () => {
    sdrService.bookmarks = [];
    renderPanel();
    const list = screen.getByTestId('sdr-bookmarks-list');
    expect(list).toHaveTextContent('No bookmarks yet.');
    expect(list).toHaveTextContent(/\+ button/);
    expect(list).toHaveTextContent(/\bB key\b/);
    expect(list).toHaveTextContent(/bookmark button/);
  });

  it('the three tabs share the panel\'s width', () => {
    renderPanel();
    const tablist = screen.getByRole('tablist', { name: 'Bookmarks, stations and scanner' });
    expect(tablist).toHaveClass(SP.shareWidth);
    expect(within(tablist).getAllByRole('tab')).toHaveLength(3);
  });

  it('tunes the active VFO from the row button', async () => {
    seed();
    const { user } = renderPanel();
    await user.click(screen.getByRole('button', { name: 'Tune to Tower' }));
    expect(sdrService.getActiveVfo().freqHz).toBe(118300000);
    expect(sdrService.getActiveVfo().mode).toBe('am');
  });

  it('a row\'s Tune says the tune started, once, right after it asks', async () => {
    seed();
    const started = vi.fn();
    eventBus.on('radio:tuneStarted', started);
    // A tune still on its way: the event does not wait for it.
    const apply = vi.spyOn(sdrService, 'applyBookmark').mockImplementation(() => new Promise(() => {}));
    const { user } = renderPanel();
    await user.click(screen.getByRole('button', { name: 'Tune to Tower' }));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(started).toHaveBeenCalledTimes(1);
    expect(started).toHaveBeenCalledWith({ freqHz: 118300000 });
  });

  it('a bookmark the stick refuses to tune toasts once, politely, naming its frequency', async () => {
    seed();
    vi.spyOn(sdrService, 'tune').mockRejectedValue(new Error('PLL not locked'));
    const { control, user } = renderPanel();
    await user.click(screen.getByRole('button', { name: 'Tune to Tower' }));
    await user.click(screen.getByRole('button', { name: 'Tune to Tower' }));
    expect(control.toast.showToast.mock.calls).toEqual([
      [`Could not tune VFO ${sdrService.activeVfoId} to 118.300 MHz.`, 'warning', 6000, null, { live: 'polite' }],
    ]);
  });

  it('searches names and frequencies and filters the view', async () => {
    seed();
    const { user } = renderPanel();
    const search = screen.getByRole('searchbox', { name: 'Search bookmarks' });
    await user.type(search, 'aprs');
    expect(screen.queryByRole('button', { name: /^Edit S20 · 2 m calling,/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Edit APRS,/ })).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, '118300000');
    expect(screen.getByRole('button', { name: /^Edit Tower,/ })).toBeInTheDocument();
  });

  it('adds, edits and deletes through the editor', async () => {
    seed();
    const { user } = renderPanel();
    await user.click(screen.getByRole('button', { name: 'Add bookmark' }));
    const dialog = await screen.findByRole('dialog', { name: 'New bookmark' });
    expect(dialog).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'ISS voice');
    await user.clear(screen.getByLabelText('Frequency'));
    await user.type(screen.getByLabelText('Frequency'), '145.8');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(sdrService.bookmarks).toHaveLength(4);
    expect(screen.getByRole('button', { name: /^Edit ISS voice,/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Edit ISS voice,/ }));
    await screen.findByRole('dialog', { name: 'Edit bookmark' });
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(sdrService.bookmarks).toHaveLength(3);
    expect(screen.queryByRole('button', { name: /^Edit ISS voice,/ })).not.toBeInTheDocument();
  });

  it('edits fields, tags and colours', async () => {
    seed();
    const { user } = renderPanel();
    await user.click(screen.getByRole('button', { name: /^Edit APRS,/ }));
    await screen.findByRole('dialog', { name: 'Edit bookmark' });
    await user.type(screen.getByLabelText('New tag'), 'packet{Enter}');
    await user.click(screen.getByRole('radio', { name: 'Warning' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const bm = sdrService.bookmarks.find(b => b.name === 'APRS');
    expect(bm.tags).toEqual(['packet']);
    expect(bm.colour).toBe('warning');
  });
});

describe('Scenes', () => {
  const savedBookmarks = sdrService.bookmarks.map(b => ({ ...b }));
  const savedVfos = JSON.parse(JSON.stringify(sdrService.vfos));
  const savedActive = sdrService.activeVfoId;
  const saved = { status: sdrService.status, error: sdrService.error };
  afterEach(() => {
    Object.assign(sdrService, saved);
    sdrService.bookmarks = savedBookmarks.map(b => ({ ...b }));
    sdrService.vfos = JSON.parse(JSON.stringify(savedVfos));
    sdrService.activeVfoId = savedActive;
    sdrService.persistBookmarks();
    vi.restoreAllMocks();
  });

  function renderPanel() {
    return renderWithDevice(<SdrSidePanel onCollapse={() => {}} />, { wrapper: SdrProvider });
  }

  // Two frequency bookmarks and one scene of the receiver as it is (one VFO).
  function seedWithScene() {
    seed();
    return sdrService.addBookmark({ kind: 'scene', name: 'Night watch', group: 'Favourites' });
  }

  it('All shows the SCENES group after the frequency groups; In view never lists a scene', async () => {
    seedWithScene();
    const { user } = renderPanel();
    expect(screen.getByRole('button', { name: /SCENES 1/ })).toBeInTheDocument();
    const row = screen.getByRole('button', { name: /^Edit Night watch,/ });
    expect(within(row).getByText('Scene · 1 VFO')).toBeInTheDocument();
    // A scene is not a frequency: never "Tuned", never in the Favourites group.
    expect(screen.getByRole('button', { name: /FAVOURITES 2/ })).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'In view' }));
    expect(screen.queryByRole('button', { name: /^Edit Night watch,/ })).not.toBeInTheDocument();
  });

  it('the Scenes chip lists the scenes and nothing else, and says how to make one when there are none', async () => {
    const { user } = renderPanel();
    await user.click(screen.getByRole('radio', { name: 'Scenes' }));
    expect(screen.getByText('No scenes yet. Save one with + → The whole receiver.')).toBeInTheDocument();
    act(() => { seedWithScene(); });
    expect(screen.getByRole('button', { name: /^Edit Night watch,/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Edit APRS,/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /FAVOURITES/ })).not.toBeInTheDocument();
  });

  it('without a streaming receiver Apply is unavailable, focusable, with the reason shown; a press only says it', async () => {
    seedWithScene();
    const apply = vi.spyOn(sdrService, 'applyScene');
    const { control, user } = renderPanel();
    const button = screen.getByRole('button', { name: 'Apply scene Night watch' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    expect(button).toHaveAccessibleDescription('Connect the receiver to apply a scene.');
    expect(screen.getByText('Connect the receiver to apply a scene.')).toBeVisible();
    await user.click(button);
    expect(apply).not.toHaveBeenCalled();
    expect(control.toast.showToast).toHaveBeenCalledWith(
      'Connect the receiver to apply a scene.', 'info', 6000, null, { live: 'polite' },
    );
  });

  it('a lost receiver gives the same reason, in its own words', () => {
    seedWithScene();
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: { code: 'lost', at: '2026-10-15T10:00:00.000Z' } });
    renderPanel();
    expect(screen.getByRole('button', { name: 'Apply scene Night watch' }))
      .toHaveAccessibleDescription('Reconnect the receiver to apply a scene.');
  });

  it('Apply on a streaming receiver calls applyScene and announces the result once, politely', async () => {
    const scene = seedWithScene();
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING });
    const apply = vi.spyOn(sdrService, 'applyScene').mockResolvedValue({ ok: true });
    const { user } = renderPanel();
    const button = screen.getByRole('button', { name: 'Apply scene Night watch' });
    expect(button).not.toHaveAttribute('aria-disabled');
    await user.click(button);
    expect(apply).toHaveBeenCalledWith(scene.id);
    await waitFor(() => expect(screen.getByTestId('sdr-scene-status')).toHaveTextContent('Scene Night watch applied: 1 VFO.'));
    expect(screen.getByTestId('sdr-scene-status')).toHaveAttribute('role', 'status');
  });

  it('on a phone an applied scene is a polite toast, heard over the Radio view (the sheet closed on the ask); the sheet\'s status stays quiet', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    const scene = seedWithScene();
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING });
    vi.spyOn(sdrService, 'applyScene').mockResolvedValue({ ok: true });
    // The tab's body alone: on a phone the panel around it is the workspace's sheet.
    const { control, user } = renderWithDevice(<BookmarksTab openEditor={vi.fn()} openImport={vi.fn()} />, { wrapper: SdrProvider });
    await user.click(screen.getByRole('button', { name: 'Apply scene Night watch' }));
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledWith(
      'Scene Night watch applied: 1 VFO.', 'success', undefined, null, { live: 'polite' },
    ));
    expect(control.toast.showToast).toHaveBeenCalledTimes(1);
    expect(sdrService.applyScene).toHaveBeenCalledWith(scene.id);
    expect(screen.getByTestId('sdr-scene-status')).toHaveTextContent('');
  });

  it('Apply says the tune started, once, right after it asks; a refused or ignored press says nothing', async () => {
    seedWithScene();
    const started = vi.fn();
    eventBus.on('radio:tuneStarted', started);
    // A scene still applying: the event does not wait for it.
    const apply = vi.spyOn(sdrService, 'applyScene').mockImplementation(() => new Promise(() => {}));
    // Not streaming: the press only says why.
    const idle = renderPanel();
    await idle.user.click(screen.getByRole('button', { name: 'Apply scene Night watch' }));
    expect(apply).not.toHaveBeenCalled();
    expect(started).not.toHaveBeenCalled();
    idle.unmount();

    Object.assign(sdrService, { status: SDR_STATUS.RUNNING });
    const { user } = renderPanel();
    const button = screen.getByRole('button', { name: 'Apply scene Night watch' });
    await user.click(button);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(started).toHaveBeenCalledTimes(1);
    // A second press while it applies is ignored, and says nothing more.
    await user.click(button);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(started).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['tuneFailed', 'Scene Night watch not applied: the receiver could not tune to its centre. Nothing changed.'],
    ['rateFailed', 'Scene Night watch not applied: the receiver refused its sample rate. Nothing changed.'],
    ['busy', 'Scene Night watch not applied: the receiver is busy (a measurement, a test or another scene). Try again in a moment.'],
    ['notRunning', 'Scene Night watch not applied: the receiver stopped streaming.'],
    ['unknown', 'That scene is no longer there.'],
  ])('a refusal (%s) is a polite toast naming why, and no announcement', async (reason, message) => {
    seedWithScene();
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING });
    vi.spyOn(sdrService, 'applyScene').mockResolvedValue({ ok: false, reason });
    const { control, user } = renderPanel();
    await user.click(screen.getByRole('button', { name: 'Apply scene Night watch' }));
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledWith(message, 'warning', 6000, null, { live: 'polite' }));
    expect(screen.getByTestId('sdr-scene-status')).toHaveTextContent('');
  });

  it('an unexpected refusal is a plain "could not be applied", not a tuning failure', async () => {
    seedWithScene();
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING });
    vi.spyOn(sdrService, 'applyScene').mockResolvedValue({ ok: false, reason: 'somethingNew' });
    const { control, user } = renderPanel();
    await user.click(screen.getByRole('button', { name: 'Apply scene Night watch' }));
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledWith(
      'Scene Night watch could not be applied.', 'warning', 6000, null, { live: 'polite' },
    ));
  });

  it('a second press while the scene applies is ignored (busy on the button); a later, different refusal still toasts', async () => {
    seedWithScene();
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING });
    let finish;
    const apply = vi.spyOn(sdrService, 'applyScene')
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce({ ok: false, reason: 'tuneFailed' });
    const { control, user } = renderPanel();
    const button = screen.getByRole('button', { name: 'Apply scene Night watch' });
    await user.click(button);
    expect(button).toHaveAttribute('aria-busy', 'true');
    await user.click(button);
    expect(apply).toHaveBeenCalledTimes(1);
    await act(async () => { finish({ ok: false, reason: 'busy' }); });
    expect(button).not.toHaveAttribute('aria-busy');
    await user.click(button);
    expect(apply).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledTimes(2));
    expect(control.toast.showToast.mock.calls.map(call => call[0])).toEqual([
      'Scene Night watch not applied: the receiver is busy (a measurement, a test or another scene). Try again in a moment.',
      'Scene Night watch not applied: the receiver could not tune to its centre. Nothing changed.',
    ]);
  });

  it('focus that left the list for <body> is not pulled back when a row goes later', async () => {
    seed();
    renderPanel();
    const aprs = screen.getByRole('button', { name: /^Edit APRS,/ });
    act(() => aprs.focus());
    act(() => aprs.blur());
    expect(document.activeElement).toBe(document.body);
    const id = sdrService.bookmarks.find(b => b.name === 'APRS').id;
    act(() => { sdrService.removeBookmark(id); });
    expect(screen.queryByRole('button', { name: /^Edit APRS,/ })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(document.body);
  });

  it('Save stays focusable while the form cannot be saved, and says why', async () => {
    seed();
    const add = vi.spyOn(sdrService, 'addBookmark');
    const { user } = renderPanel();
    await user.click(screen.getByRole('button', { name: 'Add bookmark' }));
    await screen.findByRole('dialog', { name: 'New bookmark' });
    await user.clear(screen.getByLabelText('Name'));
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toHaveAttribute('aria-disabled', 'true');
    expect(save).not.toBeDisabled();
    expect(save).toHaveAccessibleDescription('Give it a name.');
    expect(screen.getByText('Give it a name.')).toBeVisible();
    await user.click(save);
    expect(add).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('Name'), 'Bad');
    await user.clear(screen.getByLabelText('Frequency', { exact: true }));
    await user.type(screen.getByLabelText('Frequency', { exact: true }), 'abc');
    expect(save).toHaveAccessibleDescription('Enter a frequency up to 1766 MHz.');
    await user.clear(screen.getByLabelText('Frequency', { exact: true }));
    await user.type(screen.getByLabelText('Frequency', { exact: true }), '145.8');
    expect(save).not.toHaveAttribute('aria-disabled');
    expect(save).not.toHaveAccessibleDescription();
  });

  it('each invalid field is marked and described by its own visible reason; Save names them all', async () => {
    seed();
    const { user } = renderPanel();
    await user.click(screen.getByRole('button', { name: 'Add bookmark' }));
    await screen.findByRole('dialog', { name: 'New bookmark' });
    const name = screen.getByLabelText('Name');
    const bw = screen.getByLabelText('Bandwidth');
    const sq = screen.getByLabelText('Squelch');
    await user.clear(name);
    await user.type(bw, '2000');
    await user.type(sq, '5');
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name).toHaveAccessibleDescription('Give it a name.');
    expect(bw).toHaveAttribute('aria-invalid', 'true');
    expect(bw).toHaveAccessibleDescription('A bandwidth is up to 1000 kHz, or leave it empty.');
    expect(sq).toHaveAttribute('aria-invalid', 'true');
    expect(sq).toHaveAccessibleDescription('A squelch is from −120 to 0 dBFS, or leave it empty.');
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAccessibleDescription(
      'Give it a name. A bandwidth is up to 1000 kHz, or leave it empty. A squelch is from −120 to 0 dBFS, or leave it empty.',
    );
    await user.type(name, 'Fixed');
    expect(name).not.toHaveAttribute('aria-invalid');
    expect(name).not.toHaveAccessibleDescription();
  });

  it('the new-bookmark editor saves this frequency or the whole receiver as a scene', async () => {
    seed();
    const add = vi.spyOn(sdrService, 'addBookmark');
    const { user } = renderPanel();
    await user.click(screen.getByRole('button', { name: 'Add bookmark' }));
    await screen.findByRole('dialog', { name: 'New bookmark' });
    const kind = screen.getByRole('radiogroup', { name: 'Save' });
    expect(within(kind).getByRole('radio', { name: 'This frequency' })).toBeChecked();
    await user.click(within(kind).getByRole('radio', { name: 'The whole receiver (scene)' }));
    // A scene is the receiver: no frequency, mode, width, squelch, spectrum or scan fields.
    expect(screen.queryByLabelText('Frequency')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Mode')).not.toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Show on the spectrum' })).not.toBeInTheDocument();
    expect(screen.getByText('Saves the centre, the sample rate and the VFO as they are now.')).toBeInTheDocument();
    // Named after the active VFO's frequency, the station the user is on;
    // the centre the scene stores sits off it (off DC).
    const active = sdrService.vfos.find(v => v.id === sdrService.activeVfoId);
    expect(sdrService.captureScene().centerHz).not.toBe(active.freqHz);
    expect(screen.getByLabelText('Name')).toHaveValue(`Scene at ${(active.freqHz / 1e6).toFixed(3)} MHz`);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ kind: 'scene' }));
    const scene = sdrService.bookmarks.find(b => b.kind === 'scene');
    expect(scene).toBeTruthy();
    expect(screen.getByRole('button', { name: new RegExp(`^Edit ${scene.name},`) })).toBeInTheDocument();
  });

  it('at the scene cap the scene choice is unavailable, with the reason shown', async () => {
    seed();
    vi.spyOn(sdrService, 'scenesFull').mockReturnValue(true);
    const { user } = renderPanel();
    await user.click(screen.getByRole('button', { name: 'Add bookmark' }));
    await screen.findByRole('dialog', { name: 'New bookmark' });
    const sceneChoice = screen.getByRole('radio', { name: 'The whole receiver (scene)' });
    expect(sceneChoice).toHaveAttribute('aria-disabled', 'true');
    expect(sceneChoice).not.toBeDisabled();
    expect(sceneChoice).toHaveAccessibleDescription('You have 100 scenes, the most there can be. Delete one to save another.');
    await user.click(sceneChoice);
    expect(sceneChoice).not.toBeChecked();
    expect(screen.getByLabelText('Frequency')).toBeInTheDocument();
  });

  it('editing a scene: name, group, tags and notes only, its summary, and "Update from the receiver"', async () => {
    const scene = seedWithScene();
    const update = vi.spyOn(sdrService, 'updateBookmark');
    const { user } = renderPanel();
    await user.click(screen.getByRole('button', { name: /^Edit Night watch,/ }));
    await screen.findByRole('dialog', { name: 'Edit scene' });
    expect(screen.queryByLabelText('Frequency')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Mode')).not.toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'Colour' })).not.toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Include in bookmark scans' })).not.toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'Save' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Group')).toBeInTheDocument();
    expect(screen.getByLabelText('Notes')).toBeInTheDocument();
    expect(screen.getByText(/^1 VFO · .* MHz · .*S\/s$/)).toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'Update from the receiver' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(update).toHaveBeenCalledWith(scene.id, expect.objectContaining({ recapture: true, name: 'Night watch' }));
    expect(update.mock.calls[0][1]).not.toHaveProperty('freqHz');
  });

  it('deleting the bookmark being edited puts focus on the next row, never on <body>', async () => {
    seed();
    const { user } = renderPanel();
    await user.click(screen.getByRole('button', { name: /^Edit APRS,/ }));
    await screen.findByRole('dialog', { name: 'Edit bookmark' });
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.queryByRole('button', { name: /^Edit APRS,/ })).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toHaveAccessibleName(/^Edit /);
  });
});
