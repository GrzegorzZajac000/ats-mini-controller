/* Contract (WCAG 1.4.13): an (i) button after a label toggles a
 * non-modal tip whose text is always in the DOM and is the control's
 * description; hover opens after 300 ms, the pointer may move onto the tip,
 * Escape closes only the tip, a press outside closes it. The label variant is
 * an icon button's visible tooltip, shown on focus and hover. No motion class
 * under reduced motion. */
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../../tests/utils/render';
import { resetMedia, setMedia } from '../../../tests/setup/browserStubs';
import InfoTip from './InfoTip';

const TEXT = 'Stable on this stick. Above 2.56 MS/s it may drop samples.';

function Row({ onKeyDown }) {
  return (
    <div onKeyDown={onKeyDown}>
      <label htmlFor="rate">Sample rate</label>
      <InfoTip label="About Sample rate" id="rate-tip">{TEXT}</InfoTip>
      <select id="rate" aria-describedby="rate-tip"><option>2.4 MS/s</option></select>
      <button type="button">Elsewhere</button>
    </div>
  );
}

const info = () => screen.getByRole('button', { name: 'About Sample rate' });
const tip = () => document.getElementById('rate-tip');
const shown = () => tip().closest('[data-infotip-open]') !== null;

describe('InfoTip (info)', () => {
  afterEach(() => {
    vi.useRealTimers();
    resetMedia();
  });

  it('is named "About {label}", toggles aria-expanded, and its text is the control\'s description while closed', () => {
    renderWithIntl(<Row />);
    expect(info()).toHaveAttribute('aria-expanded', 'false');
    expect(info()).toHaveAttribute('aria-controls');
    expect(tip()).toHaveTextContent(TEXT);
    expect(screen.getByRole('combobox', { name: 'Sample rate' })).toHaveAccessibleDescription(TEXT);
    expect(shown()).toBe(false);
    fireEvent.click(info());
    expect(info()).toHaveAttribute('aria-expanded', 'true');
    expect(shown()).toBe(true);
    fireEvent.click(info());
    expect(info()).toHaveAttribute('aria-expanded', 'false');
    expect(shown()).toBe(false);
    // Closed, the text stays where the description reads it.
    expect(screen.getByRole('combobox', { name: 'Sample rate' })).toHaveAccessibleDescription(TEXT);
  });

  it('opens on hover after 300 ms, stays while the pointer moves onto the tip, closes once it leaves both', () => {
    vi.useFakeTimers();
    renderWithIntl(<Row />);
    fireEvent.pointerEnter(info(), { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(299));
    expect(shown()).toBe(false);
    act(() => vi.advanceTimersByTime(1));
    expect(shown()).toBe(true);
    expect(info()).toHaveAttribute('aria-expanded', 'true');
    const popover = tip().closest('[data-infotip-open]');
    fireEvent.pointerLeave(info(), { pointerType: 'mouse' });
    fireEvent.pointerEnter(popover, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(1000));
    expect(shown()).toBe(true);
    fireEvent.pointerLeave(popover, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(1000));
    expect(shown()).toBe(false);
  });

  it('a hover that leaves before 300 ms opens nothing; touch does not open on hover', () => {
    vi.useFakeTimers();
    renderWithIntl(<Row />);
    fireEvent.pointerEnter(info(), { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(200));
    fireEvent.pointerLeave(info(), { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(1000));
    expect(shown()).toBe(false);
    fireEvent.pointerEnter(info(), { pointerType: 'touch' });
    act(() => vi.advanceTimersByTime(1000));
    expect(shown()).toBe(false);
  });

  it('a click while the hover tip shows keeps it open (pinned), and leaving no longer closes it', () => {
    vi.useFakeTimers();
    renderWithIntl(<Row />);
    fireEvent.pointerEnter(info(), { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(300));
    fireEvent.click(info());
    expect(shown()).toBe(true);
    fireEvent.pointerLeave(info(), { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(1000));
    expect(shown()).toBe(true);
  });

  it('Escape closes the tip only: focus stays, an ancestor\'s key handler never hears it', () => {
    const onKeyDown = vi.fn();
    renderWithIntl(<Row onKeyDown={onKeyDown} />);
    info().focus();
    fireEvent.click(info());
    expect(shown()).toBe(true);
    fireEvent.keyDown(info(), { key: 'Escape' });
    expect(shown()).toBe(false);
    expect(info()).toHaveFocus();
    expect(onKeyDown).not.toHaveBeenCalled();
    // Closed, Escape is not the tip's any more: it goes on its way.
    fireEvent.keyDown(info(), { key: 'Escape' });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });

  it('Escape dismisses a hover tip while focus is elsewhere, without moving focus', () => {
    vi.useFakeTimers();
    const onKeyDown = vi.fn();
    renderWithIntl(<Row onKeyDown={onKeyDown} />);
    const select = screen.getByRole('combobox', { name: 'Sample rate' });
    select.focus();
    fireEvent.pointerEnter(info(), { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(300));
    expect(shown()).toBe(true);
    fireEvent.keyDown(select, { key: 'Escape' });
    expect(shown()).toBe(false);
    expect(select).toHaveFocus();
    expect(onKeyDown).not.toHaveBeenCalled();
  });

  it('a press outside closes it; a press on the tip does not', () => {
    renderWithIntl(<Row />);
    fireEvent.click(info());
    fireEvent.pointerDown(tip());
    expect(shown()).toBe(true);
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(shown()).toBe(false);
  });

  it('blur to another control closes a tip opened from the keyboard', () => {
    renderWithIntl(<Row />);
    info().focus();
    fireEvent.click(info());
    expect(shown()).toBe(true);
    fireEvent.blur(info(), { relatedTarget: screen.getByRole('button', { name: 'Elsewhere' }) });
    expect(shown()).toBe(false);
  });

  it('animates its entry only when motion is allowed', () => {
    setMedia({ '(prefers-reduced-motion: reduce)': false });
    const { unmount } = renderWithIntl(<Row />);
    fireEvent.click(info());
    expect(tip().closest('[data-infotip-open]')).toHaveAttribute('data-motion');
    unmount();
    setMedia({ '(prefers-reduced-motion: reduce)': true });
    renderWithIntl(<Row />);
    fireEvent.click(info());
    expect(tip().closest('[data-infotip-open]')).not.toHaveAttribute('data-motion');
  });
});

describe('InfoTip (label)', () => {
  afterEach(() => vi.useRealTimers());

  it('shows the icon button\'s name on focus and hides it on blur; the text is the button\'s name, not a second one', () => {
    renderWithIntl(
      <InfoTip variant="label" label="Solo" id="solo-tip">
        <button type="button" aria-label="Solo">S</button>
      </InfoTip>,
    );
    const button = screen.getByRole('button', { name: 'Solo' });
    const label = document.getElementById('solo-tip');
    expect(label).toHaveTextContent('Solo');
    expect(label).toHaveAttribute('aria-hidden', 'true');
    expect(label.closest('[data-infotip-open]')).toBeNull();
    fireEvent.focus(button);
    expect(label.closest('[data-infotip-open]')).not.toBeNull();
    fireEvent.blur(button);
    expect(label.closest('[data-infotip-open]')).toBeNull();
  });

  it('a mouse press on the control shows nothing (and closes a hover tip); Tab onto it does', async () => {
    const { user } = renderWithIntl(
      <>
        <button type="button">Before</button>
        <InfoTip variant="label" label="Shift+click adds a VFO" id="add-tip">
          <button type="button">Add VFO</button>
        </InfoTip>
      </>,
    );
    const add = screen.getByRole('button', { name: 'Add VFO' });
    const label = document.getElementById('add-tip');
    await user.click(add);
    expect(add).toHaveFocus();
    expect(label.closest('[data-infotip-open]')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Before' }));
    await user.tab();
    expect(add).toHaveFocus();
    expect(label.closest('[data-infotip-open]')).not.toBeNull();
  });

  it('shows on hover after 300 ms, and Escape hides it with focus kept', () => {
    vi.useFakeTimers();
    renderWithIntl(
      <InfoTip variant="label" label="Solo" id="solo-tip">
        <button type="button" aria-label="Solo">S</button>
      </InfoTip>,
    );
    const button = screen.getByRole('button', { name: 'Solo' });
    const label = document.getElementById('solo-tip');
    fireEvent.pointerEnter(button, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(300));
    expect(label.closest('[data-infotip-open]')).not.toBeNull();
    button.focus();
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(label.closest('[data-infotip-open]')).toBeNull();
    expect(button).toHaveFocus();
  });
});

describe('InfoTip placement (anchorRef)', () => {
  // The tip opens AT its (i), on the side
  // away from the control it explains (above the label row), and flips under
  // the control only when the window has no room above. Never over the
  // control. The (i) here is 24 × 24 at x 120, 46 px above the control's
  // bottom edge; the control box is 40 px tall starting at x 20.
  const rect = (top, bottom, left = 20, width = 200) => ({ top, bottom, left, right: left + width, width, height: bottom - top, x: left, y: top });
  function Anchored() {
    return (
      <div>
        <span>Sample rate</span>
        <InfoTip label="About Sample rate" id="rate-tip" anchorRef={{ current: document.getElementById('control-box') }}>{TEXT}</InfoTip>
        <div id="control-box"><select aria-describedby="rate-tip"><option>2.4 MS/s</option></select></div>
      </div>
    );
  }
  afterEach(() => vi.restoreAllMocks());

  function stubLayout(anchorBottom, iconLeft = 120) {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function boxOf() {
      if (this.id === 'control-box') return rect(anchorBottom - 40, anchorBottom);
      if (this.getAttribute?.('aria-label') === 'About Sample rate') return rect(anchorBottom - 70, anchorBottom - 46, iconLeft, 24);
      return rect(0, 0);
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(40);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(200);
    window.innerHeight = 800;
    window.innerWidth = 1024;
  }

  async function openAnchored() {
    // The anchor element must exist before the tip reads it.
    const { rerender } = renderWithIntl(<div id="control-box" />);
    rerender(<Anchored />);
    fireEvent.click(screen.getByRole('button', { name: 'About Sample rate' }));
    return document.getElementById('rate-tip-pop');
  }

  it('opens above its (i), starting at the (i), clear of the control', async () => {
    stubLayout(200);
    const pop = await openAnchored();
    // The (i) sits at 130–154: 130 − 6 − 40.
    expect(pop.style.getPropertyValue('--infotip-top')).toBe('84px');
    expect(pop.style.getPropertyValue('--infotip-left')).toBe('120px');
  });

  it('flips under the control (never over it) when there is no room above the (i)', async () => {
    stubLayout(80);
    const pop = await openAnchored();
    // The (i) sits at 10–34, so 40 px do not fit above it: the control ends at 80.
    expect(pop.style.getPropertyValue('--infotip-top')).toBe('86px');
  });

  it('stays inside the window when its (i) sits near the window\'s end', async () => {
    stubLayout(200, 900);
    const pop = await openAnchored();
    // 1024 − 200 − 8.
    expect(pop.style.getPropertyValue('--infotip-left')).toBe('816px');
  });

  it('follows its (i) when the layout moves it without a scroll or resize (a state line above appearing)', async () => {
    stubLayout(200);
    const pop = await openAnchored();
    expect(pop.style.getPropertyValue('--infotip-top')).toBe('84px');
    vi.restoreAllMocks();
    stubLayout(214);
    await act(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(pop.style.getPropertyValue('--infotip-top')).toBe('98px');
  });

  it('is placed again when the page enters fullscreen', async () => {
    stubLayout(200);
    await openAnchored();
    vi.restoreAllMocks();
    stubLayout(300);
    vi.useFakeTimers();
    act(() => {
      document.dispatchEvent(new Event('fullscreenchange'));
      vi.advanceTimersByTime(50);
    });
    vi.useRealTimers();
    expect(document.getElementById('rate-tip-pop').style.getPropertyValue('--infotip-top')).toBe('184px');
  });
});

describe('InfoTip: drawn over the page (top layer)', () => {
  // A tip at its (i) reaches past the rail into the centre column,
  // where the VFO bar's positioned selects painted over it (the rail's
  // sticky aside is a stacking context, so no z-index inside it can win).
  // An open tip is a manual popover in the top layer; closed it is not.
  afterEach(() => {
    delete HTMLElement.prototype.showPopover;
    delete HTMLElement.prototype.hidePopover;
  });

  it('shows itself as a manual popover while open, and is no popover while closed', () => {
    const shown = [];
    HTMLElement.prototype.showPopover = function showPopover() { shown.push(this.id); };
    HTMLElement.prototype.hidePopover = function hidePopover() {};
    renderWithIntl(<Row />);
    const pop = document.getElementById('rate-tip-pop');
    expect(pop).not.toHaveAttribute('popover');
    fireEvent.click(info());
    expect(pop).toHaveAttribute('popover', 'manual');
    expect(shown).toEqual(['rate-tip-pop']);
    fireEvent.click(info());
    expect(pop).not.toHaveAttribute('popover');
    // Its text is still the control's description.
    expect(screen.getByRole('combobox', { name: 'Sample rate' })).toHaveAccessibleDescription(TEXT);
  });

  it('opens where the browser has no popover support too', () => {
    renderWithIntl(<Row />);
    fireEvent.click(info());
    expect(shown()).toBe(true);
  });
});

describe('InfoTip: a press on its own text', () => {
  it('keeps a pinned tip open when its text is clicked (focus leaves the (i) for nothing)', async () => {
    const { user } = renderWithIntl(<Row />);
    await user.click(info());
    expect(shown()).toBe(true);
    await user.click(tip());
    expect(shown()).toBe(true);
    // A press elsewhere still closes it.
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(shown()).toBe(false);
  });
});

