/* Contract: SdrService#setViewWindow(centerHz, widthHz) sets the view's
 * width and centre in one step (a pinch frame), clamped exactly as
 * setViewWidth followed by setViewCenter would be, with ONE sdrSettings
 * (each one re-renders the SDR UI). */
import { afterEach, describe, expect, it } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { VIEW_MIN_WIDTH_HZ } from '@/sdr/tuning';

const saved = { view: { ...sdrService.view }, captureCenterHz: sdrService.captureCenterHz };

function onTwoMetres() {
  sdrService.captureCenterHz = 145_500_000;
  sdrService.resetView();
}

/** The view the two setters leave, from the same start, then put back. */
function viaSetters(centerHz, widthHz) {
  const start = { ...sdrService.view };
  sdrService.setViewWidth(widthHz);
  sdrService.setViewCenter(centerHz);
  const out = { ...sdrService.view };
  sdrService.view = start;
  return out;
}

function countSettings(work) {
  let count = 0;
  const onSettings = () => { count += 1; };
  eventBus.on('sdrSettings', onSettings);
  try {
    work();
  } finally {
    eventBus.off('sdrSettings', onSettings);
  }
  return count;
}

describe('SdrService#setViewWindow', () => {
  afterEach(() => {
    sdrService.view = { ...saved.view };
    sdrService.captureCenterHz = saved.captureCenterHz;
  });

  it('lands where setViewWidth + setViewCenter land, with one sdrSettings', () => {
    onTwoMetres();
    const capture = sdrService.captureWidthHz();
    const cases = [
      [145_400_000, capture / 4], // inside: as asked
      [145_500_000, capture / 2],
      [140_000_000, capture / 4], // centre beyond the capture's low edge
      [150_000_000, capture / 8], // and its high edge
      [145_500_000, VIEW_MIN_WIDTH_HZ / 2], // narrower than the narrowest view
      [145_123_456.7, capture * 3], // wider than the capture, centre rounded
      [145_510_000, 12_345.6],
    ];
    for (const [centerHz, widthHz] of cases) {
      sdrService.resetView();
      const expected = viaSetters(centerHz, widthHz);
      const emits = countSettings(() => sdrService.setViewWindow(centerHz, widthHz));
      expect(sdrService.view, `${centerHz} / ${widthHz}`).toEqual(expected);
      expect(emits).toBe(1);
    }
  });

  it('starts from a zoomed view as the setters do (the width clamps the centre)', () => {
    onTwoMetres();
    sdrService.setViewWidth(sdrService.captureWidthHz() / 8);
    sdrService.setViewCenter(146_500_000); // pinned to the high edge
    const expected = viaSetters(146_600_000, sdrService.captureWidthHz() / 2);
    sdrService.setViewWindow(146_600_000, sdrService.captureWidthHz() / 2);
    expect(sdrService.view).toEqual(expected);
  });

  it('takes a non-finite value as the setter for it would: ignored', () => {
    onTwoMetres();
    sdrService.setViewWidth(sdrService.captureWidthHz() / 4);
    const before = { ...sdrService.view };
    expect(countSettings(() => sdrService.setViewWindow(Number.NaN, Number.NaN))).toBe(0);
    expect(sdrService.view).toEqual(before);
    const widthOnly = viaSetters(Number.NaN, sdrService.captureWidthHz() / 2);
    sdrService.setViewWindow(Number.NaN, sdrService.captureWidthHz() / 2);
    expect(sdrService.view).toEqual(widthOnly);
    sdrService.view = { ...before };
    const centreOnly = viaSetters(145_300_000, Number.POSITIVE_INFINITY);
    sdrService.setViewWindow(145_300_000, Number.POSITIVE_INFINITY);
    expect(sdrService.view).toEqual(centreOnly);
  });
});
