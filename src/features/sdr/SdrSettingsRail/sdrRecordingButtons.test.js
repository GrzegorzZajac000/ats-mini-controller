/* Contract: Recording Start captures the active VFO live and swaps for
 * "Stop recording" (focus follows the swap) over a live card, and refuses
 * honestly with no radio, staying focusable. The old "Play an IQ
 * file" through the live chain is gone; "Open an IQ file…" opens a file as
 * the source through the connect card's flow, with or without a stick. */
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import RecordingBody from './RecordingBody';

describe('Recording Start/Play buttons', () => {
  const saved = {
    status: sdrService.status,
    radio: sdrService.radio,
    settings: { ...sdrService.settings },
    recordings: sdrService.recordings.map(r => ({ ...r })),
  };
  afterEach(async () => {
    for (const id of sdrService.recordingEngine.activeEntryIds()) {
      await sdrService.recordingEngine.cancel(id);
    }
    sdrService.status = saved.status;
    sdrService.radio = saved.radio;
    sdrService.settings = { ...saved.settings };
    sdrService.recordings = saved.recordings.map(r => ({ ...r }));
    vi.restoreAllMocks();
  });

  function renderBody(control) {
    return renderWithDevice(<RecordingBody />, { wrapper: SdrProvider, ...(control ? { control } : {}) });
  }

  it('keeps Start focusable with the no-radio reason in view when idle', async () => {
    sdrService.status = 'idle';
    sdrService.radio = null;
    const { control, user } = renderBody();
    const start = screen.getByRole('button', { name: 'Start recording' });
    // A stick lost mid-capture turns Stop into this Start under the user's
    // focus: a natively disabled button would drop that focus on <body>.
    expect(start).not.toBeDisabled();
    expect(start).toHaveAttribute('aria-disabled', 'true');
    expect(start).toHaveAccessibleDescription('Connect the receiver first — there is nothing to record.');
    expect(screen.getByText('Connect the receiver first — there is nothing to record.')).toBeVisible();
    await user.click(start);
    expect(control.toast.showToast).toHaveBeenCalledWith(
      'Connect the receiver first — there is nothing to record.', 'warning', undefined, null, { live: 'polite' },
    );
    expect(sdrService.recordings).toHaveLength(0);
    // No Play button borrows the stick's chain.
    expect(screen.queryByRole('button', { name: 'Play an IQ file' })).not.toBeInTheDocument();
  });

  it('"Open an IQ file…" opens the connect card\'s flow, with no stick needed', async () => {
    sdrService.status = 'idle';
    sdrService.radio = null;
    const probe = vi.spyOn(sdrService, 'probeIqFile').mockResolvedValue({ ok: false, reason: 'notIq' });
    const { user } = renderBody();
    const button = screen.getByRole('button', { name: 'Open an IQ file…' });
    expect(button).not.toHaveAttribute('aria-disabled');
    expect(button).toHaveAccessibleDescription('WAV, RF64, SigMF or raw IQ. The file stays on this device.');
    const input = document.querySelector('input[data-testid="sdr-iq-input"]');
    const click = vi.spyOn(input, 'click');
    await user.click(button);
    expect(click).toHaveBeenCalledOnce();
    const picked = new File([new Uint8Array(4)], 'notes.txt');
    await act(async () => {
      fireEvent.change(input, { target: { files: [picked] } });
    });
    expect(probe).toHaveBeenCalledWith([picked]);
    // Outside the connect card a refusal shows in the dialog, once.
    const dialog = await screen.findByRole('dialog', { name: 'Open an IQ recording' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('notes.txt is not an IQ recording');
  });

  it('swaps Start for Stop while a capture runs, keeps focus on the swapped button and shows the live card', async () => {
    sdrService.status = 'running';
    sdrService.radio = { getSampleRate: () => 2400000, isBiasTeeEnabled: () => false, getDevice: () => null };
    sdrService.settings = { ...sdrService.settings, recordMode: 'audio', stopAfterMin: 0 };
    vi.spyOn(sdrService, 'downloadBlob').mockImplementation(() => {}); // jsdom has no URL.createObjectURL
    const { user } = renderBody();
    await user.click(screen.getByRole('button', { name: 'Start recording' }));
    const stop = await screen.findByRole('button', { name: 'Stop recording' });
    expect(stop).toHaveFocus();
    expect(screen.getByRole('group', { name: /^Recording · 00:0\d/ })).toBeInTheDocument();
    await user.click(stop);
    expect(await screen.findByRole('button', { name: 'Start recording' })).toHaveFocus();
    expect(sdrService.recordings.at(-1).status).toBe('done');
  });

  it('the live card names the files, sums the bytes, says when the gate pauses it, and is not a live region', () => {
    sdrService.status = 'running';
    renderBody();
    let audio;
    act(() => {
      audio = sdrService.addRecording({ fileName: '145500000_NFM_x.wav', format: 'Audio' });
      sdrService.addRecording({ fileName: '145500000_NFM_x_iq.wav', format: 'IQ', kind: 'iq' });
    });
    act(() => { sdrService.updateRecordingProgress(audio.id, { durationSec: 133, bytes: 6_400_000 }); });
    const card = screen.getByRole('group', { name: 'Recording · 02:13' });
    expect(card).toHaveTextContent('6.4 MB');
    expect(card).toHaveTextContent('145500000_NFM_x.wav, 145500000_NFM_x_iq.wav');
    expect(card).not.toHaveTextContent('Paused while the squelch is closed.');
    expect(card.closest('[role="status"], [role="alert"], [aria-live]')).toBeNull();
    expect(card.querySelector('[role="status"], [role="alert"], [aria-live]')).toBeNull();
    act(() => { sdrService.setRecordingPaused(audio.id, true); });
    expect(card).toHaveTextContent('Paused while the squelch is closed.');
    // Stop and the live card share one session: no Start while it runs.
    expect(screen.queryByRole('button', { name: 'Start recording' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop recording' })).toBeInTheDocument();
  });

  it('keeps the Stop face while a stopped capture finalises, says "Saving…", and a press then starts nothing but a polite note', async () => {
    sdrService.status = 'running';
    sdrService.radio = { getSampleRate: () => 2400000, isBiasTeeEnabled: () => false, getDevice: () => null };
    sdrService.settings = { ...sdrService.settings, recordMode: 'audio', stopAfterMin: 0 };
    vi.spyOn(sdrService, 'downloadBlob').mockImplementation(() => {});
    const engine = sdrService.recordingEngine;
    const { control, user } = renderBody();
    await user.click(screen.getByRole('button', { name: 'Start recording' }));
    await screen.findByRole('button', { name: 'Stop recording' });
    // Finalising held (a big IQ file takes seconds): the session is over, the row not yet.
    const finalize = engine.finalizeSink.bind(engine);
    let release;
    const held = new Promise(resolve => { release = resolve; });
    vi.spyOn(engine, 'finalizeSink').mockImplementation(async sink => { await held; return finalize(sink); });
    const start = vi.spyOn(engine, 'start');
    const [row] = sdrService.recordings.filter(r => r.status === 'active');
    let stopping;
    act(() => { stopping = sdrService.stopRecording(row.id); });
    try {
      const stop = screen.getByRole('button', { name: 'Stop recording' });
      // The live card's title says it, in place of a frozen timer, and the
      // button reads it as the reason it does nothing more. Not a live region.
      const card = screen.getByRole('group', { name: 'Saving…' });
      expect(card.closest('[role="status"], [role="alert"], [aria-live]')).toBeNull();
      expect(stop).toHaveAttribute('aria-disabled', 'true');
      expect(stop).toHaveAccessibleDescription('Saving…');
      await user.click(stop);
      await user.click(stop);
      expect(start).not.toHaveBeenCalled();
      expect(control.toast.showToast.mock.calls).toEqual([
        ['Still saving the recording…', 'info', 6000, null, { live: 'polite' }],
      ]);
      expect(screen.getByRole('button', { name: 'Stop recording' })).toBe(stop);
    } finally {
      release();
      await act(() => stopping);
    }
    expect(await screen.findByRole('button', { name: 'Start recording' })).toBeInTheDocument();
    expect(start).not.toHaveBeenCalled();
  });

  it('Stop goes through the same single-flight toggle as R and the VFO bar', async () => {
    sdrService.status = 'running';
    const toggle = vi.spyOn(sdrService, 'toggleRecording').mockResolvedValue({ ok: true, started: false });
    const { control, user } = renderBody();
    act(() => { sdrService.addRecording({ fileName: 'a.wav', format: 'Audio' }); });
    await user.click(screen.getByRole('button', { name: 'Stop recording' }));
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(control.toast.showToast).not.toHaveBeenCalled();
  });

  it('a toggle that throws says the write failed, as an alert', async () => {
    sdrService.status = 'running';
    vi.spyOn(sdrService, 'toggleRecording').mockRejectedValue(new Error('engine'));
    const { control, user } = renderBody();
    await user.click(screen.getByRole('button', { name: 'Start recording' }));
    expect(control.toast.showToast).toHaveBeenCalledWith('Could not write the file.', 'warning');
  });

  it('toasts the engine refusal instead of failing silently', async () => {
    sdrService.status = 'running';
    sdrService.radio = { getSampleRate: () => 2400000, isBiasTeeEnabled: () => false, getDevice: () => null };
    // IQ without a folder refuses: the toast carries the fix.
    sdrService.settings = { ...sdrService.settings, recordMode: 'iq' };
    const { control, user } = renderBody();
    await user.click(screen.getByRole('button', { name: 'Start recording' }));
    expect(control.toast.showToast).toHaveBeenCalledWith(
      'IQ captures need a folder — pick one above first.', 'warning', undefined, null, { live: 'polite' },
    );
    expect(sdrService.recordings).toHaveLength(0);
  });

  it('leaves the engine\'s auto-stops to the workspace (sdrRecordingToasts.test.js): the body alone toasts none', () => {
    sdrService.status = 'running';
    const { control } = renderBody();
    act(() => eventBus.emit('sdrRecordingAutoStopped', 'time'));
    act(() => eventBus.emit('sdrRecordingPlayError', 'audio'));
    expect(control.toast.showToast).not.toHaveBeenCalled();
  });
});
