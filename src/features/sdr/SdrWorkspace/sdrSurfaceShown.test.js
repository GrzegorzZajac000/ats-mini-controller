/* Contract: a hidden surface (the collapsed
 * desktop rail, the closed tablet overlay) stays mounted but wakes for
 * nothing that ticks. Its reader of the 10 Hz levels (Radio's stereo state)
 * stops listening while it is hidden, and reads the latest values again when
 * it shows. (Display and Recording left the rail.) */
import { act, screen } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrSettingsRail from '../SdrSettingsRail/SdrSettingsRail';

const saved = {
  status: sdrService.status,
  error: sdrService.error,
  recordings: sdrService.recordings,
  measuredDbRange: sdrService.measuredDbRange,
};

afterEach(() => {
  Object.assign(sdrService, saved);
  vi.restoreAllMocks();
});

const levelTick = i => {
  const id = sdrService.getActiveVfo().id;
  eventBus.emit('sdrLevels', { [id]: { dbfs: -70 + i, open: i % 2 === 0, floor: -100 + i, stereo: false, outside: false } });
};
const rangeTick = i => {
  sdrService.measuredDbRange = { top: -20 - i, bottom: -110 + i };
  eventBus.emit('sdrDbRange', sdrService.measuredDbRange);
};
const recordingTick = i => {
  sdrService.recordings = [{
    id: 'rec-1', status: 'active', fileName: 'capture.wav', durationSec: i, bytes: 1000 * i, paused: false, saving: false,
  }];
  eventBus.emit('sdrRecordings', sdrService.recordings);
};

function renderRail(section, open) {
  Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
  const commits = { n: 0 };
  const ui = shown => (
    <Profiler id="rail" onRender={() => { commits.n += 1; }}>
      <SdrSettingsRail presentation="rail" open={shown} section={{ id: section, n: 1 }} onCollapse={() => {}} />
    </Profiler>
  );
  const view = renderWithDevice(ui(true), { wrapper: SdrProvider });
  // A request present at mount is not applied (the remembered section is):
  // open the section by its trigger, so the case reads the section it names.
  const trigger = document.querySelector(`[data-sdr-rail-trigger="${section}"]`);
  if (trigger.getAttribute('aria-expanded') !== 'true') act(() => trigger.click());
  expect(document.getElementById(`sdr-sec-${section}`)).not.toBeNull();
  if (!open) view.rerender(ui(false));
  return { commits, show: shown => view.rerender(ui(shown)) };
}

function tickAll(n = 10) {
  for (let i = 1; i <= n; i += 1) {
    act(() => {
      levelTick(i);
      rangeTick(i);
      recordingTick(i);
    });
  }
}

// The rail's one ticking reader since Display and
// Recording out (their hosts, beside the spectrum and Record, mount them
// only while open) is Radio's stereo state, which a WFM VFO reads from the
// 10 Hz levels.
describe('a hidden rail wakes for nothing that ticks', () => {
  const savedMode = sdrService.getActiveVfo().mode;
  beforeEach(() => act(() => sdrService.setVfoMode(sdrService.activeVfoId, 'wfm')));
  afterEach(() => act(() => sdrService.setVfoMode(sdrService.activeVfoId, savedMode)));

  it('radio open, rail hidden: ten level, range and recording ticks render nothing', () => {
    const { commits } = renderRail('radio', false);
    expect(screen.getByTestId('sdr-settings-rail')).not.toBeVisible();
    commits.n = 0;
    tickAll();
    expect(commits.n).toBe(0);
  });

  it('radio open, rail shown: the same ticks do render (the readers are live)', () => {
    const { commits } = renderRail('radio', true);
    commits.n = 0;
    tickAll();
    expect(commits.n).toBeGreaterThan(0);
  });

  it('shown again, a hidden reader catches up with what ticked meanwhile', () => {
    act(() => sdrService.setVfoStereo(sdrService.activeVfoId, true));
    const { show } = renderRail('radio', false);
    const id = sdrService.getActiveVfo().id;
    act(() => eventBus.emit('sdrLevels', { [id]: { dbfs: -40, open: true, floor: -90, stereo: true, outside: false } }));
    act(() => show(true));
    expect(screen.getByRole('switch', { name: 'Stereo' })).toHaveAccessibleDescription(/Pilot locked at 19 kHz\./);
    act(() => eventBus.emit('sdrLevels', {}));
  });
});
