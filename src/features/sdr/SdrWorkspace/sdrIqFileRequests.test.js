/* Contract: the chip menu's "Open another file" is a
 * request, `sdrOpenIqFile { from }`, that the workspace answers with the
 * open-file flow: the browser's picker, synchronously (inside the menu item's
 * click, the user gesture), with `from` as the element focus returns to.
 * The workspace renders the flow's input and dialog; with no workspace
 * mounted nothing answers (positive control: the same emit after unmount
 * opens nothing). */
import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';

const flow = vi.hoisted(() => ({ openPicker: vi.fn() }));
vi.mock('../SdrIqFile/useOpenIqFile', () => {
  const useOpenIqFile = () => ({
    openPicker: flow.openPicker,
    openFiles: async () => {},
    openRecording: async () => {},
    opening: false,
    input: <input hidden aria-hidden="true" data-testid="iq-input" type="file" />,
    dialog: null,
    alert: null,
  });
  return { useOpenIqFile, default: useOpenIqFile };
});

const { default: IqFileRequests } = await import('./IqFileRequests');

describe('the workspace answers "Open another file"', () => {
  afterEach(() => { flow.openPicker.mockReset(); });

  it('opens the picker at once, with focus to go back to the asking element', () => {
    const view = render(<IqFileRequests />);
    expect(view.getByTestId('iq-input')).toHaveAttribute('hidden');
    const trigger = document.createElement('button');
    eventBus.emit('sdrOpenIqFile', { from: trigger });
    // Synchronous: no await between the click and the picker (a user gesture).
    expect(flow.openPicker).toHaveBeenCalledOnce();
    expect(flow.openPicker).toHaveBeenCalledWith(trigger);
    act(() => view.unmount());
    eventBus.emit('sdrOpenIqFile', { from: trigger });
    expect(flow.openPicker).toHaveBeenCalledOnce();
  });

  it('a request without a payload still opens, with nowhere particular for focus', () => {
    render(<IqFileRequests />);
    eventBus.emit('sdrOpenIqFile');
    expect(flow.openPicker).toHaveBeenCalledWith(null);
  });
});
