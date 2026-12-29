/* Contract: a dB handle follows the finger's travel, not the finger's place
 * on a track that may move under it. On a phone the Level range sheet sits
 * at the bottom of the viewport, and a touch can show or hide the browser's
 * bars, which slides the sheet (and the track) by tens of pixels while the
 * finger holds still; a handle read from the pointer's place on the track
 * then jumped ~20 dB the wrong way (e2e sdr-phone/touch.spec "the dB
 * handles…"). The drag adds the pointer's travel since the press, in the
 * track's dB per pixel, to the value the handle had. */
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sdrService from '@/sdr/SdrService';
import { DB_BOTTOM_MIN, DB_TOP_MAX } from '@/sdr/tuning';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import DbRange from './DbRange';

// 1 px of track = 1 dB.
const HEIGHT = DB_TOP_MAX - DB_BOTTOM_MIN;
const rect = top => ({ top, bottom: top + HEIGHT, height: HEIGHT, left: 0, right: 4, width: 4, x: 0, y: top });
// The y of a value on a track whose top is at `top`.
const yOf = (value, top) => top + (DB_TOP_MAX - value);

let saved;
beforeEach(() => {
  saved = sdrService.snapshotSettings();
  sdrService.setDbMode('manual');
  sdrService.setDbBottom(-110);
  sdrService.setDbTop(-50);
});
afterEach(() => {
  sdrService.setDbMode(saved.dbMode);
  sdrService.setDbBottom(saved.dbBottom);
  sdrService.setDbTop(saved.dbTop);
  vi.restoreAllMocks();
});

function setup() {
  renderWithDevice(<DbRange />, { wrapper: SdrProvider });
  const top = screen.getByRole('slider', { name: 'Spectrum top' });
  const bottom = screen.getByRole('slider', { name: 'Spectrum bottom' });
  let trackTop = 0;
  vi.spyOn(top.parentElement, 'getBoundingClientRect').mockImplementation(() => rect(trackTop));
  // Coarse-pointer boxes, 24 px: the top one's circle at its bottom end, the
  // bottom one's at its top end (DbRange.module.scss).
  vi.spyOn(top, 'getBoundingClientRect').mockImplementation(() => {
    const y = yOf(-50, trackTop) + 6;
    return { top: y - 24, bottom: y, height: 24, left: -10, right: 14, width: 24, x: -10, y: y - 24 };
  });
  vi.spyOn(bottom, 'getBoundingClientRect').mockImplementation(() => {
    const y = yOf(-110, trackTop) - 6;
    return { top: y, bottom: y + 24, height: 24, left: -10, right: 14, width: 24, x: -10, y };
  });
  return { top, bottom, moveTrack: to => { trackTop = to; } };
}

describe('dragging a dB handle', () => {
  it('follows the finger while the track stays put (the positive control)', () => {
    const { top } = setup();
    const pressY = yOf(-50, 0) - 6; // the box's middle, 6 px off the circle
    fireEvent.pointerDown(top, { pointerId: 1, clientY: pressY });
    act(() => { fireEvent.pointerMove(window, { pointerId: 1, clientY: pressY - 10 }); });
    expect(top).toHaveAttribute('aria-valuenow', '-40');
    fireEvent.pointerUp(window, { pointerId: 1 });
  });

  it('follows the finger when the track slides up under it (the sheet moved with the browser bars)', () => {
    const { top, moveTrack } = setup();
    const pressY = yOf(-50, 0) - 6;
    fireEvent.pointerDown(top, { pointerId: 1, clientY: pressY });
    moveTrack(-49);
    act(() => { fireEvent.pointerMove(window, { pointerId: 1, clientY: pressY - 10 }); });
    expect(top).toHaveAttribute('aria-valuenow', '-40');
    fireEvent.pointerUp(window, { pointerId: 1 });
  });

  it('the bottom handle too, and the travel stays inside the rails', () => {
    const { bottom, moveTrack } = setup();
    const pressY = yOf(-110, 0) + 6;
    fireEvent.pointerDown(bottom, { pointerId: 1, clientY: pressY });
    moveTrack(30);
    act(() => { fireEvent.pointerMove(window, { pointerId: 1, clientY: pressY + 20 }); });
    expect(bottom).toHaveAttribute('aria-valuenow', '-130');
    act(() => { fireEvent.pointerMove(window, { pointerId: 1, clientY: pressY + 1000 }); });
    expect(bottom).toHaveAttribute('aria-valuenow', String(DB_BOTTOM_MIN));
    fireEvent.pointerUp(window, { pointerId: 1 });
  });
});
