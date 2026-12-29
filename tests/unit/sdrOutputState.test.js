import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { formatBytes, formatDuration } from '@/functions/sdrFormat';
import sdrService from '@/sdr/SdrService';

describe('sdrService RDS state', () => {
  const savedRds = sdrService.rds;
  afterEach(() => {
    sdrService.rds = savedRds;
  });

  it('publishes a copy of the decode on sdrRds and clears it', () => {
    const published = vi.fn();
    eventBus.on('sdrRds', published);
    try {
      const decode = { ps: 'RADIO 98', af: [97.9], qualityPct: 97 };
      sdrService.setRds(decode);
      decode.ps = 'MUTATED';
      decode.af.push(1);
      expect(sdrService.rds).toMatchObject({ ps: 'RADIO 98', qualityPct: 97 });
      expect(sdrService.rds.af).toEqual([97.9]);
      expect(published).toHaveBeenLastCalledWith({ rds: sdrService.rds, supported: sdrService.rdsSupported });
      // A new object per publish (useRds reads it by identity).
      const first = sdrService.rds;
      sdrService.setRds({ ps: 'RADIO 98', af: [97.9], qualityPct: 98 });
      expect(sdrService.rds).not.toBe(first);
      sdrService.setRds(null);
      expect(sdrService.rds).toBe(null);
      sdrService.setRds('garbage');
      expect(sdrService.rds).toBe(null);
      expect(published).toHaveBeenLastCalledWith({ rds: null, supported: sdrService.rdsSupported });
    } finally {
      eventBus.off('sdrRds', published);
    }
  });
});

describe('sdrService recordings', () => {
  const saved = sdrService.recordings.map(r => ({ ...r }));
  const savedEngine = sdrService.recordingEngine;
  afterEach(() => {
    sdrService.recordings = saved.map(r => ({ ...r }));
    sdrService.recordingEngine = savedEngine;
  });

  it('adds, ticks, finishes and removes entries on the right channels', () => {
    sdrService.recordings = [];
    const fast = vi.fn();
    const slow = vi.fn();
    eventBus.on('sdrRecordings', fast);
    eventBus.on('sdrSettings', slow);
    try {
      expect(sdrService.addRecording({ fileName: '  ' })).toBe(null);
      const entry = sdrService.addRecording({ fileName: 'a.wav', format: 'Audio' });
      expect(entry).toMatchObject({ fileName: 'a.wav', status: 'active', durationSec: 0, bytes: 0 });
      expect(fast).toHaveBeenCalledTimes(1);
      expect(slow).toHaveBeenCalledTimes(1);

      expect(sdrService.updateRecordingProgress(entry.id, { durationSec: 133.7, bytes: 6400000 })).toBe(true);
      expect(sdrService.recordings[0]).toMatchObject({ durationSec: 133, bytes: 6400000 });
      expect(fast).toHaveBeenCalledTimes(2);
      expect(slow).toHaveBeenCalledTimes(1);

      expect(sdrService.finishRecording(entry.id, { durationSec: 134, bytes: 6500000 })).toBe(true);
      expect(sdrService.recordings[0].status).toBe('done');
      expect(slow).toHaveBeenCalledTimes(2);
      expect(sdrService.updateRecordingProgress(entry.id, { durationSec: 1, bytes: 1 })).toBe(false);
      expect(sdrService.finishRecording('missing')).toBe(false);

      expect(sdrService.removeRecording('missing')).toBe(false);
      expect(sdrService.removeRecording(entry.id)).toBe(true);
      expect(sdrService.recordings).toHaveLength(0);
      expect(sdrService.snapshotSettings().recordings).toEqual([]);
    } finally {
      eventBus.off('sdrRecordings', fast);
      eventBus.off('sdrSettings', slow);
    }
  });

  it('delegates the row actions to the engine and refuses unknown ids', async () => {
    sdrService.recordings = [];
    const entry = sdrService.addRecording({ fileName: 'a.wav', format: 'Audio' });
    // The live engine owns no session for this seeded entry: honest no-ops.
    expect(await sdrService.stopRecording(entry.id)).toBe(false);
    expect(await sdrService.playRecording(entry.id)).toBe(false);
    expect(await sdrService.downloadRecording(entry.id)).toBe(false);
    const engine = { stop: vi.fn(() => true), play: vi.fn(() => true), download: vi.fn(() => true) };
    sdrService.recordingEngine = engine;
    expect(sdrService.stopRecording(entry.id)).toBe(true);
    expect(sdrService.playRecording(entry.id)).toBe(true);
    expect(sdrService.downloadRecording(entry.id)).toBe(true);
    expect(engine.stop).toHaveBeenCalledWith(entry.id);
  });

  it('flags paused and playing rows on the fast channel only', () => {
    sdrService.recordings = [];
    const fast = vi.fn();
    const slow = vi.fn();
    eventBus.on('sdrRecordings', fast);
    eventBus.on('sdrSettings', slow);
    try {
      const entry = sdrService.addRecording({ fileName: 'a.wav', format: 'Audio', kind: 'iq' });
      expect(entry).toMatchObject({ kind: 'iq', paused: false, playing: false });
      expect(sdrService.setRecordingPaused(entry.id, true)).toBe(true);
      expect(sdrService.setRecordingPlaying(entry.id, true)).toBe(true);
      expect(sdrService.recordings[0]).toMatchObject({ paused: true, playing: true });
      expect(sdrService.setRecordingPaused('missing', true)).toBe(false);
      // add() emitted once on each channel; the two flags stayed fast.
      expect(fast).toHaveBeenCalledTimes(3);
      expect(slow).toHaveBeenCalledTimes(1);
    } finally {
      eventBus.off('sdrRecordings', fast);
      eventBus.off('sdrSettings', slow);
    }
  });
});

describe('media formatters', () => {
  it('formats clock durations', () => {
    expect(formatDuration(0)).toBe('00:00');
    expect(formatDuration(48)).toBe('00:48');
    expect(formatDuration(133)).toBe('02:13');
    expect(formatDuration(3661)).toBe('1:01:01');
    expect(formatDuration(-5)).toBe('00:00');
  });

  it('formats byte counts in SI units', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(999)).toBe('999 B');
    expect(formatBytes(2300000)).toBe('2.3 MB');
    expect(formatBytes(6400000)).toBe('6.4 MB');
    expect(formatBytes(288000000)).toBe('288 MB');
    expect(formatBytes(1500000000)).toBe('1.5 GB');
  });
});
