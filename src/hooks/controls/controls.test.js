import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { controlGroups } from '@/functions/controlGroups';
import { omittedSectionNotesFor } from '@/functions/omittedSections';
import { getDevice } from '@/devices/registry';
import serialService from '@/services/SerialService';
import { renderHookWithIntl } from '../../../tests/utils/render';
import useCommandSender from './useCommandSender';
import usePacingGate from './usePacingGate';
import useSettingRoutes, { getCircularRoute } from './useSettingRoutes';
import useVolumeControl from './useVolumeControl';

// Behaviour the current UI's ControlButtons had inline and the redesign's
// controls card must keep: these replace the text pins that could only check
// that the code was written a certain way.

const official = getDevice('official');
const monster = getDevice('monster');
const berndt = getDevice('berndt');

function setGap(ms) {
  Object.defineProperty(serialService, 'commandGapMs', { value: ms, configurable: true });
  act(() => eventBus.emit('commandGapChanged'));
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-09-27T12:00:00Z') });
});
afterEach(() => {
  Object.defineProperty(serialService, 'commandGapMs', { value: 0, configurable: true });
});

describe('usePacingGate', () => {
  it('an unpaced firmware has no gate at all', () => {
    const { result } = renderHookWithIntl(() => usePacingGate('pace'));
    expect(result.current).toMatchObject({ paced: false, gateFull: false, gateProps: null, pacingMessage: '' });
  });

  it('counts down every second, but announces only "waiting" and "ready"', () => {
    const { result } = renderHookWithIntl(() => usePacingGate('pace'));
    setGap(5200);
    expect(result.current).toMatchObject({ paced: true, gapSeconds: 5, gateProps: { 'aria-describedby': 'pace' } });

    act(() => eventBus.emit('commandPacing', { waitMs: 5000, pending: 1 }));
    expect(result.current.pacingMessage).toBe('Next command in 5 s…');
    const waiting = result.current.pacingAnnouncement;
    expect(waiting).toMatch(/Command queued/);

    act(() => { vi.advanceTimersByTime(1000); });
    expect(result.current.pacingMessage).toBe('Next command in 4 s…');
    expect(result.current.pacingAnnouncement).toBe(waiting);

    // A second command queued behind the first: longer wait, same state, no new utterance.
    act(() => eventBus.emit('commandPacing', { waitMs: 9000, pending: 2 }));
    expect(result.current.pacingAnnouncement).toBe(waiting);

    // A completed write reports waitMs 0 and must not cut the countdown short.
    act(() => eventBus.emit('commandPacing', { waitMs: 0, pending: 1 }));
    expect(result.current.pacingMessage).toBe('Next command in 9 s…');

    act(() => { vi.advanceTimersByTime(9500); });
    expect(result.current.pacingMessage).toBe('');
    expect(result.current.pacingAnnouncement).toBe('Ready for the next command.');
  });

  it('a full queue is aria-disabled (still focusable), never disabled; a refusal says why', () => {
    const { result } = renderHookWithIntl(() => usePacingGate('pace'));
    setGap(5200);
    act(() => eventBus.emit('commandPacing', { waitMs: 5000, pending: 2 }));
    expect(result.current.gateFull).toBe(true);
    expect(result.current.gateProps).toEqual({ 'aria-describedby': 'pace', 'aria-disabled': true });
    act(() => eventBus.emit('commandPacing', { refused: true, pending: 2 }));
    expect(result.current.pacingMessage).toMatch(/already waiting/);
    expect(result.current.pacingAnnouncement).toMatch(/already waiting/);
  });
});

describe('useCommandSender', () => {
  const commands = () => {
    const seen = [];
    eventBus.on('command', c => seen.push(c));
    return seen;
  };
  const gate = { gateFull: false, gapSeconds: 0 };

  it('a single press goes out at once; a full gate refuses it with a reason', () => {
    const seen = commands();
    const showToast = vi.fn();
    const { result, rerender } = renderHookWithIntl(p => useCommandSender(p), {
      initialProps: { capabilities: official.resolveCapabilities(238), profile: official, gate, showToast },
    });
    act(() => result.current.emit('volumeUp'));
    expect(seen).toEqual([{ command: 'volumeUp' }]);
    rerender({ capabilities: official.resolveCapabilities(238), profile: official, gate: { gateFull: true, gapSeconds: 5 }, showToast });
    act(() => result.current.emit('volumeUp'));
    expect(seen).toHaveLength(1);
    expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/already waiting/), 'warning', 5000);
  });

  it('a cascade is busy until the radio reports the target state, then asks for one screenshot', () => {
    const seen = commands();
    const shots = [];
    eventBus.on('autoScreenshotRequest', () => shots.push(true));
    const { result } = renderHookWithIntl(() => useCommandSender({
      capabilities: official.resolveCapabilities(238), profile: official, gate, showToast: vi.fn(),
    }));
    act(() => result.current.emitAndWait('volumeUp', 3, s => s.volume === 38));
    expect(result.current.busy).toBe(true);
    expect(seen).toEqual(Array(3).fill({ command: 'volumeUp', screenshot: false }));
    act(() => eventBus.emit('serialLog', { volume: 36 }));
    expect(result.current.busy).toBe(true);
    act(() => eventBus.emit('serialLog', { volume: 38 }));
    expect(result.current.busy).toBe(false);
    expect(shots).toHaveLength(1);
  });

  it('a cascade that never confirms still ends (fallback timer)', () => {
    const { result } = renderHookWithIntl(() => useCommandSender({
      capabilities: official.resolveCapabilities(238), profile: official, gate, showToast: vi.fn(),
    }));
    act(() => result.current.emitAndWait('nextBand', 2, () => false));
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(result.current.busy).toBe(false);
  });

  it('a paced firmware refuses a cascade instead of queueing minutes of presses', () => {
    const seen = commands();
    const showToast = vi.fn();
    const { result } = renderHookWithIntl(() => useCommandSender({
      capabilities: berndt.resolveCapabilities(null), profile: berndt, gate: { gateFull: false, gapSeconds: 5 }, showToast,
    }));
    act(() => result.current.emitAndWait('volumeUp', 10, () => true));
    expect(seen).toEqual([]);
    expect(result.current.busy).toBe(false);
    expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/needs 10 commands/), 'warning', 6000);
  });

  it('direct-set writes one raw command', () => {
    const writeRaw = vi.spyOn(serialService, 'writeRaw').mockResolvedValue(true);
    const { result } = renderHookWithIntl(() => useCommandSender({
      capabilities: monster.resolveCapabilities(233), profile: monster, gate, showToast: vi.fn(),
    }));
    act(() => result.current.emitDirectSetAndWait('B', '31M', () => false));
    expect(writeRaw).toHaveBeenCalledWith('=B,31M');
    expect(result.current.busy).toBe(true);
  });
});

describe('useVolumeControl', () => {
  it('mute ramps to 0 and unmute ramps back to the level it had', () => {
    const emitAndWait = vi.fn();
    const { result, rerender } = renderHook(p => useVolumeControl(p), { initialProps: { deviceStatus: { volume: 35 }, emitAndWait } });
    act(() => result.current.toggleMute());
    expect(emitAndWait).toHaveBeenLastCalledWith('volumeDown', 35, expect.any(Function));
    rerender({ deviceStatus: { volume: 0 }, emitAndWait });
    act(() => result.current.toggleMute());
    expect(emitAndWait).toHaveBeenLastCalledWith('volumeUp', 35, expect.any(Function));
  });

  it('a keyboard change commits at once, as a ramp towards the new level', () => {
    const emitAndWait = vi.fn();
    const { result } = renderHook(() => useVolumeControl({ deviceStatus: { volume: 35 }, emitAndWait }));
    act(() => result.current.setVolumeTo(32));
    expect(emitAndWait).toHaveBeenCalledWith('volumeDown', 3, expect.any(Function));
  });

  it('a tracked slider value is committed on release (the current UI slider\'s keyup)', () => {
    const emitAndWait = vi.fn();
    const { result } = renderHook(() => useVolumeControl({ deviceStatus: { volume: 35 }, emitAndWait }));
    act(() => result.current.trackVolume(38));
    expect(result.current.volumeValue).toBe(38);
    act(() => result.current.commitVolume());
    expect(emitAndWait).toHaveBeenCalledWith('volumeUp', 3, expect.any(Function));
    expect(result.current.volumeValue).toBe(35);
  });
});

describe('useSettingRoutes', () => {
  it('takes the shorter way round a circular list', () => {
    expect(getCircularRoute(3, 0, 2)).toEqual({ dir: 'prev', count: 1 });
    expect(getCircularRoute(9, 1, 4)).toEqual({ dir: 'next', count: 3 });
    expect(getCircularRoute(3, 1, 1)).toEqual({ dir: 'next', count: 0 });
  });

  it('band: a press cascade on official, one direct-set write on Monster', () => {
    const emitAndWait = vi.fn();
    const emitDirectSetAndWait = vi.fn();
    const deviceStatus = { bandName: 'VHF', frequencyHz: 103900000, mode: 'FM', stepIdx: '100k' };
    const args = { deviceStatus, emitAndWait, emitDirectSetAndWait };
    const off = renderHook(() => useSettingRoutes({ ...args, capabilities: official.resolveCapabilities(238), profile: official }));
    act(() => off.result.current.handleBandChange(1));
    expect(emitAndWait).toHaveBeenCalledWith('nextBand', 1, expect.any(Function), expect.any(Function));
    const mon = renderHook(() => useSettingRoutes({ ...args, capabilities: monster.resolveCapabilities(233), profile: monster }));
    act(() => mon.result.current.handleBandChange(9));
    expect(emitDirectSetAndWait).toHaveBeenCalledWith('B', '31M', expect.any(Function));
    expect(mon.result.current.modeList).toEqual(['FM']);
  });
});

describe('controlGroups / omittedSections', () => {
  it('official offers every base group; Berndt hides the ones it has not been verified to accept', () => {
    expect(controlGroups(official, official.resolveCapabilities(238))).toMatchObject({ hasVolume: true, hasBandSelect: true, someControlsHidden: false });
    expect(controlGroups(berndt, berndt.resolveCapabilities(null))).toMatchObject({ hasVolume: false, someControlsHidden: true });
  });

  it('explains every dashboard section a device leaves out', () => {
    expect(omittedSectionNotesFor(official)).toEqual([]);
    expect(omittedSectionNotesFor(berndt)).toEqual(['omittedSections.memory']);
  });
});
