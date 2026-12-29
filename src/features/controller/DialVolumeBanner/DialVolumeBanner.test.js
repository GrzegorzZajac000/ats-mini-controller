import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import serialService from '@/services/SerialService';
import { renderWithIntl } from '../../../../tests/utils/render';
import DialVolumeBanner from './DialVolumeBanner';

// The guard itself (when it trips, what it refuses) is pinned in
// tests/unit/dialGuard.test.js and tests/contract/dialGate.test.js; this is
// only what the person sees.

let state = { tripped: false, restoring: false };
const publish = next => act(() => { state = next; eventBus.emit('dialVolume', next); });

afterEach(() => {
  vi.restoreAllMocks();
  document.querySelectorAll('main#main-content').forEach(m => m.remove());
  state = { tripped: false, restoring: false };
});

function setup() {
  vi.spyOn(serialService, 'dialVolume', 'get').mockImplementation(() => state);
  const reset = vi.spyOn(serialService, 'resetDialGuard').mockImplementation(() => publish({ tripped: false, restoring: false }));
  const main = document.createElement('main');
  main.id = 'main-content';
  main.tabIndex = -1;
  document.body.append(main);
  const view = renderWithIntl(<DialVolumeBanner />, { container: main.appendChild(document.createElement('div')) });
  return { reset, main, ...view };
}

describe('DialVolumeBanner', () => {
  it('shows nothing while the dial tunes', () => {
    setup();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('appears when the guard trips, says how to switch the radio back, and takes no focus', async () => {
    setup();
    const before = document.activeElement;
    publish({ tripped: true, restoring: true });
    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent('The radio’s dial controls the volume');
    // The explanation is help copy, loaded when the banner appears.
    await waitFor(() => expect(banner).toHaveTextContent('hold Volume for half a second'));
    expect(banner).toHaveTextContent('Dial: Frequency');
    expect(document.activeElement).toBe(before);
  });

  it('“The dial tunes again” resets the guard and leaves focus on the main landmark, not <body>', async () => {
    const { reset, main } = setup();
    publish({ tripped: true, restoring: false });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'The dial tunes again' }));
    expect(reset).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(main);
  });
});
