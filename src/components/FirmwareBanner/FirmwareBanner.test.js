import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import serialService from '@/services/SerialService';
import { getDevice } from '@/devices/registry';
import useFirmwareDetection from '@/hooks/useFirmwareDetection';
import { renderHookWithIntl, renderWithIntl } from '../../../tests/utils/render';
import FirmwareBanner from './FirmwareBanner';

// Waldemar, 2026-12-03: a radio remembered as Berndt now ran official 2.35
// and the app kept talking Berndt. The detector offers a re-check; this is
// what the person sees and what each answer does.
const RECHECK = { type: 'recheck', profileId: 'berndt', reason: 'test' };

function renderBanner(overrides = {}) {
  const props = {
    decision: RECHECK,
    reconnectNeeded: false,
    berndtInfo: getDevice('berndt'),
    onConfirmBerndt: vi.fn(),
    onDismiss: vi.fn(),
    onDismissReconnect: vi.fn(),
    onKeepChoice: vi.fn(),
    onRedetect: vi.fn(),
    ...overrides,
  };
  renderWithIntl(<FirmwareBanner {...props} />);
  return props;
}

describe('FirmwareBanner: re-check of a remembered Berndt choice', () => {
  it('asks whether the radio still runs Berndt and offers both answers', async () => {
    const props = renderBanner();
    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent(/still .*Berndt/i);
    await userEvent.click(screen.getByRole('button', { name: /detect again/i }));
    expect(props.onRedetect).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: /still Berndt/i }));
    expect(props.onKeepChoice).toHaveBeenCalledTimes(1);
    expect(props.onConfirmBerndt).not.toHaveBeenCalled();
  });

  it('Escape only hides it, choosing neither answer', async () => {
    const props = renderBanner();
    screen.getByRole('button', { name: /detect again/i }).focus();
    await userEvent.keyboard('{Escape}');
    expect(props.onDismiss).toHaveBeenCalledTimes(1);
    expect(props.onKeepChoice).not.toHaveBeenCalled();
    expect(props.onRedetect).not.toHaveBeenCalled();
  });
});

describe('FirmwareBanner: "What does this mean?"', () => {
  it('opens the guide that explains why the app asks about the firmware', () => {
    renderBanner();
    expect(screen.getByRole('link', { name: 'What does this mean?' }))
      .toHaveAttribute('href', expect.stringMatching(/\/guides\/alternative-firmware$/));
  });
});

describe('useFirmwareDetection: re-check answers', () => {
  beforeEach(() => {
    vi.spyOn(serialService, 'keepFirmwareChoice').mockImplementation(() => {});
    vi.spyOn(serialService, 'resetFirmwareChoice').mockImplementation(() => {});
    vi.spyOn(serialService, 'disconnect').mockImplementation(async () => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('shows the recheck decision at once', () => {
    const { result } = renderHookWithIntl(() => useFirmwareDetection());
    act(() => eventBus.emit('firmwareDetection', RECHECK));
    expect(result.current.decision).toEqual(RECHECK);
  });

  it('keeping the choice stamps it and hides the banner', () => {
    const { result } = renderHookWithIntl(() => useFirmwareDetection());
    act(() => eventBus.emit('firmwareDetection', RECHECK));
    act(() => result.current.keepFirmwareChoice());
    expect(serialService.keepFirmwareChoice).toHaveBeenCalledTimes(1);
    expect(result.current.decision).toBeNull();
  });

  it('detecting again forgets the choice, then disconnects, so the next connection detects from scratch', async () => {
    const order = [];
    serialService.resetFirmwareChoice.mockImplementation(() => order.push('reset'));
    serialService.disconnect.mockImplementation(async () => { order.push('disconnect'); });
    const { result } = renderHookWithIntl(() => useFirmwareDetection());
    act(() => eventBus.emit('firmwareDetection', RECHECK));
    await act(async () => { await result.current.redetectFirmware(); });
    expect(order).toEqual(['reset', 'disconnect']);
    expect(result.current.decision).toBeNull();
  });
});

// The no-reply banner (the silence ask). Official 2.47+ discards what it was
// sent while its port was off, so after the person switches to Ad hoc nothing
// asks the radio again: "Check again" does (2026-12-07).
const SILENCE = { type: 'ask', profileId: 'official', evidence: 'silence', reason: 'test' };
const CAT = { type: 'ask', profileId: 'official', evidence: 'cat', reason: 'test' };
const FINGERPRINT = { type: 'ask', profileId: 'berndt', evidence: 'fingerprint', reason: 'test' };
const UNIDENTIFIED = { type: 'unidentified', profileId: null, evidence: 'unrecognised-reply', sample: ['hello'], reason: 'test' };

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

describe('FirmwareBanner: "Check again" on the no-reply banner', () => {
  it('asks once, says it is checking, and says so when the radio still does not answer', async () => {
    const pending = deferred();
    const onCheckAgain = vi.fn(() => pending.promise);
    renderBanner({ decision: SILENCE, onCheckAgain });
    const button = screen.getByRole('button', { name: 'Check again' });
    expect(button).not.toHaveAttribute('aria-disabled');

    await userEvent.click(button);
    expect(onCheckAgain).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Checking…')).toBeInTheDocument();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    // Busy, not dead: still focusable, and a second press asks nothing more.
    expect(button).toHaveFocus();
    await userEvent.click(button);
    expect(onCheckAgain).toHaveBeenCalledTimes(1);

    await act(async () => { pending.resolve('noReply'); await pending.promise; });
    expect(screen.getByText('Still no reply from the radio.')).toBeInTheDocument();
    expect(screen.queryByText('Checking…')).toBeNull();
    expect(button).not.toHaveAttribute('aria-disabled');
  });

  it('never leaves a press without a visible result while the banner stays up', async () => {
    for (const outcome of ['refused', 'closed']) {
      const { unmount } = renderWithIntl(
        <FirmwareBanner
          decision={SILENCE}
          reconnectNeeded={false}
          berndtInfo={getDevice('berndt')}
          onConfirmBerndt={vi.fn()}
          onDismiss={vi.fn()}
          onDismissReconnect={vi.fn()}
          onKeepChoice={vi.fn()}
          onRedetect={vi.fn()}
          onCheckAgain={vi.fn(async () => outcome)}
        />,
      );
      await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
      expect(screen.getByText('Still no reply from the radio.'), outcome).toBeInTheDocument();
      unmount();
    }
  });

  it('reads out only its own line: the outcome sits in a small live region, not the whole banner again', async () => {
    renderBanner({ decision: SILENCE, onCheckAgain: vi.fn(async () => 'noReply') });
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    const line = screen.getByText('Still no reply from the radio.');
    expect(line).toHaveAttribute('aria-live', 'polite');
    expect(line).toHaveAttribute('aria-atomic', 'true');
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('is offered for the silence ask only', () => {
    for (const decision of [CAT, FINGERPRINT, UNIDENTIFIED, RECHECK]) {
      const { unmount } = renderWithIntl(
        <FirmwareBanner
          decision={decision}
          reconnectNeeded={false}
          berndtInfo={getDevice('berndt')}
          onConfirmBerndt={vi.fn()}
          onDismiss={vi.fn()}
          onDismissReconnect={vi.fn()}
          onKeepChoice={vi.fn()}
          onRedetect={vi.fn()}
          onCheckAgain={vi.fn()}
        />,
      );
      expect(screen.queryByRole('button', { name: 'Check again' }), decision.evidence ?? decision.type).toBeNull();
      unmount();
    }
  });

  it('by default asks ConnectionService.checkSilentRadio', async () => {
    const spy = vi.spyOn(serialService, 'checkSilentRadio').mockResolvedValue('noReply');
    try {
      renderWithIntl(
        <FirmwareBanner
          decision={SILENCE}
          reconnectNeeded={false}
          berndtInfo={getDevice('berndt')}
          onConfirmBerndt={vi.fn()}
          onDismiss={vi.fn()}
          onDismissReconnect={vi.fn()}
          onKeepChoice={vi.fn()}
          onRedetect={vi.fn()}
        />,
      );
      await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('a newer decision starts clean', async () => {
    const props = { decision: SILENCE, onCheckAgain: vi.fn(async () => 'noReply') };
    const base = {
      reconnectNeeded: false, berndtInfo: getDevice('berndt'), onConfirmBerndt: vi.fn(), onDismiss: vi.fn(),
      onDismissReconnect: vi.fn(), onKeepChoice: vi.fn(), onRedetect: vi.fn(),
    };
    const { rerender } = renderWithIntl(<FirmwareBanner {...base} {...props} />);
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(screen.getByText('Still no reply from the radio.')).toBeInTheDocument();
    rerender(<FirmwareBanner {...base} {...props} decision={{ ...SILENCE }} />);
    expect(screen.queryByText('Still no reply from the radio.')).toBeNull();
  });
});

describe('FirmwareBanner: focus never falls to <body>', () => {
  const base = {
    reconnectNeeded: false, berndtInfo: getDevice('berndt'), onConfirmBerndt: vi.fn(), onDismiss: vi.fn(),
    onDismissReconnect: vi.fn(), onKeepChoice: vi.fn(), onRedetect: vi.fn(), onCheckAgain: vi.fn(async () => 'answered'),
  };
  const withMain = { wrapper: ({ children }) => <main>{children}</main> };

  it('when a newer decision takes away the focused button, focus moves to Dismiss', async () => {
    const { rerender } = renderWithIntl(<FirmwareBanner {...base} decision={SILENCE} />, withMain);
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(screen.getByRole('button', { name: 'Check again' })).toHaveFocus();
    rerender(<FirmwareBanner {...base} decision={UNIDENTIFIED} />);
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByRole('button', { name: 'Dismiss' })).toHaveFocus();
  });

  it('when the radio is identified and the banner goes, focus moves to the main landmark', async () => {
    const { rerender } = renderWithIntl(<FirmwareBanner {...base} decision={SILENCE} />, withMain);
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    rerender(<FirmwareBanner {...base} decision={null} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });

  it('leaves focus alone when it was never inside the banner', () => {
    const { rerender } = renderWithIntl(
      <>
        <button type="button">Elsewhere</button>
        <FirmwareBanner {...base} decision={SILENCE} />
      </>,
      withMain,
    );
    screen.getByRole('button', { name: 'Elsewhere' }).focus();
    rerender(
      <>
        <button type="button">Elsewhere</button>
        <FirmwareBanner {...base} decision={UNIDENTIFIED} />
      </>,
    );
    expect(screen.getByRole('button', { name: 'Elsewhere' })).toHaveFocus();
  });
});

describe('useFirmwareDetection: how firmly a Berndt confirmation is stored', () => {
  beforeEach(() => {
    vi.spyOn(serialService, 'confirmProfile').mockReturnValue(true);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // Confirmed from the no-reply banner and dated, the choice
  // locked every ATS Mini in the browser into silence for 30 days.
  it('from the no-reply banner: provisional, so the next connection asks again', async () => {
    vi.useFakeTimers();
    const { result } = renderHookWithIntl(() => useFirmwareDetection());
    act(() => eventBus.emit('firmwareDetection', SILENCE));
    act(() => vi.advanceTimersByTime(1500));
    expect(result.current.decision).toEqual(SILENCE);
    await act(async () => { await result.current.confirmBerndt(); });
    expect(serialService.confirmProfile).toHaveBeenCalledWith('berndt', { provisional: true });
  });

  it('from the unidentified banner: provisional too', async () => {
    const { result } = renderHookWithIntl(() => useFirmwareDetection());
    act(() => eventBus.emit('firmwareDetection', UNIDENTIFIED));
    await act(async () => { await result.current.confirmBerndt(); });
    expect(serialService.confirmProfile).toHaveBeenCalledWith('berndt', { provisional: true });
  });

  it('from a Berndt fingerprint: a firm choice, as before', async () => {
    const { result } = renderHookWithIntl(() => useFirmwareDetection());
    act(() => eventBus.emit('firmwareDetection', FINGERPRINT));
    await act(async () => { await result.current.confirmBerndt(); });
    expect(serialService.confirmProfile).toHaveBeenCalledWith('berndt', { provisional: false });
  });
});

describe('useFirmwareDetection: the CAT answer stays on screen', () => {
  afterEach(() => vi.useRealTimers());

  // ConnectionService emits the silence ask before the CAT probe goes out, so
  // the CAT answer always comes second and replaces the pending no-reply ask.
  it('silence, then CAT: two seconds later the banner still names CAT mode', () => {
    vi.useFakeTimers();
    const { result } = renderHookWithIntl(() => useFirmwareDetection());
    act(() => eventBus.emit('firmwareDetection', SILENCE));
    act(() => eventBus.emit('firmwareDetection', CAT));
    act(() => vi.advanceTimersByTime(2000));
    expect(result.current.decision).toEqual(CAT);
  });
});

describe('FirmwareBanner: no reply from a port that is not a USB device', () => {
  const SILENT = { type: 'ask', profileId: 'official', reason: 'test' };
  afterEach(() => vi.restoreAllMocks());

  it('says the port is probably the wrong one, before the radio menu advice', async () => {
    vi.spyOn(serialService, 'portLacksUsbId', 'get').mockReturnValue(true);
    renderBanner({ decision: SILENT });
    const line = await screen.findByText(/is not a USB device/);
    const advice = screen.getByText(/USB Port → Ad hoc/);
    expect(line.compareDocumentPosition(advice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says nothing about the port when it is a USB device', async () => {
    vi.spyOn(serialService, 'portLacksUsbId', 'get').mockReturnValue(false);
    renderBanner({ decision: SILENT });
    await act(() => new Promise(resolve => { setTimeout(resolve, 20); }));
    expect(screen.queryByText(/is not a USB device/)).toBeNull();
  });
});
