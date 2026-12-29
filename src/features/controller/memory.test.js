import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { DeviceControlContext } from '@/context/DeviceControlContext';
import { DeviceStatusProvider } from '@/context/DeviceStatusContext';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import { makeDeviceControl, renderWithDevice } from '../../../tests/utils/contexts';
import { renderWithIntl } from '../../../tests/utils/render';
import { setMedia } from '../../../tests/setup/browserStubs';
import { closeView, openView } from './viewStore';
import DeleteSlotDialog from './DeleteSlotDialog/DeleteSlotDialog';
import EditSlotDialog from './EditSlotDialog/EditSlotDialog';
import MemoryPanel from './MemoryPanel/MemoryPanel';
import MemorySlotRow from './MemorySlotRow/MemorySlotRow';
import MemoryStationsSidebar from './MemoryStationsSidebar/MemoryStationsSidebar';
import UploadResultDialog from './UploadResultDialog/UploadResultDialog';

// The EiBi service needs IndexedDB and a download; the sidebar only needs
// its result.
const { eibi, sidebarRenders } = vi.hoisted(() => ({
  // The sidebar calls useEibi() once per render of its own body: a render
  // counter that does not depend on <Profiler>, which reports NOTHING for an
  // update that reaches its subtree through a context provider above it
  // (React 19, verified 2026-10-15), so a Profiler count of 0 proves nothing.
  sidebarRenders: { n: 0 },
  eibi: { stations: [], meta: null, refreshing: false, refreshPhase: null, refreshPct: 0, error: null, refresh: () => {} },
}));
vi.mock('@/hooks/useEibi', () => ({ default: () => { sidebarRenders.n += 1; return eibi; } }));

const SLOTS = [
  { slotNumber: 1, band: 'VHF', frequency: 145500000, mode: 'FM' },
  { slotNumber: 2, band: 'MW1', frequency: 999000, mode: 'AM', modified: true },
  { slotNumber: 7, band: '31M', frequency: 9580000, mode: 'AM' },
];
const withSlots = (memory = {}, serial = { connected: true }) => makeDeviceControl({ serial, memory: { memorySlots: SLOTS, ...memory } });

afterEach(() => {
  window.location.hash = '';
});

describe('MemorySlotRow', () => {
  const list = ui => <ul>{ui}</ul>;

  it('filled: tune and edit, named with the slot and what it holds', async () => {
    const onTune = vi.fn();
    const { user } = renderWithIntl(list(<MemorySlotRow number={7} slot={SLOTS[2]} empty={false} canTune canEdit onTune={onTune} onEdit={() => {}} />));
    const row = screen.getByRole('listitem');
    expect(row).toHaveTextContent(/^Slot 07\s*9\s580\.000 kHzAM · 31M$/);
    await user.click(screen.getByRole('button', { name: /^Tune to slot 7: 9\s580\.000 kHz AM$/ }));
    expect(onTune).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Edit slot 7' })).toBeEnabled();
  });

  it('empty: one "+" that stores the current frequency; a local change is marked', () => {
    renderWithIntl(list(<>
      <MemorySlotRow number={3} empty canTune canEdit onTune={() => {}} onEdit={() => {}} />
      <MemorySlotRow number={2} slot={SLOTS[1]} empty={false} canTune canEdit onTune={() => {}} onEdit={() => {}} />
    </>));
    const [empty, changed] = screen.getAllByRole('listitem');
    expect(within(empty).getAllByRole('button')).toHaveLength(1);
    expect(within(empty).getByRole('button', { name: 'Store the current frequency in slot 3' })).toBeInTheDocument();
    expect(within(changed).getByText('Modified')).toBeInTheDocument();
  });

  it('named from EiBi: the station is the title, the frequency joins the meta line', () => {
    renderWithIntl(list(<MemorySlotRow number={7} slot={SLOTS[2]} name="Radio Australia" empty={false} canTune canEdit onTune={() => {}} onEdit={() => {}} />));
    expect(screen.getByRole('listitem')).toHaveTextContent(/^Slot 07\s*Radio Australia9\s580\.000 kHz · AM · 31M$/);
    expect(screen.getByRole('button', { name: /^Tune to slot 7: Radio Australia, 9\s580\.000 kHz AM$/ })).toBeInTheDocument();
    expect(screen.getByText('Radio Australia')).toHaveAttribute('title', 'Station name from the EiBi schedule');
  });

  it('named on the radio (2.42): its own name is the title, with no EiBi note', () => {
    renderWithIntl(list(<MemorySlotRow number={7} slot={{ ...SLOTS[2], name: 'World Svc' }} name="World Svc" nameFromEibi={false} empty={false} canTune canEdit onTune={() => {}} onEdit={() => {}} />));
    expect(screen.getByRole('listitem')).toHaveTextContent(/^Slot 07\s*World Svc9\s580\.000 kHz · AM · 31M$/);
    expect(screen.getByRole('button', { name: /^Tune to slot 7: World Svc, 9\s580\.000 kHz AM$/ })).toBeInTheDocument();
    expect(screen.getByText('World Svc')).not.toHaveAttribute('title');
  });

  it('keeps the last button element across filled → empty, so focus has somewhere to return', () => {
    const props = { number: 1, canTune: true, canEdit: true, onTune: () => {}, onEdit: () => {} };
    const { rerender } = renderWithIntl(list(<MemorySlotRow {...props} slot={SLOTS[0]} empty={false} />));
    const edit = screen.getByRole('button', { name: 'Edit slot 1' });
    rerender(list(<MemorySlotRow {...props} slot={{ ...SLOTS[0], frequency: 0 }} empty />));
    expect(screen.getByRole('button', { name: 'Store the current frequency in slot 1' })).toBe(edit);
  });
});

describe('MemoryPanel', () => {
  const panel = (memory, props = {}) => (
    <MemoryPanel memory={memory} capacity={99} connected canTune onPlaySlot={() => {}} onEditSlot={() => {}} {...props} />
  );

  it('lists every slot the firmware has, and sums up what is used and not uploaded', () => {
    const { memory } = withSlots();
    renderWithIntl(panel(memory));
    expect(screen.getAllByRole('listitem')).toHaveLength(99);
    expect(screen.getByText(/3 of 99 slots used/)).toHaveTextContent('3 of 99 slots used · 1 change not on the radio yet');
  });

  it('search matches the number, the frequency as typed, band and mode', async () => {
    const { memory } = withSlots();
    const { user } = renderWithIntl(panel(memory));
    const search = screen.getByRole('searchbox', { name: 'Search memory slots' });
    await user.type(search, '9.58');
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('1 slot matches');
    await user.clear(search);
    await user.type(search, '07');
    expect(screen.getByRole('listitem')).toHaveTextContent(/9\s580\.000 kHz/);
    await user.clear(search);
    await user.type(search, 'vhf');
    expect(screen.getByRole('listitem')).toHaveTextContent(/145\.50 MHz/);
    await user.clear(search);
    await user.type(search, 'zzz');
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.getByText('No slot matches “zzz”.')).toBeInTheDocument();
  });

  it('a slot on a scheduled frequency is named after the station, and found by it', async () => {
    const stations = [{ freqKHz: 9580, freqHz: 9580000, station: 'Radio Australia', startMin: -1, endMin: -1, days: '' }];
    const { user } = renderWithIntl(panel(withSlots().memory, { eibiStations: stations }));
    expect(screen.getByRole('button', { name: /^Tune to slot 7: Radio Australia,/ })).toBeInTheDocument();
    await user.type(screen.getByRole('searchbox'), 'austral');
    expect(screen.getByRole('listitem')).toHaveTextContent(/Slot 07/);
  });

  it('a slot named on the radio keeps that name over the schedule\'s, and is found by it', async () => {
    const stations = [{ freqKHz: 9580, freqHz: 9580000, station: 'Radio Australia', startMin: -1, endMin: -1, days: '' }];
    const slots = SLOTS.map(slot => (slot.slotNumber === 7 ? { ...slot, name: 'My SW' } : slot));
    const { user } = renderWithIntl(panel(withSlots({ memorySlots: slots }).memory, { eibiStations: stations }));
    expect(screen.getByRole('button', { name: /^Tune to slot 7: My SW,/ })).toBeInTheDocument();
    expect(screen.getByText('My SW')).not.toHaveAttribute('title');
    await user.type(screen.getByRole('searchbox'), 'my sw');
    expect(screen.getByRole('listitem')).toHaveTextContent(/Slot 07/);
  });

  it('typing in the search does not reach the controller shortcuts', async () => {
    const onKeyDown = vi.fn();
    window.addEventListener('keydown', onKeyDown);
    const { user } = renderWithIntl(panel(withSlots().memory));
    await user.type(screen.getByRole('searchbox'), 'c');
    window.removeEventListener('keydown', onKeyDown);
    expect(onKeyDown).not.toHaveBeenCalled();
  });

  it('Save, Load and Upload: enabled by the same rules as the current UI; Upload stays focusable while busy', async () => {
    const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    const { memory } = withSlots({ isUploading: true, uploadProgress: { current: 2, total: 3 } });
    const { user } = renderWithIntl(panel(memory));
    await user.click(screen.getByRole('button', { name: 'Load' }));
    expect(click).toHaveBeenCalledTimes(1);
    const upload = screen.getByRole('button', { name: 'Upload' });
    expect(upload).toHaveAttribute('aria-busy', 'true');
    expect(upload).not.toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Writing the memory slots to the radio…');
    expect(screen.getByText('Writing slot 2 of 3…')).toBeInTheDocument();

    const empty = makeDeviceControl().memory;
    renderWithIntl(panel(empty, { connected: false }));
    expect(screen.getAllByRole('button', { name: 'Save' }).at(-1)).toBeDisabled();
    expect(screen.getAllByRole('button', { name: 'Load' }).at(-1)).toBeDisabled();
  });
});

describe('MemoryStationsSidebar', () => {
  beforeEach(() => {
    eibi.stations = [{ freqKHz: 9580, freqHz: 9580000, station: 'Radio Australia', language: 'E', target: 'Pac', itu: 'AUS', mode: 'AM', days: '', start: 0, end: 2400 }];
  });

  it('two tabs with their counts; arrows switch; the slot actions reach the memory domain', async () => {
    const control = withSlots();
    const { user } = renderWithDevice(<MemoryStationsSidebar />, { control });
    const memoryTab = screen.getByRole('tab', { name: 'Memory 3 / 99' });
    expect(memoryTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Stations 1' })).toHaveAttribute('aria-selected', 'false');

    await user.click(screen.getByRole('button', { name: 'Edit slot 2' }));
    expect(control.memory.handleEditSlot).toHaveBeenCalledWith(1);
    await user.click(screen.getByRole('button', { name: 'Store the current frequency in slot 3' }));
    expect(control.memory.addNewSlot).toHaveBeenCalledWith(3);

    memoryTab.focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Stations 1' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Stations 1' })).toBeVisible();
  });

  it('a slot without a one-command recall is tuned to its frequency and mode', async () => {
    const control = withSlots();
    control.memory.recallSlot.mockResolvedValue(false);
    const { user } = renderWithDevice(<MemoryStationsSidebar />, { control });
    await user.click(screen.getByRole('button', { name: /^Tune to slot 1:/ }));
    expect(control.memory.recallSlot).toHaveBeenCalledWith(SLOTS[0]);
    expect(control.tuning.tuneToFreqHz).toHaveBeenCalledWith(145500000, 'FM');
  });

  it('on a phone the BottomBar view picks the panel and there is no tab row', () => {
    setMedia({ [MOBILE_QUERY]: true });
    window.location.hash = '#stations';
    renderWithDevice(<MemoryStationsSidebar />, { control: withSlots() });
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByRole('region', { name: 'Stations' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Memory' })).toBeNull();
  });

  it('a search typed on a phone survives turning it to a tablet width and back', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    window.location.hash = '#memory';
    const { user } = renderWithDevice(<MemoryStationsSidebar />, { control: withSlots() });
    await user.type(screen.getByRole('searchbox', { name: 'Search memory slots' }), '9580');
    act(() => setMedia({ [MOBILE_QUERY]: false }));
    expect(screen.getByRole('searchbox', { name: 'Search memory slots' })).toHaveValue('9580');
    act(() => setMedia({ [MOBILE_QUERY]: true }));
    expect(screen.getByRole('searchbox', { name: 'Search memory slots' })).toHaveValue('9580');
  });

  it('closing the Stations sheet (a tune does) keeps the chosen source for next time', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [] })));
    setMedia({ [MOBILE_QUERY]: true });
    act(() => openView('stations'));
    const { user } = renderWithDevice(<MemoryStationsSidebar />, { control: withSlots() });
    await user.click(screen.getByRole('radio', { name: 'POTA' }));
    await act(async () => { closeView(); await new Promise(r => setTimeout(r, 20)); });
    act(() => openView('stations'));
    expect(screen.getByRole('radio', { name: 'POTA' })).toBeChecked();
    act(() => window.history.replaceState(null, '', '/en'));
  });

  it('does not re-render on status frames (it never reads the status context)', () => {
    renderWithIntl(
      <DeviceStatusProvider>
        <DeviceControlContext.Provider value={withSlots()}>
          <MemoryStationsSidebar />
        </DeviceControlContext.Provider>
      </DeviceStatusProvider>,
    );
    const frame = (rssi, bandName = 'VHF') => ({ version: 238, profileId: 'official', bandName, mode: 'FM', frequencyHz: 103900000, rssi, snr: 20, volume: 35 });
    // Warm-up: the first frame changes what the sidebar does read (firmware
    // version, band name). React then renders once more on the next frame
    // before its same-state bailout kicks in (the previous update's lane is
    // still on the alternate fiber); from there on, frames cost nothing.
    act(() => eventBus.emit('serialLog', frame(39)));
    act(() => eventBus.emit('serialLog', frame(40)));
    const settled = sidebarRenders.n;
    expect(settled).toBeGreaterThan(1);
    for (const rssi of [41, 42, 43, 44]) act(() => eventBus.emit('serialLog', frame(rssi)));
    expect(sidebarRenders.n).toBe(settled);
    // Positive control: the counter does move when something the sidebar
    // reads (the band name) changes.
    act(() => eventBus.emit('serialLog', frame(45, 'AM')));
    expect(sidebarRenders.n).toBeGreaterThan(settled);
  });
});

describe('slot dialogs', () => {
  const editing = (extra = {}) => withSlots({
    editingSlot: 0, selectedBand: 'VHF', selectedMode: 'FM', frequencyValue: '145.5', frequencyUnit: 'MHz', ...extra,
  }).memory;

  it('edit: band, mode and frequency with its unit; Save sends the values; errors are announced', async () => {
    const memory = editing();
    const { user, rerender } = renderWithIntl(<EditSlotDialog memory={memory} connected onDelete={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'Edit slot 01' });
    expect(dialog).toHaveAccessibleDescription(/current frequency/);
    expect(within(dialog).getByRole('combobox', { name: 'Band' })).toHaveValue('VHF');
    expect(within(dialog).getByRole('radio', { name: 'FM' })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: 'MHz' })).toBeChecked();
    expect(within(dialog).getByRole('textbox', { name: 'Frequency' })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: 'Save slot' }));
    expect(memory.validateAndSave).toHaveBeenCalledWith({ frequency: '145.5', unit: 'MHz', band: 'VHF', mode: 'FM' });

    rerender(<EditSlotDialog memory={{ ...memory, validationError: 'Frequency 200 MHz is outside VHF.' }} connected onDelete={() => {}} />);
    expect(within(dialog).getByRole('alert')).toHaveTextContent('outside VHF');
    expect(within(dialog).getByRole('textbox', { name: 'Frequency' })).toHaveAttribute('aria-invalid', 'true');
  });

  it('edit on 2.42: a Name field, filled from the slot, sent with the rest; its error is its own', async () => {
    const memory = editing({ slotName: 'Repeater' });
    const { user, rerender } = renderWithIntl(<EditSlotDialog memory={memory} names connected onDelete={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'Edit slot 01' });
    const name = within(dialog).getByRole('textbox', { name: 'Name' });
    expect(name).toHaveValue('Repeater');
    expect(name).toHaveAccessibleDescription(/9 characters/);
    await user.type(name, 'X');
    expect(memory.setSlotName).toHaveBeenLastCalledWith('RepeaterX');
    await user.click(within(dialog).getByRole('button', { name: 'Save slot' }));
    expect(memory.validateAndSave).toHaveBeenCalledWith({ frequency: '145.5', unit: 'MHz', band: 'VHF', mode: 'FM', name: 'Repeater' });

    rerender(<EditSlotDialog memory={{ ...memory, nameError: 'Name is too long: at most 9 characters.' }} names connected onDelete={() => {}} />);
    expect(within(dialog).getByRole('alert')).toHaveTextContent('too long');
    expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByRole('textbox', { name: 'Frequency' })).not.toHaveAttribute('aria-invalid');
  });

  it('edit before 2.42: no Name field', () => {
    renderWithIntl(<EditSlotDialog memory={editing()} connected onDelete={() => {}} />);
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
  });

  it('edit: Delete only for a slot that holds something', async () => {
    const onDelete = vi.fn();
    const { user, unmount } = renderWithIntl(<EditSlotDialog memory={editing()} connected onDelete={onDelete} />);
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onDelete).toHaveBeenCalledTimes(1);
    unmount();
    const fresh = withSlots({ memorySlots: [...SLOTS, { slotNumber: 3, band: '', frequency: 0, mode: '' }], editingSlot: 3 }).memory;
    renderWithIntl(<EditSlotDialog memory={fresh} connected onDelete={onDelete} />);
    expect(screen.getByRole('dialog', { name: 'Edit slot 03' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('delete: an alertdialog that starts on Cancel and says the radio keeps the slot until Upload', async () => {
    const onConfirm = vi.fn();
    const { user } = renderWithIntl(<DeleteSlotDialog number={7} onConfirm={onConfirm} onCancel={() => {}} />);
    const dialog = screen.getByRole('alertdialog', { name: 'Delete slot 07?' });
    expect(dialog).toHaveAccessibleDescription(/radio keeps it until you upload/);
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('upload result: what was written, read back and failed', () => {
    renderWithIntl(<UploadResultDialog result={{ success: false, uploadedCount: 3, verifiedCount: 2, totalExpected: 3, errorCount: 1, errorMessages: ['Slot 7: no echo'] }} onClose={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'Upload finished with errors' });
    expect(within(dialog).getByText('Written').nextSibling).toHaveTextContent('3 slots');
    expect(within(dialog).getByText('Read back').nextSibling).toHaveTextContent('2/3 slots confirmed on device');
    expect(within(dialog).getByText('Failed').nextSibling).toHaveTextContent('1 slot failed');
    expect(within(dialog).getByRole('listitem')).toHaveTextContent('Slot 7: no echo');
  });
});
