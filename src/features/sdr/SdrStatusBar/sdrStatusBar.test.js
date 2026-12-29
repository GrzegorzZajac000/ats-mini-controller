/* Contract: the strip keeps full accessible names when it drops visible words, and its drop rules stay where the Polish width budget put them.
 * A running capture shows "● REC 02:13" (text, not colour; never dropped by width); the timer is not live, the start and the save are announced once each. */
import { readFileSync } from 'node:fs';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { MOBILE_QUERY, TABLET_QUERY } from '@/hooks/useMediaQuery';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import VH from '@/ui/VisuallyHidden/VisuallyHidden.module.scss';
import { setMedia } from '../../../../tests/setup/browserStubs';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { SIDE_PANEL_ID, setSidePanelOpen } from '../sidePanelStore';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import SdrStatusBar from './SdrStatusBar';
import { resetOverload } from '../useOverload';
import { FILE_INFO, fileSession, keepService } from '../../../../tests/unit/helpers/sdrFileUi';

// Render counts of the strip's children (transparent wrappers): a <Profiler>
// does not report an update that reaches its subtree through a context
// provider above it (React 19; see tests/unit/sdrPerf.test.js), which is
// exactly how the levels context reached the strip.
const renders = vi.hoisted(() => ({ tools: 0, chip: 0, logbook: 0 }));
vi.mock('./SdrToolsMenu', async importOriginal => {
  const actual = await importOriginal();
  const Counted = props => { renders.tools += 1; return <actual.default {...props} />; };
  return { ...actual, default: Counted };
});
vi.mock('./SdrConnectionMenu', async importOriginal => {
  const actual = await importOriginal();
  const Counted = props => { renders.chip += 1; return <actual.default {...props} />; };
  return { ...actual, default: Counted };
});
vi.mock('@/components/LogbookPanel/LogbookPanel', async importOriginal => {
  const actual = await importOriginal();
  const Counted = props => { renders.logbook += 1; return <actual.default {...props} />; };
  return { ...actual, default: Counted };
});

// The open-file flow is useOpenIqFile's: the chip menu only asks it.
const openIq = vi.hoisted(() => ({ openPicker: null }));
vi.mock('../SdrIqFile/useOpenIqFile', () => {
  const useOpenIqFile = () => ({
    openPicker: openIq.openPicker ?? (() => {}),
    openFiles: async () => {},
    openRecording: async () => {},
    opening: false,
    input: null,
    dialog: null,
    alert: null,
  });
  return { useOpenIqFile, default: useOpenIqFile };
});

const scss = readFileSync('src/features/sdr/SdrStatusBar/SdrStatusBar.module.scss', 'utf8');
// The rule block of one selector, so a pin cannot be satisfied by another's media query.
const block = (selector) => {
  const start = scss.indexOf(`${selector} {`);
  expect(start, `${selector} rule exists`).toBeGreaterThan(-1);
  return scss.slice(start, scss.indexOf('\n}\n', start));
};

const CLEAN = { stats: null, streamHealth: { dropping: false, dropped: 0, pct: 0, lostPerSec: 0 } };
const DROPPING = { stats: null, streamHealth: { dropping: true, dropped: 0, pct: 50, lostPerSec: 1 } };

describe('SdrStatusBar', () => {
  const saved = {
    status: sdrService.status,
    error: sdrService.error,
    deviceInfo: sdrService.deviceInfo,
    settings: { ...sdrService.settings },
    recordings: sdrService.recordings,
  };
  afterEach(() => {
    Object.assign(sdrService, { ...saved, settings: { ...saved.settings } });
    // The store keeps the last health it heard: leave it clean for the next test.
    eventBus.emit('sdrHealth', CLEAN);
  });

  const status = next => {
    Object.assign(sdrService, next);
    act(() => eventBus.emit('sdrStatus', sdrService.snapshotStatus()));
  };

  it('lost: keeps the frequency, says "No stream", reads "Disconnected" and offers Reconnect and Close, not Device info', async () => {
    Object.assign(sdrService, {
      status: SDR_STATUS.ERROR,
      error: { code: 'lost', at: '2026-10-14T12:44:10.000Z', recordingSaved: false },
      deviceInfo: { label: 'Blog V4', tuner: 'R828D', serialNumber: '1', vendorId: 1, productId: 2 },
    });
    const { user } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const bar = screen.getByTestId('sdr-status-bar');
    expect(bar).not.toHaveTextContent('Stream OK');
    expect(bar).toHaveTextContent('No stream');
    expect(bar).toHaveTextContent('145.500.000');
    expect(bar).not.toHaveTextContent('RATE');
    await user.click(screen.getByRole('button', { name: /Receiver connection: Disconnected/ }));
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close the receiver' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Device info' })).not.toBeInTheDocument();
  });

  it('names Logbook and Radio tools in full even when their words are visually hidden', () => {
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    expect(screen.getByRole('button', { name: 'Logbook' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Radio tools' })).toBeInTheDocument();
  });

  it('shows REC with the elapsed time outside any live region, and announces start and save once', () => {
    sdrService.status = SDR_STATUS.RUNNING;
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    let live;
    act(() => { live = sdrService.addRecording({ fileName: '145500000_NFM_x.wav', format: 'Audio' }); });
    expect(screen.getByRole('status')).toHaveTextContent('Recording started: 145500000_NFM_x.wav');
    act(() => { sdrService.updateRecordingProgress(live.id, { durationSec: 133, bytes: 1 }); });
    const timer = screen.getByText('02:13');
    expect(timer.closest('[role="status"], [aria-live]')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Recording started'); // a tick announces nothing
    act(() => { sdrService.finishRecording(live.id, { durationSec: 134, bytes: 2 }); });
    expect(screen.getByRole('status')).toHaveTextContent('Recording saved: 145500000_NFM_x.wav');
    expect(screen.queryByText('02:13')).not.toBeInTheDocument();
  });

  it('names REC in words, says when the squelch gate pauses it, and keeps the item through a page remount without re-announcing', () => {
    sdrService.status = SDR_STATUS.RUNNING;
    let live;
    act(() => { live = sdrService.addRecording({ fileName: 'a.wav', format: 'Audio' }); });
    // Mounted while a capture already runs (a language switch remounts the strip): shown, not announced.
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const rec = screen.getByTestId('sdr-rec');
    expect(rec).toHaveTextContent(/^Recording\s*REC\s*00:00$/);
    expect(screen.getByRole('status')).toHaveTextContent('');
    act(() => { sdrService.setRecordingPaused(live.id, true); });
    expect(rec).toHaveTextContent(/REC\s*00:00\s*· paused$/);
    // An audio + IQ session is one start: both files in one announcement.
    act(() => { sdrService.finishRecording(live.id, {}); });
    act(() => {
      sdrService.addRecording({ fileName: 'b.wav', format: 'Audio' });
      sdrService.addRecording({ fileName: 'b_iq.wav', format: 'IQ', kind: 'iq' });
    });
    expect(screen.getByRole('status')).toHaveTextContent('Recording started: b.wav, b_iq.wav');
  });

  it('while a stopped capture is still being saved REC says "saving…" in place of a frozen timer, and announces only the save', () => {
    sdrService.status = SDR_STATUS.RUNNING;
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    let live;
    act(() => { live = sdrService.addRecording({ fileName: 'big_iq.wav', format: 'IQ', kind: 'iq' }); });
    act(() => { sdrService.updateRecordingProgress(live.id, { durationSec: 133, bytes: 1 }); });
    act(() => { sdrService.patchRecording(live.id, { saving: true }); });
    const rec = screen.getByTestId('sdr-rec');
    expect(rec).toHaveTextContent(/^Recording\s*REC\s*saving…$/);
    expect(screen.queryByText('02:13')).not.toBeInTheDocument();
    expect(rec.closest('[role="status"], [aria-live]')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Recording started: big_iq.wav');
    act(() => { sdrService.finishRecording(live.id, { durationSec: 134, bytes: 2 }); });
    expect(screen.getByRole('status')).toHaveTextContent('Recording saved: big_iq.wav');
  });

  it('a capture whose file could not be finished is not announced as saved', () => {
    sdrService.status = SDR_STATUS.RUNNING;
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    let live;
    act(() => { live = sdrService.addRecording({ fileName: 'lost.wav', format: 'Audio' }); });
    act(() => { sdrService.finishRecording(live.id, { failed: true }); });
    expect(screen.queryByTestId('sdr-rec')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Recording started: lost.wav');
  });

  it('a capture deleted while it runs is not announced as saved', () => {
    sdrService.status = SDR_STATUS.RUNNING;
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    let live;
    act(() => { live = sdrService.addRecording({ fileName: 'gone.wav', format: 'Audio' }); });
    act(() => { sdrService.recordings = sdrService.recordings.filter(r => r.id !== live.id); sdrService.emitRecordings(true); });
    expect(screen.queryByTestId('sdr-rec')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Recording started: gone.wav');
  });

  it('a capture a write failure ended is not announced saved; a timed stop is', () => {
    sdrService.status = SDR_STATUS.RUNNING;
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    let live;
    act(() => { live = sdrService.addRecording({ fileName: 'broken.wav', format: 'Audio' }); });
    // failSession(): the rows end 'done' and empty, then the reason (both before React renders).
    act(() => {
      sdrService.finishRecording(live.id, { durationSec: 0, bytes: 0 });
      eventBus.emit('sdrRecordingAutoStopped', 'writeError');
    });
    expect(screen.getByRole('status')).toHaveTextContent('Recording started: broken.wav');
    expect(screen.getByRole('status')).not.toHaveTextContent('saved');
    act(() => { live = sdrService.addRecording({ fileName: 'timed.wav', format: 'Audio' }); });
    act(() => {
      sdrService.finishRecording(live.id, { durationSec: 60, bytes: 100 });
      eventBus.emit('sdrRecordingAutoStopped', 'time');
    });
    expect(screen.getByRole('status')).toHaveTextContent('Recording saved: timed.wav');
  });

  it('one session ending as the next starts says both, not a merge', () => {
    sdrService.status = SDR_STATUS.RUNNING;
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    let first;
    act(() => { first = sdrService.addRecording({ fileName: 'first.wav', format: 'Audio' }); });
    act(() => {
      sdrService.finishRecording(first.id, { durationSec: 300, bytes: 100 });
      sdrService.addRecording({ fileName: 'second.wav', format: 'Audio' });
    });
    expect(screen.getByRole('status')).toHaveTextContent('Recording saved: first.wav. Recording started: second.wav');
    act(() => { sdrService.finishRecording(sdrService.recordings.at(-1).id, { durationSec: 1, bytes: 100 }); });
    expect(screen.getByRole('status')).toHaveTextContent(/^Recording saved: second\.wav$/);
  });

  it('reads GAIN AGC when the tuner gain is automatic', () => {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.settings = { ...sdrService.settings, gainMode: 'auto' };
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    expect(screen.getByTestId('sdr-status-bar')).toHaveTextContent(/GAIN\s*AGC/);
  });

  it('puts the drop warning in the polite status region, not the alert one', () => {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.settings = { ...sdrService.settings, sampleRate: 2_400_000 };
    const { control } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrHealth', CLEAN));
    act(() => eventBus.emit('sdrHealth', DROPPING));
    expect(control.toast.showToast).toHaveBeenCalledWith(
      'The receiver is losing samples at 2.4 MS/s.', 'warning', 8000,
      { label: 'Use 1.8 MS/s', onClick: expect.any(Function) }, { live: 'polite' },
    );
  });

  it('while dropping, "Lower to 1.8 MS/s" sits beside the state, sets that rate in one press, and is not a live region', async () => {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.settings = { ...sdrService.settings, sampleRate: 2_400_000 };
    const set = vi.spyOn(sdrService, 'setSampleRate').mockResolvedValue(undefined);
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const bar = screen.getByTestId('sdr-status-bar');
    expect(within(bar).queryByRole('button', { name: /^Lower to/ })).toBeNull();
    act(() => eventBus.emit('sdrHealth', CLEAN));
    act(() => eventBus.emit('sdrHealth', DROPPING));
    const lower = within(bar).getByRole('button', { name: 'Lower to 1.8 MS/s' });
    // Its words are its name; the visible short form ("1.8 MS/s") is part of it.
    expect(lower).toHaveTextContent('1.8 MS/s');
    expect(lower.closest('[role="status"], [role="alert"], [aria-live]')).toBeNull();
    fireEvent.click(lower);
    await waitFor(() => expect(set).toHaveBeenCalledWith(1_800_000));
    set.mockRestore();
  });

  it('offers no step down for a verdict still held from the old rate, nor at the lowest rate', () => {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.settings = { ...sdrService.settings, sampleRate: 2_400_000 };
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const bar = screen.getByTestId('sdr-status-bar');
    const lower = () => within(bar).queryByRole('button', { name: /^Lower to/ });
    act(() => eventBus.emit('sdrHealth', CLEAN));
    act(() => eventBus.emit('sdrHealth', DROPPING));
    expect(lower()).not.toBeNull();
    // The rate changed under a held "dropping": nothing offered until a clean reading at 1.8.
    sdrService.settings = { ...sdrService.settings, sampleRate: 1_800_000 };
    act(() => eventBus.emit('sdrSettings', sdrService.snapshotSettings()));
    expect(lower()).toBeNull();
    act(() => eventBus.emit('sdrHealth', CLEAN));
    act(() => eventBus.emit('sdrHealth', DROPPING));
    // The next rate down from 1.8 (1.536 MS/s, as fmt.rate writes it).
    expect(lower()).toHaveAccessibleName(/^Lower to 1\.5\d* MS\/s$/);
    // The lowest rate has nothing lower.
    sdrService.settings = { ...sdrService.settings, sampleRate: 250_000 };
    act(() => eventBus.emit('sdrSettings', sdrService.snapshotSettings()));
    act(() => eventBus.emit('sdrHealth', CLEAN));
    act(() => eventBus.emit('sdrHealth', DROPPING));
    expect(lower()).toBeNull();
  });

  it('phones get no "Lower to" in the strip (it holds no control); the toast still offers the rate', () => {
    setMedia({ [MOBILE_QUERY]: true });
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.settings = { ...sdrService.settings, sampleRate: 2_400_000 };
    const { control } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrHealth', CLEAN));
    act(() => eventBus.emit('sdrHealth', DROPPING));
    expect(within(screen.getByTestId('sdr-status-bar')).queryByRole('button', { name: /^Lower to/ })).toBeNull();
    expect(control.toast.showToast).toHaveBeenCalledWith(expect.stringMatching(/losing samples/), 'warning', 8000, expect.objectContaining({ label: 'Use 1.8 MS/s' }), { live: 'polite' });
  });

  it('the button takes the Rate readout\'s place, and the desktop readouts below 1680 px', () => {
    expect(block('.bar:has(.lowerRate) .inner .rate')).toContain('display: none');
    expect(block('.bar:has(.lowerRate) :is(.inner .meters, [data-meters-divider])')).toContain('max-width: 1679.98px');
    expect(block('.inner .lowerRate')).toContain('flex: none');
  });

  it('a narrow tablet with REC beside the button gives the frequency up, never REC or the state', () => {
    const rule = block(".bar[data-presentation='tablet']:has(.rec):has(.lowerRate) .inner .frequency");
    expect(rule).toContain('max-width: 759.98px');
    expect(rule).toContain('display: none');
    expect(scss).not.toMatch(/:has\(\.lowerRate\)[^{]*\.(rec|stream|streamState)\s*\{[^}]*display: none/);
  });

  it('warns again for the new stream after a loss and a Reconnect at the same rate', () => {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.settings = { ...sdrService.settings, sampleRate: 2_400_000 };
    const { control } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const drops = () => control.toast.showToast.mock.calls.filter(([message]) => /losing samples/.test(message));
    act(() => eventBus.emit('sdrHealth', CLEAN));
    act(() => eventBus.emit('sdrHealth', DROPPING));
    act(() => eventBus.emit('sdrHealth', DROPPING));
    expect(drops()).toHaveLength(1);
    status({
      status: SDR_STATUS.ERROR,
      error: { code: 'lost', at: '2026-10-14T12:44:10.000Z', recordingSaved: false },
      deviceInfo: { label: 'Blog V4', tuner: 'R828D', serialNumber: '1', vendorId: 1, productId: 2 },
    });
    act(() => eventBus.emit('sdrHealth', CLEAN));
    status({ status: SDR_STATUS.RUNNING, error: null });
    act(() => eventBus.emit('sdrHealth', CLEAN));
    act(() => eventBus.emit('sdrHealth', DROPPING));
    expect(drops()).toHaveLength(2);
  });

  it('shows the divider before the meters only with the meters', () => {
    sdrService.status = SDR_STATUS.RUNNING;
    const { unmount } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const bar = screen.getByTestId('sdr-status-bar');
    expect(bar.querySelector('[data-meters-divider]')).not.toBeNull();
    unmount();
    Object.assign(sdrService, {
      status: SDR_STATUS.ERROR,
      error: { code: 'lost', at: '2026-10-14T12:45:10.000Z', recordingSaved: false },
      deviceInfo: { label: 'Blog V4', tuner: 'R828D', serialNumber: '1', vendorId: 1, productId: 2 },
    });
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    expect(screen.getByTestId('sdr-status-bar').querySelector('[data-meters-divider]')).toBeNull();
  });

  it('never drops REC or its timer by width; the meters divider goes with the meters', () => {
    expect(block('.metersDivider')).toContain('max-width: 1439.98px');
    const rec = block('.inner .rec');
    expect(rec).not.toMatch(/display:\s*none|visually-hidden/);
    expect(rec).toContain('flex: none');
  });

  it('drops items at the widths the width budget was sized for', () => {
    // Desktop (from 1280).
    expect(block('.inner .meters')).toContain('max-width: 1439.98px');
    expect(block('.streamDetail')).toContain('max-width: 1439.98px');
    // "UTC" sits under the time, so it costs no width and is never dropped.
    expect(block('.utcSuffix')).not.toMatch(/display:\s*none/);
    // The detail sits under the state (two lines), so the dropping detail adds only
    // what it is wider than the state (Polish: 70 px, with 222 to spare at 1440 with REC, measured
    // 2026-10-16) and follows the same 1440 rung; the old "below 1600 while dropping" rung is gone.
    expect(scss).not.toContain('.stream[data-dropping] .streamDetail {');
    expect(scss).not.toContain('max-width: 1599.98px');
    // On desktop the stream is a column: state over detail.
    expect(block('.stream')).toMatch(/@include desktop \{[\s\S]*flex-direction: column/);
    // The stream state and the mode badge are never dropped by width (tablets and phones show
    // them; a phone hides the word only while the stream is fine, in the component).
    expect(block('.streamState')).not.toMatch(/display: none|visually-hidden/);
    expect(block('.stream')).not.toMatch(/display: none/);
    expect(scss).not.toContain('.inner .mode');
    // Tablets: Radio tools is its icon (the words stay its name); "MHz" is read, not shown, below 1280.
    expect(block('.inner .toolsLabel')).toMatch(/below-desktop[\s\S]*visually-hidden/);
    expect(block('.inner .unit')).toMatch(/below-desktop[\s\S]*visually-hidden/);
  });

  it('sizes the tablet strip by its own rungs, measured against Polish and German', () => {
    const chipLabel = block('.inner .chip [data-state] > :last-child');
    // Every tablet width: a long product name ends in an ellipsis (the R820T's "RTL2838UHIDIR").
    expect(chipLabel).toMatch(/@include tablet[\s\S]*text-overflow: ellipsis/);
    // Below 834 the chip is its dot; below 1024 too while REC shows or the stream is not fine
    // (both only with a stick: see the next case).
    expect(chipLabel).toMatch(/max-width: 833.98px\) \{\s*@include visually-hidden/);
    expect(chipLabel).toMatch(/:has\(\.rec, \.stream:not\(\[data-stream='ok'\]\)\) & \{\s*@media \(min-width: \$bp-tablet\) and \(max-width: 1023.98px\) \{\s*@include visually-hidden/);
    // Below 834 the frequency is one size down and the state word may take two lines.
    expect(block('.freqValue')).toMatch(/max-width: 833.98px\) \{\s*@include type\('display-frequency-m'\)/);
    expect(block('.streamState')).toMatch(/max-width: 833.98px\) \{[\s\S]*white-space: normal/);
    // Rate gives way to REC and the state words below 834 (tablets) and below 390 (phones).
    const rate = block(".bar:has(.rec, .stream:not([data-stream='ok'])) .rate");
    // Up to 1024 (the strip volume took the room; German REC + drop was 92 px short at 834).
    expect(rate).toMatch(/min-width: \$bp-tablet\) and \(max-width: 1023.98px\) \{\s*display: none/);
    expect(rate).toMatch(/max-width: 389.98px\) \{\s*display: none/);
  });

  it('shows the chip as its dot only while a stick is connected or lost (no stick: "Not connected" keeps its words)', () => {
    const label = block('.inner .chip [data-state] > :last-child');
    for (const rule of label.match(/@include visually-hidden/g) ?? []) expect(rule).toBeTruthy();
    // Every hiding rule sits under the connected strip.
    expect(label).not.toMatch(/^\s{2}@media[^\n]*833\.98px\) \{\s*@include visually-hidden/m);
    expect(label).toMatch(/\.bar\[data-connected\] & \{\s*@media \(min-width: \$bp-tablet\) and \(max-width: 833.98px\) \{\s*@include visually-hidden/);
    expect(label).toMatch(/\.bar\[data-connected\]:has\(\.rec, \.stream:not\(\[data-stream='ok'\]\)\) & \{\s*@media \(min-width: \$bp-tablet\) and \(max-width: 1023.98px\) \{\s*@include visually-hidden/);
  });

  it('gives the chip a 48 px press on touch without moving the strip: a transparent box round the pill', () => {
    // 8 px above and below, 16 px into the strip's start padding, nothing past its end (no overflow).
    expect(block('.inner .chip > button')).toMatch(/@include touch \{[\s\S]*position: relative[\s\S]*&::before \{[\s\S]*inset-block: -8px;\s*inset-inline: -16px 0;/);
  });

  it('a phone with REC and a stream that is not fine shows those two, and never drops REC', () => {
    expect(block(".bar:has(.rec):has(.stream:not([data-stream='ok'])) :is(.frequency, .rate)")).toMatch(/@include mobile \{\s*display: none/);
    expect(block('.inner .rec')).not.toMatch(/display:\s*none|visually-hidden/);
  });

  it('makes room for REC by its own rungs, sized against Polish, and leaves the unrecorded strip alone', () => {
    // Logbook and Radio tools are icons at every width while a capture runs (Polish at 1440: 158 px short).
    expect(block('.bar:has(.rec, .lowerRate) .logbookLabel')).toMatch(/visually-hidden/);
    expect(block('.bar:has(.rec, .lowerRate) .logbookLabel')).not.toMatch(/max-width/);
    expect(block('.bar:has(.rec, .lowerRate) .toolsLabel')).toMatch(/visually-hidden/);
    expect(block('.bar:has(.rec, .lowerRate) .toolsLabel')).not.toMatch(/max-width/);
    // Below 1100 "· paused" and "saving…" are read, not shown (Polish at 880: 92 px short).
    expect(block('.inner .recPaused')).toMatch(/max-width: 1099.98px[\s\S]*visually-hidden/);
    expect(block('.inner .recSaving')).toMatch(/max-width: 1099.98px[\s\S]*visually-hidden/);
    // The clock is the desktop's (the component renders it there only): no width rule.
    expect(block('.utc')).not.toMatch(/@media|@include/);
  });
});

/* Contract (tablet and phone designs): the strip by
 * presentation. Tablet: chip, frequency, mode, Rate and the stream state in
 * words, then the side panel's drawer button and Radio tools as an icon; no
 * Gain, PPM, clock or Logbook button (Logbook is a Radio tools item there).
 * Phone: frequency, mode, Rate and a decorative stream dot; the state word is
 * read, not shown, while the stream is fine, and shown when it is not (state
 * never by colour alone). The logbook opens on `sdrOpenLogbook` too (the More
 * sheet, ⌘K), and focus comes back to whatever had it, or, when that has gone,
 * to the frequency field. */
describe('SdrStatusBar by presentation', () => {
  const saved = {
    status: sdrService.status,
    error: sdrService.error,
    deviceInfo: sdrService.deviceInfo,
  };
  const STICK = { label: 'Blog V4', tuner: 'R828D', serialNumber: '1', vendorId: 1, productId: 2 };
  const LOST = { status: SDR_STATUS.ERROR, error: { code: 'lost', at: '2026-10-15T12:44:10.000Z', recordingSaved: false }, deviceInfo: STICK };
  afterEach(() => {
    Object.assign(sdrService, saved);
    act(() => setSidePanelOpen(false));
    eventBus.emit('sdrHealth', CLEAN);
  });
  const running = () => Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: STICK });
  const shown = el => !el.closest(`.${VH.hidden}`);

  it('tablet: chip, frequency, mode, Rate and the stream word; Radio tools; no Gain, PPM, clock or Logbook button', () => {
    setMedia({ [TABLET_QUERY]: true });
    running();
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const bar = screen.getByTestId('sdr-status-bar');
    expect(within(bar).getByRole('button', { name: 'Receiver connection: USB · Blog V4' })).toBeInTheDocument();
    expect(bar).toHaveTextContent('145.500.000');
    expect(bar).toHaveTextContent('NFM');
    expect(within(bar).getByText('RATE')).toBeInTheDocument();
    // The readouts' terms (the tools menu's descriptions say "PPM" too).
    expect(within(bar).queryByText('GAIN')).not.toBeInTheDocument();
    expect(within(bar).queryByText('PPM')).not.toBeInTheDocument();
    expect(shown(within(bar).getByText('Stream OK'))).toBe(true);
    // The clock is the only <time> outside a recording.
    expect(bar.querySelector('time')).toBeNull();
    expect(within(bar).queryByRole('button', { name: 'Logbook' })).not.toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Radio tools' })).toBeInTheDocument();
  });

  it('tablet: the drawer button names the side panel, controls it, follows its open state and asks the workspace to toggle it', async () => {
    setMedia({ [TABLET_QUERY]: true });
    running();
    const { user } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const toggle = screen.getByTestId('sdr-side-toggle');
    expect(toggle).toHaveRole('button');
    expect(toggle).toHaveAccessibleName('Bookmarks, stations and scanner');
    expect(toggle).toHaveAttribute('aria-controls', SIDE_PANEL_ID);
    expect(SIDE_PANEL_ID).toBe('sdr-side-panel');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    act(() => setSidePanelOpen(true));
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    act(() => setSidePanelOpen(false));
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const asked = vi.fn();
    eventBus.on('sdrToggleSidePanel', asked);
    await user.click(toggle);
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('tablet: the drawer button stays while the stick is lost (the drawer does) and is gone without a stick', () => {
    setMedia({ [TABLET_QUERY]: true });
    Object.assign(sdrService, LOST);
    const { unmount } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    expect(screen.getByTestId('sdr-side-toggle')).toBeInTheDocument();
    expect(shown(screen.getByText('No stream'))).toBe(true);
    unmount();
    Object.assign(sdrService, { status: SDR_STATUS.IDLE, error: null, deviceInfo: null });
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    expect(screen.queryByTestId('sdr-side-toggle')).not.toBeInTheDocument();
  });

  it('desktop: the Logbook button and the clock, no drawer button', () => {
    running();
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const bar = screen.getByTestId('sdr-status-bar');
    expect(within(bar).getByRole('button', { name: 'Logbook' })).toBeInTheDocument();
    expect(bar.querySelector('time')).not.toBeNull();
    expect(screen.queryByTestId('sdr-side-toggle')).not.toBeInTheDocument();
  });

  // The stick is named in the header's and the chip's accessible
  // names, the chip menu, Source and Device info; on the chip it shows "USB".
  it.each([['desktop', {}], ['tablet', { [TABLET_QUERY]: true }]])('%s: the chip shows the dot and "USB" only, its name keeps the stick', (_, media) => {
    setMedia(media);
    running();
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const chip = within(screen.getByTestId('sdr-status-bar')).getByRole('button', { name: 'Receiver connection: USB · Blog V4' });
    expect(chip).toHaveTextContent(/^USB$/);
  });

  // The master volume is reachable from the strip on desktop
  // and tablet at all times (the phone keeps its Radio-view volume row).
  describe('master volume', () => {
    const savedVolume = sdrService.settings.volume;
    afterEach(() => { sdrService.settings.volume = savedVolume; });

    it.each([['desktop', {}], ['tablet', { [TABLET_QUERY]: true }]])('%s: a mute toggle and a named Master volume range drive the master volume', async (_, media) => {
      setMedia(media);
      running();
      sdrService.settings.volume = 40;
      const setVolume = vi.spyOn(sdrService, 'setVolume');
      const { user } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
      const bar = screen.getByTestId('sdr-status-bar');
      const range = within(bar).getByRole('slider', { name: 'Master volume' });
      expect(range).toHaveValue('40');
      expect(range).toHaveAttribute('aria-valuetext', '40 %');
      const mute = within(bar).getByRole('button', { name: 'Mute the receiver' });
      expect(mute).toHaveAttribute('aria-pressed', 'false');
      await user.click(mute);
      expect(setVolume).toHaveBeenLastCalledWith(0);
      expect(mute).toHaveAttribute('aria-pressed', 'true');
      // Unmuting brings back the level it had.
      await user.click(mute);
      expect(setVolume).toHaveBeenLastCalledWith(40);
      setVolume.mockRestore();
    });

    // Only with a stick (streaming or lost); the connect
    // screen has nothing to play.
    it('is not rendered without a stick', () => {
      Object.assign(sdrService, { status: SDR_STATUS.IDLE, error: null, deviceInfo: null });
      renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
      expect(within(screen.getByTestId('sdr-status-bar')).queryByRole('slider')).not.toBeInTheDocument();
    });

    it('is there while the stick is lost', () => {
      Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: { code: 'lost', at: '2026-10-15T12:00:00.000Z', recordingSaved: false } });
      renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
      expect(within(screen.getByTestId('sdr-status-bar')).getByRole('slider', { name: 'Master volume' })).toBeInTheDocument();
    });

    it('unmute after the slider went to zero gives back the last audible level', () => {
      running();
      sdrService.settings.volume = 40;
      const setVolume = vi.spyOn(sdrService, 'setVolume');
      renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
      const bar = screen.getByTestId('sdr-status-bar');
      const range = within(bar).getByRole('slider', { name: 'Master volume' });
      fireEvent.change(range, { target: { value: '65' } });
      fireEvent.change(range, { target: { value: '0' } });
      expect(within(bar).getByRole('button', { name: 'Mute the receiver' })).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(within(bar).getByRole('button', { name: 'Mute the receiver' }));
      expect(setVolume).toHaveBeenLastCalledWith(65);
      setVolume.mockRestore();
    });

    it('never drops the range by width; a tablet below 834 px drops only the mute', () => {
      expect(block('.volumeRange')).not.toMatch(/display:\s*none|visually-hidden/);
      expect(block('.volumeMute')).toMatch(/max-width: 833.98px\) \{\s*display: none/);
      expect(block('.volumeMute')).toMatch(/:has\(\.rec, \.stream:not\(\[data-stream='ok'\]\)\) & \{\s*@media \(min-width: \$bp-tablet\) and \(max-width: 1023.98px\) \{\s*display: none/);
    });

    it('phone: none in the strip (the Radio view has its volume row)', () => {
      setMedia({ [MOBILE_QUERY]: true });
      running();
      renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
      expect(within(screen.getByTestId('sdr-status-bar')).queryByRole('slider')).not.toBeInTheDocument();
    });
  });

  it('desktop: the UTC clock has no icon and stacks the time over "UTC"', () => {
    running();
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const clock = screen.getByTestId('sdr-status-bar').querySelector('time').closest('p');
    expect(clock.querySelector('svg')).toBeNull();
    expect(block('.utc')).toMatch(/flex-direction:\s*column/);
  });

  it('phone: frequency, mode, Rate and a decorative dot; "Stream OK" is read, not shown; no chip, Radio tools, Logbook or clock', () => {
    setMedia({ [MOBILE_QUERY]: true });
    running();
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const bar = screen.getByTestId('sdr-status-bar');
    expect(bar).toHaveTextContent('145.500.000');
    expect(bar).toHaveTextContent('NFM');
    expect(within(bar).getByText('RATE')).toBeInTheDocument();
    expect(within(bar).getByText('Stream OK')).toHaveClass(VH.hidden);
    const dot = bar.querySelector('[data-stream-dot]');
    expect(dot).not.toBeNull();
    expect(dot).toHaveAttribute('aria-hidden', 'true');
    expect(within(bar).queryAllByRole('button')).toEqual([]);
    expect(bar.querySelector('time')).toBeNull();
    expect(screen.queryByTestId('sdr-side-toggle')).not.toBeInTheDocument();
    // No chip at all (the header's chip is the phone's): not a hidden one,
    // which kept its open menu or Device info dialog alive out of sight.
    expect(bar.querySelector('[data-state]')).toBeNull();
    expect(bar).not.toHaveTextContent('USB · Blog V4');
  });

  it('phone: the stream word shows while samples drop and while the stream is lost', () => {
    setMedia({ [MOBILE_QUERY]: true });
    running();
    const { unmount } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrHealth', DROPPING));
    const word = within(screen.getByTestId('sdr-status-bar')).getByText('Dropping samples');
    expect(shown(word)).toBe(true);
    expect(screen.getByTestId('sdr-status-bar')).not.toHaveTextContent('Stream OK');
    act(() => eventBus.emit('sdrHealth', CLEAN));
    expect(within(screen.getByTestId('sdr-status-bar')).getByText('Stream OK')).toHaveClass(VH.hidden);
    unmount();
    Object.assign(sdrService, LOST);
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    expect(shown(within(screen.getByTestId('sdr-status-bar')).getByText('No stream'))).toBe(true);
  });

  it('sdrOpenLogbook opens the logbook; closing it puts focus back on the control that had it', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    running();
    const { user } = renderWithDevice(<><button type="button">More</button><SdrStatusBar /></>, { wrapper: SdrProvider });
    const more = screen.getByRole('button', { name: 'More' });
    more.focus();
    act(() => eventBus.emit('sdrOpenLogbook'));
    const dialog = screen.getByRole('dialog', { name: 'Logbook' });
    expect(dialog).toHaveAttribute('open');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(dialog).not.toHaveAttribute('open'));
    await waitFor(() => expect(more).toHaveFocus());
  });

  it('when the control that opened the logbook has gone (the More tile), focus lands on the frequency field, never on <body>', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    running();
    const { user } = renderWithDevice(<><input aria-label="VFO A frequency" data-sdr-freq="" /><SdrStatusBar /></>, { wrapper: SdrProvider });
    const tile = document.createElement('button');
    tile.textContent = 'Logbook tile';
    document.body.append(tile);
    tile.focus();
    act(() => eventBus.emit('sdrOpenLogbook'));
    tile.remove();
    const dialog = screen.getByRole('dialog', { name: 'Logbook' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(dialog).not.toHaveAttribute('open'));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'VFO A frequency' })).toHaveFocus());
  });

  it('a strip control that a resize takes away hands focus on (Radio tools when there, else the frequency field)', async () => {
    running();
    renderWithDevice(<><input aria-label="VFO A frequency" data-sdr-freq="" /><SdrStatusBar /></>, { wrapper: SdrProvider });
    // Desktop → tablet: the Logbook button becomes a Radio tools item.
    screen.getByRole('button', { name: 'Logbook' }).focus();
    act(() => setMedia({ [TABLET_QUERY]: true }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Radio tools' })).toHaveFocus());
    // Tablet → phone: Radio tools goes (the More sheet has the tools).
    act(() => setMedia({ [TABLET_QUERY]: false, [MOBILE_QUERY]: true }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'VFO A frequency' })).toHaveFocus());
  });

  it('a Device info dialog opened from the chip on a tablet goes with the chip when the page becomes a phone: no open dialog, focus on the frequency field', async () => {
    setMedia({ [TABLET_QUERY]: true });
    running();
    // The dialog runs its USB test on open: not here.
    vi.spyOn(sdrService, 'runUsbTest').mockResolvedValue([]);
    vi.spyOn(sdrService, 'cancelUsbTest').mockImplementation(() => {});
    const { user } = renderWithDevice(<><input aria-label="VFO A frequency" data-sdr-freq="" /><SdrStatusBar /></>, { wrapper: SdrProvider });
    await user.click(screen.getByRole('button', { name: 'Receiver connection: USB · Blog V4' }));
    await user.click(screen.getByRole('button', { name: 'Device info' }));
    expect(screen.getByRole('dialog', { name: 'Blog V4' })).toHaveAttribute('open');
    act(() => setMedia({ [TABLET_QUERY]: false, [MOBILE_QUERY]: true }));
    // Not a modal left open under a hidden ancestor, blocking the page with no Escape on a touch phone.
    expect(document.querySelector('dialog[open]')).toBeNull();
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'VFO A frequency' })).toHaveFocus());
  });

  it('an open chip menu on a tablet goes with the chip when the page becomes a phone: its document listeners too, focus on the frequency field', async () => {
    setMedia({ [TABLET_QUERY]: true });
    running();
    const { user } = renderWithDevice(<><input aria-label="VFO A frequency" data-sdr-freq="" /><SdrStatusBar /></>, { wrapper: SdrProvider });
    await user.click(screen.getByRole('button', { name: 'Receiver connection: USB · Blog V4' }));
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeVisible();
    const removed = vi.spyOn(document, 'removeEventListener');
    act(() => setMedia({ [TABLET_QUERY]: false, [MOBILE_QUERY]: true }));
    // Gone from the DOM, not just from the accessibility tree.
    expect(screen.queryByText('Disconnect')).toBeNull();
    // The menu's Escape and outside-press listeners do not outlive it.
    expect(removed.mock.calls.map(([type]) => type)).toEqual(expect.arrayContaining(['keydown', 'pointerdown']));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'VFO A frequency' })).toHaveFocus());
  });

  it('marks the strip connected while a stick streams or is lost, not without one (the chip keeps its words then)', () => {
    running();
    const { unmount } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    expect(screen.getByTestId('sdr-status-bar')).toHaveAttribute('data-connected');
    unmount();
    Object.assign(sdrService, LOST);
    const lost = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    expect(screen.getByTestId('sdr-status-bar')).toHaveAttribute('data-connected');
    lost.unmount();
    Object.assign(sdrService, { status: SDR_STATUS.IDLE, error: null, deviceInfo: null });
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    expect(screen.getByTestId('sdr-status-bar')).not.toHaveAttribute('data-connected');
  });

  it('re-renders for the 2 Hz stream health, never for the 10 Hz level ticks', () => {
    setMedia({ [TABLET_QUERY]: true });
    running();
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrHealth', CLEAN));
    const before = { ...renders };
    const id = sdrService.activeVfoId;
    for (let i = 0; i < 10; i += 1) act(() => eventBus.emit('sdrLevels', { [id]: { dbfs: -40 - i, open: true, floor: -100, stereo: false, outside: false } }));
    // Each tick used to re-render the strip and with it the tools menu, the
    // chip menu and the closed logbook dialog's whole panel.
    expect(renders).toEqual(before);
    // Positive control: a health change does re-render the strip, children included.
    act(() => eventBus.emit('sdrHealth', DROPPING));
    expect(renders.tools).toBeGreaterThan(before.tools);
    expect(renders.chip).toBeGreaterThan(before.chip);
    expect(renders.logbook).toBeGreaterThan(before.logbook);
  });
});

/* Contract: the ADC overload badge. While the stick streams and
 * useOverload() says so, a warning-toned "Overload" button beside the stream
 * state, at every presentation (on phones it takes the state word's place);
 * a press opens what to do and "Gain settings…" (sdrOpenSettings { section:
 * 'source' }); Escape closes it with focus back on the badge. Said once,
 * politely, when it starts; nothing when it ends or while it lasts; the strip
 * renders on a change of verdict only, never on the polls in between. */
describe('SdrStatusBar overload badge', () => {
  const saved = { status: sdrService.status, error: sdrService.error, deviceInfo: sdrService.deviceInfo };
  const STICK = { label: 'Blog V4', tuner: 'R828D', serialNumber: '1', vendorId: 1, productId: 2 };
  const health = (clipped, dropped = 0) => ({
    stats: null,
    streamHealth: { dropping: false, dropped, pct: 0, lostPerSec: 0 },
    ...(clipped === undefined ? {} : { clipped }),
  });
  afterEach(() => {
    Object.assign(sdrService, saved);
    eventBus.emit('sdrHealth', CLEAN);
    resetOverload();
  });
  const running = () => Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: STICK });
  const announcer = () => document.querySelector('[data-overload-announcer]');
  const statusText = () => announcer().textContent;
  const badge = () => screen.queryByRole('button', { name: /^Overload/ });

  it.each([['desktop', {}], ['tablet', { [TABLET_QUERY]: true }], ['phone', { [MOBILE_QUERY]: true }]])('%s: shows the badge while overloaded, with the word', (name, media) => {
    setMedia(media);
    running();
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrHealth', health(0)));
    expect(badge()).toBeNull();
    act(() => eventBus.emit('sdrHealth', health(0.3)));
    expect(badge()).toBeInTheDocument();
    expect(badge()).toHaveAttribute('aria-expanded', 'false');
    expect(badge()).toHaveTextContent('Overload');
    const word = screen.getByTestId('sdr-status-bar').querySelector('[data-stream-state]');
    // Phones: the badge takes the (visible) state word's place; the word is still read.
    if (name === 'phone') expect(word).toBeNull();
  });

  it('phone: a dropping stream gives its visible word to the badge, and gets it back when the overload ends', () => {
    setMedia({ [MOBILE_QUERY]: true });
    running();
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const bar = screen.getByTestId('sdr-status-bar');
    act(() => eventBus.emit('sdrHealth', DROPPING));
    expect(bar.querySelector('[data-stream-state]')).toHaveTextContent('Dropping samples');
    act(() => eventBus.emit('sdrHealth', { ...DROPPING, clipped: 0.3 }));
    expect(bar.querySelector('[data-stream-state]')).toBeNull();
    expect(bar).toHaveTextContent('Dropping samples');
    for (let i = 0; i < 3; i += 1) act(() => eventBus.emit('sdrHealth', { ...DROPPING, clipped: 0 }));
    expect(bar.querySelector('[data-stream-state]')).toHaveTextContent('Dropping samples');
  });

  it('is not shown without a stream (lost), even with a count', () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: { code: 'lost', at: '2026-10-15T12:44:10.000Z', recordingSaved: false }, deviceInfo: STICK });
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrHealth', health(0.3)));
    expect(badge()).toBeNull();
  });

  it('announces the start once, politely, and nothing when it stays or ends', () => {
    running();
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrHealth', health(0)));
    expect(statusText()).not.toMatch(/overloaded/);
    act(() => eventBus.emit('sdrHealth', health(0.3)));
    const region = announcer();
    expect(region).toHaveTextContent('Input overloaded: lower the gain.');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region.closest('[role="alert"]')).toBeNull();
    const before = region.textContent;
    act(() => eventBus.emit('sdrHealth', health(0.4)));
    expect(region.textContent).toBe(before);
    for (let i = 0; i < 3; i += 1) act(() => eventBus.emit('sdrHealth', health(0)));
    expect(badge()).toBeNull();
    expect(region).toHaveTextContent('');
  });

  it('a strip mounted while overloaded shows the badge and says nothing (a remount is not news)', () => {
    running();
    // What the store reads on its first listener (the service's last poll).
    const lastHealth = sdrService.lastHealth;
    sdrService.lastHealth = health(0.3);
    try {
      renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    } finally {
      sdrService.lastHealth = lastHealth;
    }
    expect(badge()).toBeInTheDocument();
    expect(statusText()).not.toMatch(/overloaded/);
  });

  it('a press opens what to do; "Gain settings…" opens Source; Escape closes with focus on the badge', async () => {
    running();
    const { user } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrHealth', health(0.3)));
    await user.click(badge());
    expect(badge()).toHaveAttribute('aria-expanded', 'true');
    const panel = document.getElementById(badge().getAttribute('aria-controls'));
    expect(panel).toBeVisible();
    expect(panel).toHaveTextContent('The input is overloaded: lower the gain');
    await user.keyboard('{Escape}');
    expect(badge()).toHaveAttribute('aria-expanded', 'false');
    expect(badge()).toHaveFocus();
    const opened = vi.fn();
    eventBus.on('sdrOpenSettings', opened);
    try {
      await user.click(badge());
      await user.click(within(panel).getByRole('button', { name: 'Gain settings…' }));
      expect(opened).toHaveBeenCalledWith({ section: 'source' });
      expect(badge()).toHaveAttribute('aria-expanded', 'false');
    } finally {
      eventBus.off('sdrOpenSettings', opened);
    }
  });

  it('closes on a press outside', async () => {
    running();
    const { user } = renderWithDevice(<><button type="button">elsewhere</button><SdrStatusBar /></>, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrHealth', health(0.3)));
    await user.click(badge());
    await user.click(screen.getByRole('button', { name: 'elsewhere' }));
    expect(badge()).toHaveAttribute('aria-expanded', 'false');
  });

  it('focus on the badge when the overload ends goes to Radio tools, not <body>', () => {
    running();
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrHealth', health(0.3)));
    act(() => badge().focus());
    for (let i = 0; i < 3; i += 1) act(() => eventBus.emit('sdrHealth', health(0)));
    expect(badge()).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toHaveAccessibleName(/Radio tools/);
  });

  it('the strip renders 0 times over 10 polls with no verdict change, and on a change (positive control)', () => {
    setMedia({ [TABLET_QUERY]: true });
    running();
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrHealth', health(0)));
    const before = { ...renders };
    // New health objects every poll (the dropped count and the clipped share
    // move), neither verdict changes.
    for (let i = 0; i < 10; i += 1) act(() => eventBus.emit('sdrHealth', health(i % 2 ? 0.004 : 0, i)));
    expect(renders).toEqual(before);
    act(() => eventBus.emit('sdrHealth', health(0.02, 11)));
    expect(renders.tools).toBeGreaterThan(before.tools);
  });

  it('desktop: the stream detail still follows every poll (it reads the health itself)', () => {
    running();
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrHealth', health(0, 3)));
    const detail = () => screen.getByTestId('sdr-status-bar').querySelector('[data-stream-detail]');
    expect(detail()).toHaveTextContent('3 dropped');
    act(() => eventBus.emit('sdrHealth', health(0, 7)));
    expect(detail()).toHaveTextContent('7 dropped');
  });

  it('the open panel goes with the badge: after a loss Escape is not swallowed, and back on the stream the panel is closed', async () => {
    const status = next => {
      Object.assign(sdrService, next);
      act(() => eventBus.emit('sdrStatus', sdrService.snapshotStatus()));
    };
    running();
    const { user } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrHealth', health(0.3)));
    await user.click(badge());
    expect(badge()).toHaveAttribute('aria-expanded', 'true');
    status({ status: SDR_STATUS.ERROR, error: { code: 'lost', at: '2026-10-24T10:00:00.000Z', recordingSaved: false }, deviceInfo: STICK });
    expect(badge()).toBeNull();
    const seen = [];
    const onKey = event => seen.push(event.defaultPrevented);
    window.addEventListener('keydown', onKey);
    try {
      fireEvent.keyDown(document.body, { key: 'Escape' });
    } finally {
      window.removeEventListener('keydown', onKey);
    }
    expect(seen).toEqual([false]);
    status({ status: SDR_STATUS.RUNNING, error: null, deviceInfo: STICK });
    act(() => eventBus.emit('sdrHealth', health(0.4)));
    expect(badge()).toHaveAttribute('aria-expanded', 'false');
  });

  it('the rescue leaves a focus that already lives elsewhere alone', () => {
    running();
    renderWithDevice(<><input aria-label="elsewhere" /><SdrStatusBar /></>, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrHealth', health(0.3)));
    act(() => badge().focus());
    // Focus moves on without the strip hearing it leave (its focusout stopped
    // before React sees it): the badge still thinks it holds focus.
    const stop = event => event.stopImmediatePropagation();
    window.addEventListener('focusout', stop, true);
    try {
      act(() => screen.getByRole('textbox', { name: 'elsewhere' }).focus());
    } finally {
      window.removeEventListener('focusout', stop, true);
    }
    for (let i = 0; i < 3; i += 1) act(() => eventBus.emit('sdrHealth', health(0)));
    expect(badge()).toBeNull();
    expect(screen.getByRole('textbox', { name: 'elsewhere' })).toHaveFocus();
  });
});


/* A recording as the source. The chip shows a file icon and
 * the name (cut visually, whole in its accessible name), its menu offers
 * "File info", "Open another file" and "Close the file" and never
 * Reconnect; the stream word follows the transport (Playing / Paused /
 * Ended), and there is no gain to show. */
describe('SdrStatusBar in a file session', () => {
  let restore;
  beforeEach(() => { restore = keepService(sdrService); });
  afterEach(() => {
    restore();
    openIq.openPicker = null;
    vi.restoreAllMocks();
    eventBus.emit('sdrHealth', CLEAN);
  });
  const PLAYING = { playing: true, ended: false, durationSec: 605, loop: false, speed: 1, speeds: [0.5, 1, 2], canSeek: true, seekReason: null, speedReason: null, seekEpoch: 0 };
  const playback = (state, spy) => {
    spy.mockReturnValue(state === null ? null : { ...state, positionSec: 1 });
    act(() => eventBus.emit('sdrPlayback', state));
  };

  it('chip: the file icon and the name, cut visually, whole in the accessible name', () => {
    fileSession(sdrService);
    vi.spyOn(sdrService, 'getPlaybackState').mockReturnValue({ ...PLAYING, positionSec: 0 });
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const trigger = screen.getByRole('button', { name: `Receiver connection: ${FILE_INFO.label}` });
    const name = trigger.querySelector('[data-sdr-file-name]');
    expect(name).toHaveTextContent(FILE_INFO.label);
    expect(trigger.querySelector('svg[data-sdr-file-icon]')).toHaveAttribute('aria-hidden', 'true');
    const css = readFileSync('src/features/sdr/SdrStatusBar/SdrConnectionMenu.module.scss', 'utf8');
    const rule = css.slice(css.indexOf('.fileName {'), css.indexOf('}', css.indexOf('.fileName {')));
    expect(rule).toMatch(/text-overflow: ellipsis/);
    expect(rule).toMatch(/max-inline-size/);
  });

  it('stream word: Playing, Paused, Ended from the transport; no gain readout', () => {
    fileSession(sdrService);
    const spy = vi.spyOn(sdrService, 'getPlaybackState').mockReturnValue({ ...PLAYING, positionSec: 0 });
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const bar = screen.getByTestId('sdr-status-bar');
    expect(bar).toHaveTextContent('Playing');
    expect(bar).not.toHaveTextContent('Stream OK');
    expect(within(bar).queryByText('GAIN')).not.toBeInTheDocument();
    expect(within(bar).getByText('RATE')).toBeInTheDocument();
    playback({ ...PLAYING, playing: false }, spy);
    expect(bar).toHaveTextContent('Paused');
    playback({ ...PLAYING, playing: false, ended: true }, spy);
    expect(bar).toHaveTextContent('Ended');
    expect(bar).not.toHaveTextContent('Paused');
  });

  it('the stick keeps "Stream OK" and its gain (positive control)', () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: { label: 'Blog V4', tuner: 'R828D' } });
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const bar = screen.getByTestId('sdr-status-bar');
    expect(bar).toHaveTextContent('Stream OK');
    expect(within(bar).getByText('GAIN')).toBeInTheDocument();
  });

  it('chip menu: File info, Open another file and Close the file, no Reconnect', async () => {
    fileSession(sdrService);
    vi.spyOn(sdrService, 'getPlaybackState').mockReturnValue({ ...PLAYING, positionSec: 0 });
    const disconnect = vi.spyOn(sdrService, 'disconnect').mockResolvedValue(undefined);
    // The chip asks the workspace for the picker (the open dialog
    // stays out of the strip's chunk group).
    const picker = vi.fn();
    eventBus.on('sdrOpenIqFile', picker);
    const { user } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const trigger = screen.getByRole('button', { name: `Receiver connection: ${FILE_INFO.label}` });
    await user.click(trigger);
    expect(screen.getByRole('button', { name: 'File info' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reconnect' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disconnect' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open another file' }));
    expect(picker).toHaveBeenCalledOnce();
    // The picker returns focus to the trigger the menu gave it back to.
    expect(picker.mock.calls[0][0].from).toBe(trigger);
    eventBus.off('sdrOpenIqFile', picker);
    await user.click(trigger);
    await user.click(screen.getByRole('button', { name: 'Close the file' }));
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('lost: says the file cannot be read, offers Open another file and Close the file, no Reconnect', async () => {
    fileSession(sdrService, { status: SDR_STATUS.ERROR, error: { code: 'lost', at: '2026-10-24T12:44:10.000Z', recordingSaved: false } });
    const picker = vi.fn();
    eventBus.on('sdrOpenIqFile', picker);
    const { user } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const bar = screen.getByTestId('sdr-status-bar');
    expect(bar).toHaveTextContent('No stream');
    await user.click(screen.getByRole('button', { name: 'Receiver connection: Not readable' }));
    expect(screen.queryByRole('button', { name: 'Reconnect' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close the file' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open another file' }));
    expect(picker).toHaveBeenCalledOnce();
    eventBus.off('sdrOpenIqFile', picker);
  });
});
