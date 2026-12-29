/* Contract: the phone's Tune sheet.
 * A modal sheet "Tune" over the Radio view (the `tune` view), open while the
 * stick streams: a text field "Frequency" (inputmode decimal) that the
 * on-screen keypad writes into, kHz | MHz, the keys 1–9 . 0 ⌫, Tune, the
 * quick bands and the recent frequencies. The field is not focused when the
 * sheet opens and a key press never takes focus (the system keyboard stays
 * shut). Tune parses the entry as the VFO field does (bare digits in the
 * chosen unit, k / M / G, "/width"), tunes the active VFO, remembers the
 * frequency with its mode and says `radio:tuneStarted` (the workspace closes
 * the sheet on it, focus back on the control that opened it); an entry that
 * does not read keeps the sheet and the text, with aria-invalid and the
 * reason. A quick band tunes with its mode, width and step; a recent row
 * with its mode. Tablet and desktop have no Tune sheet. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { openView } from '@/features/controller/viewStore';
import { MOBILE_QUERY, TABLET_QUERY } from '@/hooks/useMediaQuery';
import sdrService from '@/sdr/SdrService';
import { SDR_STATUS } from '@/sdr/status';
import { resetMedia, setMedia } from '../../../../tests/setup/browserStubs';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import SdrCenterColumn from '../SdrCenterColumn/SdrCenterColumn';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrWorkspace from '../SdrWorkspace/SdrWorkspace';
import { resetLostStore } from '../useReconnectLost';
import { parseFrequencyEntry } from '@/functions/sdrFormat';
import SdrTuneSheet, { entryInUnit, placeholderFor } from './SdrTuneSheet';

const START = window.location.href;
const STICK = { label: 'Blog V4', tuner: 'R828D', serialNumber: '00000001', vendorId: 0x0bda, productId: 0x2838 };
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'Delete the last digit'];
const INVALID = 'Not a frequency the receiver can tune: type 0–1766 MHz, e.g. 145.5 or 7074k.';

const saved = {
  vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
  active: sdrService.activeVfoId,
  status: sdrService.status,
  error: sdrService.error,
  radio: sdrService.radio,
  deviceInfo: sdrService.deviceInfo,
  recentTunes: sdrService.recentTunes.map(r => ({ ...r })),
  profileRecent: sdrService.profiles.recentTunes,
};

const renderSheet = () => renderWithDevice(<SdrTuneSheet />, { wrapper: SdrProvider });
const sheet = () => screen.getByRole('dialog', { name: 'Tune' });
const field = () => within(sheet()).getByRole('textbox', { name: 'Frequency' });
const tuneButton = () => within(sheet()).getByRole('button', { name: 'Tune' });
const key = name => within(sheet()).getByRole('button', { name });
const press = (...names) => {
  for (const name of names) fireEvent.click(key(name));
};
const frame = () => act(() => new Promise(requestAnimationFrame));
const vfoA = () => sdrService.vfos.find(v => v.id === 'A');

beforeEach(() => {
  // A fresh, unmarked entry; the sheet's view is the hash.
  window.history.pushState(null, '', START);
  window.location.hash = '#tune';
  setMedia({ [MOBILE_QUERY]: true });
  Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, radio: null, deviceInfo: STICK });
  sdrService.activeVfoId = 'A';
  sdrService.vfos = [{ ...saved.vfos[0], id: 'A', freqHz: 100_000_000, mode: 'wfm', bandwidth: 200_000, stepHz: 100_000, muted: false }];
  sdrService.recentTunes = [];
  sdrService.profiles.recentTunes = [];
});

afterEach(() => {
  act(() => eventBus.emit('sdrLevels', {}));
  vi.restoreAllMocks();
  resetMedia();
  resetLostStore();
  Object.assign(sdrService, {
    status: saved.status, error: saved.error, radio: saved.radio, deviceInfo: saved.deviceInfo, activeVfoId: saved.active,
  });
  sdrService.connecting = null;
  sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
  sdrService.recentTunes = saved.recentTunes.map(r => ({ ...r }));
  sdrService.profiles.recentTunes = saved.profileRecent;
  window.history.replaceState(null, '', START);
});

describe('the Tune sheet', () => {
  it('opens as the modal dialog "Tune" with the field, the unit, the twelve keys and Tune; the field is not focused', async () => {
    renderSheet();
    expect(sheet()).toHaveAttribute('aria-modal', 'true');
    await frame();
    expect(field()).not.toHaveFocus();
    expect(sheet()).toHaveFocus();
    expect(field()).toHaveAttribute('inputmode', 'decimal');
    expect(field()).toHaveAttribute('autocomplete', 'off');
    const unit = within(sheet()).getByRole('radiogroup', { name: 'Unit' });
    expect(within(unit).getByRole('radio', { name: 'MHz' })).toHaveAttribute('aria-checked', 'true');
    expect(within(unit).getByRole('radio', { name: 'kHz' })).toHaveAttribute('aria-checked', 'false');
    const keypad = within(sheet()).getByRole('group', { name: 'Keypad' });
    expect(within(keypad).getAllByRole('button').map(b => b.getAttribute('aria-label') ?? b.textContent)).toEqual(KEYS);
    expect(tuneButton()).toBeInTheDocument();
  });

  it('a key press never takes focus (pointerdown is cancelled) and is a plain button', async () => {
    renderSheet();
    await frame();
    for (const name of KEYS) {
      const button = key(name);
      expect(button).toHaveAttribute('type', 'button');
      // fireEvent returns false when a listener called preventDefault().
      expect(fireEvent.pointerDown(button), name).toBe(false);
    }
    press('1', '4');
    expect(sheet()).toHaveFocus();
  });

  it('1 4 5 . 5 then Tune: VFO A tunes to 145.500 MHz, the tune is remembered with its mode, radio:tuneStarted goes out', async () => {
    const started = vi.fn();
    eventBus.on('radio:tuneStarted', started);
    try {
      const tune = vi.spyOn(sdrService, 'tune');
      renderSheet();
      press('1', '4', '5', '.', '5');
      expect(field()).toHaveValue('145.5');
      fireEvent.click(tuneButton());
      expect(tune).toHaveBeenCalledWith('A', 145_500_000);
      await waitFor(() => expect(sdrService.recentTunes[0]).toEqual({ freqHz: 145_500_000, mode: 'wfm' }));
      expect(vfoA().freqHz).toBe(145_500_000);
      expect(started).toHaveBeenCalledTimes(1);
      // The entry is spent: the next time the sheet opens it starts empty.
      expect(field()).toHaveValue('');
    } finally {
      eventBus.off('radio:tuneStarted', started);
    }
  });

  it('kHz, then 7 0 7 4: bare digits take the chosen unit (7.074 MHz)', async () => {
    renderSheet();
    fireEvent.click(within(sheet()).getByRole('radio', { name: 'kHz' }));
    expect(within(sheet()).getByRole('radio', { name: 'kHz' })).toHaveAttribute('aria-checked', 'true');
    press('7', '0', '7', '4');
    fireEvent.click(tuneButton());
    await waitFor(() => expect(vfoA().freqHz).toBe(7_074_000));
  });

  it('a typed suffix wins over the unit, and "/width" sets the VFO\'s width (162.4/12.5k)', async () => {
    const { user } = renderSheet();
    // The sheet takes focus on its first frame (MobileSheet): typing starts after it.
    await frame();
    await user.type(field(), '162.4/12.5k');
    expect(field()).toHaveValue('162.4/12.5k');
    fireEvent.click(tuneButton());
    await waitFor(() => expect(vfoA().bandwidth).toBe(12_500));
    expect(vfoA().freqHz).toBe(162_400_000);
    // MHz is the unit, a typed k still means kHz.
    await user.type(field(), '7074k{Enter}');
    await waitFor(() => expect(vfoA().freqHz).toBe(7_074_000));
  });

  it('⌫ deletes the last character', () => {
    renderSheet();
    press('1', '4', '5', '.');
    press('Delete the last digit');
    expect(field()).toHaveValue('145');
    press('Delete the last digit', 'Delete the last digit', 'Delete the last digit', 'Delete the last digit');
    expect(field()).toHaveValue('');
  });

  it('an entry that does not read: no tune, aria-invalid, the reason shown and named; the sheet and the text stay; the next edit clears it', () => {
    const started = vi.fn();
    eventBus.on('radio:tuneStarted', started);
    try {
      const tune = vi.spyOn(sdrService, 'tune');
      renderSheet();
      press('9', '9', '9', '9');
      fireEvent.click(tuneButton());
      expect(tune).not.toHaveBeenCalled();
      expect(started).not.toHaveBeenCalled();
      expect(field()).toHaveAttribute('aria-invalid', 'true');
      expect(field()).toHaveValue('9999');
      const reason = within(sheet()).getByText(INVALID);
      expect(reason).toBeVisible();
      expect(field()).toHaveAccessibleDescription(INVALID);
      expect(sheet()).toBeVisible();
      expect(window.location.hash).toBe('#tune');
      press('Delete the last digit');
      expect(field()).not.toHaveAttribute('aria-invalid');
      expect(within(sheet()).queryByText(INVALID)).toBeNull();
      // An empty field reads as nothing either.
      press('Delete the last digit', 'Delete the last digit', 'Delete the last digit');
      fireEvent.click(tuneButton());
      expect(tune).not.toHaveBeenCalled();
      expect(field()).toHaveAttribute('aria-invalid', 'true');
    } finally {
      eventBus.off('radio:tuneStarted', started);
    }
  });

  it('a tune the stick refuses: a polite toast, nothing remembered', async () => {
    vi.spyOn(sdrService, 'tune').mockRejectedValue(new Error('refused'));
    const remember = vi.spyOn(sdrService, 'rememberRecentTune');
    const { control } = renderSheet();
    press('1', '4', '6');
    fireEvent.click(tuneButton());
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledWith(
      'Could not tune VFO A to 146.000 MHz.', 'warning', expect.any(Number), null, { live: 'polite' },
    ));
    expect(remember).not.toHaveBeenCalled();
  });
});

describe('the keypad\'s echo and the caret', () => {
  const status = () => within(sheet()).getByTestId('sdr-tune-echo');

  it('keypad presses are echoed once per pause (400 ms), never per key, by a visually hidden status', () => {
    renderSheet();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      expect(status()).toHaveAttribute('role', 'status');
      expect(status()).toHaveTextContent('');
      press('1', '4');
      act(() => vi.advanceTimersByTime(300));
      press('5');
      act(() => vi.advanceTimersByTime(399));
      expect(status()).toHaveTextContent('');
      act(() => vi.advanceTimersByTime(1));
      expect(status()).toHaveTextContent('145 MHz');
      press('Delete the last digit', 'Delete the last digit', 'Delete the last digit');
      act(() => vi.advanceTimersByTime(400));
      expect(status()).toHaveTextContent('Field empty');
      // In kHz the echo says kHz.
      fireEvent.click(within(sheet()).getByRole('radio', { name: 'kHz' }));
      press('7');
      act(() => vi.advanceTimersByTime(400));
      expect(status()).toHaveTextContent('7 kHz');
    } finally {
      vi.useRealTimers();
    }
  });

  it('typing in the field is not echoed (the screen reader speaks the typing itself)', async () => {
    const { user } = renderSheet();
    await frame();
    await user.type(field(), '145');
    await act(() => new Promise(resolve => setTimeout(resolve, 450)));
    expect(status()).toHaveTextContent('');
  });

  it('with the field focused (the system keyboard), a key goes in at the caret and replaces a selection; ⌫ deletes before the caret', () => {
    renderSheet();
    fireEvent.change(field(), { target: { value: '14.5' } });
    act(() => {
      field().focus();
      field().setSelectionRange(2, 2);
    });
    press('5');
    expect(field()).toHaveValue('145.5');
    expect(field().selectionStart).toBe(3);
    expect(field()).toHaveFocus();
    act(() => field().setSelectionRange(0, 3));
    press('7');
    expect(field()).toHaveValue('7.5');
    expect(field().selectionStart).toBe(1);
    act(() => field().setSelectionRange(1, 1));
    press('Delete the last digit');
    expect(field()).toHaveValue('.5');
    expect(field().selectionStart).toBe(0);
    // Not focused: keys append at the end, whatever selection the field last had.
    act(() => field().blur());
    press('0');
    expect(field()).toHaveValue('.50');
  });
});

describe('the field\'s placeholder', () => {
  it('is the active VFO\'s frequency in the chosen unit: MHz by default, kHz after the switch', () => {
    renderSheet();
    expect(field()).toHaveAttribute('placeholder', '100.000');
    fireEvent.click(within(sheet()).getByRole('radio', { name: 'kHz' }));
    expect(field()).toHaveAttribute('placeholder', '100000');
  });

  it('keeps Hz the entry can say (446.00625 MHz, 7074.5 kHz) and follows the VFO', () => {
    sdrService.vfos[0].freqHz = 446_006_250;
    renderSheet();
    expect(field()).toHaveAttribute('placeholder', '446.00625');
    fireEvent.click(within(sheet()).getByRole('radio', { name: 'kHz' }));
    expect(field()).toHaveAttribute('placeholder', '446006.25');
  });

  it('follows the VFO while the sheet is open: a retune (sdrVfos) changes the hint, in either unit', () => {
    renderSheet();
    expect(field()).toHaveAttribute('placeholder', '100.000');
    const retune = freqHz => {
      sdrService.vfos = [{ ...sdrService.vfos[0], freqHz }];
      act(() => eventBus.emit('sdrVfos', { vfos: sdrService.vfos, activeVfoId: 'A' }));
    };
    retune(7_074_000);
    expect(field()).toHaveAttribute('placeholder', '7.074');
    fireEvent.click(within(sheet()).getByRole('radio', { name: 'kHz' }));
    expect(field()).toHaveAttribute('placeholder', '7074');
    retune(145_500_000);
    expect(field()).toHaveAttribute('placeholder', '145500');
  });

  it('kHz and back to MHz restores the MHz hint, and the typed text is untouched by the switch', () => {
    renderSheet();
    press('1', '2');
    fireEvent.click(within(sheet()).getByRole('radio', { name: 'kHz' }));
    expect(field()).toHaveAttribute('placeholder', '100000');
    expect(field()).toHaveValue('12');
    fireEvent.click(within(sheet()).getByRole('radio', { name: 'MHz' }));
    expect(field()).toHaveAttribute('placeholder', '100.000');
    expect(field()).toHaveValue('12');
  });

  it('is a hint, not a value: the field is empty and Tune on it reads nothing', () => {
    renderSheet();
    expect(field()).toHaveValue('');
    fireEvent.click(tuneButton());
    expect(field()).toHaveAttribute('aria-invalid', 'true');
  });

  it('the placeholder format reads back through the entry parser to the same frequency', () => {
    for (const hz of [100_000_000, 446_006_250, 7_074_000, 1_090_000_000, 600_000]) {
      for (const unit of ['MHz', 'kHz']) {
        const text = placeholderFor(hz, unit);
        expect(parseFrequencyEntry(entryInUnit(text, unit))?.freqHz, `${hz} ${unit} → "${text}"`).toBe(hz);
      }
    }
  });
});

describe('quick bands and recent frequencies', () => {
  it('the pills show the band only, one line each; the anchor they tune is their description; the 2 m pill tunes 145.500 MHz NFM, 12.5 kHz wide, 12.5 kHz steps, and is NOT remembered (a band is not a typed tune)', async () => {
    const started = vi.fn();
    eventBus.on('radio:tuneStarted', started);
    try {
      renderSheet();
      const bands = within(sheet()).getByRole('list', { name: 'Quick bands' });
      // What is drawn is the label alone (the name is exactly
      // that, WCAG 2.5.3); the frequency and mode it tunes are the
      // description, read with the name and never drawn.
      const chips = within(bands).getAllByRole('button');
      expect(chips).toHaveLength(7);
      const names = ['FM 88–108', 'Air 118–137', '2 m', 'Marine', 'PMR446', '70 cm', 'ISM 433'];
      const anchors = [
        '100.000 MHz · WFM', '121.500 MHz · AM', '145.500 MHz · NFM', '156.800 MHz · NFM',
        '446.006 MHz · NFM', '433.500 MHz · NFM', '433.920 MHz · NFM',
      ];
      chips.forEach((chip, i) => {
        expect(chip).toHaveAccessibleName(names[i]);
        expect(chip).toHaveAccessibleDescription(anchors[i]);
        // One drawn line: the button holds the label and nothing else; the
        // anchor sits beside it, visually hidden, and describes it.
        expect(chip.textContent).toBe(names[i]);
        expect(document.getElementById(chip.getAttribute('aria-describedby'))?.textContent).toBe(anchors[i]);
      });
      fireEvent.click(within(bands).getByRole('button', { name: '2 m' }));
      await waitFor(() => expect(vfoA().mode).toBe('nfm'));
      expect(vfoA()).toMatchObject({ freqHz: 145_500_000, bandwidth: 12_500, stepHz: 12_500 });
      expect(started).toHaveBeenCalledTimes(1);
      expect(sdrService.recentTunes).toEqual([]);
      expect(within(sheet()).getByText('Frequencies you type appear here.')).toBeVisible();
    } finally {
      eventBus.off('radio:tuneStarted', started);
    }
  });

  it('the recent list shows the remembered tunes, newest first, with their modes; a press tunes with that mode', async () => {
    sdrService.recentTunes = [{ freqHz: 145_800_000, mode: 'nfm' }, { freqHz: 7_205_000, mode: 'am' }];
    renderSheet();
    const recent = within(sheet()).getByRole('list', { name: 'Recent' });
    expect(within(recent).getAllByRole('button').map(b => b.textContent)).toEqual(['145.800 NFM', '7.205 AM']);
    fireEvent.click(within(recent).getByRole('button', { name: '7.205 AM' }));
    await waitFor(() => expect(vfoA().freqHz).toBe(7_205_000));
    expect(vfoA().mode).toBe('am');
    // Its own mode's default width (AM 8 kHz), not the WFM one it had.
    expect(vfoA().bandwidth).toBe(8_000);
    // Picked again, it moves to the front.
    await waitFor(() => expect(sdrService.recentTunes.map(r => r.freqHz)).toEqual([7_205_000, 145_800_000]));
    expect(within(within(sheet()).getByRole('list', { name: 'Recent' })).getAllByRole('button').map(b => b.textContent))
      .toEqual(['7.205 AM', '145.800 NFM']);
  });

  it('a recent row in the mode the VFO already has keeps its width', async () => {
    sdrService.vfos[0].bandwidth = 150_000;
    sdrService.recentTunes = [{ freqHz: 98_800_000, mode: 'wfm' }];
    renderSheet();
    fireEvent.click(within(sheet()).getByRole('button', { name: '98.800 WFM' }));
    await waitFor(() => expect(vfoA().freqHz).toBe(98_800_000));
    expect(vfoA().bandwidth).toBe(150_000);
  });

  it('no recent tunes yet: the list says where they come from', () => {
    renderSheet();
    expect(within(sheet()).queryByRole('list', { name: 'Recent' })).toBeNull();
    expect(within(sheet()).getByText('Frequencies you type appear here.')).toBeVisible();
  });
});

describe('where the sheet lives', () => {
  const renderColumn = () => renderWithDevice(<SdrCenterColumn />, { wrapper: SdrProvider });

  it('the phone Radio view mounts it: open on #tune while the stick streams', () => {
    renderColumn();
    expect(sheet()).toBeVisible();
    expect(field()).toBeInTheDocument();
  });

  it('closed (no #tune), the sheet is hidden and none of its controls are reachable', () => {
    window.history.replaceState(null, '', START);
    renderColumn();
    expect(screen.queryByRole('dialog', { name: 'Tune' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Frequency' })).toBeNull();
  });

  it('without a streaming stick (lost) the sheet does not open, whatever the hash says', () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: { code: 'lost', at: '2026-10-14T12:44:10.000Z', recordingSaved: false } });
    renderColumn();
    expect(screen.queryByRole('dialog', { name: 'Tune' })).toBeNull();
  });

  it.each([['tablet', { [MOBILE_QUERY]: false, [TABLET_QUERY]: true }], ['desktop', { [MOBILE_QUERY]: false }]])('%s: no Tune sheet and no keypad', (_, media) => {
    setMedia(media);
    renderColumn();
    expect(screen.queryByRole('dialog', { name: 'Tune' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Frequency' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Keypad' })).toBeNull();
  });

  it('turned to a tablet with focus in the open sheet: focus goes to the frequency field once the page is live again, never <body>', async () => {
    renderColumn();
    await frame();
    act(() => key('1').focus());
    expect(key('1')).toHaveFocus();
    act(() => setMedia({ [MOBILE_QUERY]: false, [TABLET_QUERY]: true }));
    await frame();
    await frame();
    expect(document.activeElement).not.toBe(document.body);
    const spin = screen.getByRole('spinbutton', { name: 'VFO A frequency' });
    expect(spin).toHaveFocus();
    expect(spin.closest('[inert]')).toBeNull();
  });

  it('in the workspace a Tune closes the sheet and focus goes back to the control that opened it', async () => {
    window.history.replaceState(null, '', START);
    renderWithDevice(
      <>
        {/* Stands in for the BottomBar's Tune button. */}
        <button type="button">Opener</button>
        <SdrWorkspace />
      </>,
      { wrapper: SdrProvider },
    );
    await screen.findByTestId('sdr-workspace');
    const opener = screen.getByRole('button', { name: 'Opener' });
    act(() => opener.focus());
    act(() => openView('tune'));
    await frame();
    expect(sheet()).toHaveFocus();
    press('1', '4', '5', '.', '8');
    fireEvent.click(tuneButton());
    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(screen.queryByRole('dialog', { name: 'Tune' })).toBeNull();
    expect(opener).toHaveFocus();
    await waitFor(() => expect(vfoA().freqHz).toBe(145_800_000));
  });
});
