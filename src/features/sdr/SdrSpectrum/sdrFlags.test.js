/* Contract: the VFO flags, the edge markers, the passband edges and the
 * squelch line on the spectrum.
 * - One flag per VFO in view, a button in the spectrum group, named "VFO B,
 *   NFM, 12.5 kHz, squelch closed": the name changes on a squelch
 *   transition only, never on a level tick. Pressing it activates the VFO.
 *   Flags that would overlap collapse to the letter; the active one never.
 * - A VFO out of view has an edge marker: inside the capture it pans the
 *   view to it, outside it asks for the VFO (requestVfo: "Re-centre here").
 * - A passband under 24 px on screen has no draggable edges; the hover tip
 *   says to zoom in.
 * - The squelch line sits at the active VFO's threshold, "SQL −62", and a
 *   vertical mouse drag sets the threshold in whole dB. */
import { computeAccessibleName } from 'dom-accessibility-api';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRef } from 'react';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SpectrumScreen from './SpectrumScreen';

const SPEC = { left: 0, top: 0, width: 1000, height: 200, right: 1000, bottom: 200, x: 0, y: 0 };

function saveState() {
  return {
    settings: JSON.parse(JSON.stringify(sdrService.settings)),
    view: { ...sdrService.view },
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    activeVfoId: sdrService.activeVfoId,
    captureCenterHz: sdrService.captureCenterHz,
    armed: sdrService.armed,
  };
}

function restoreState(saved) {
  sdrService.settings = saved.settings;
  sdrService.view = saved.view;
  sdrService.vfos = saved.vfos;
  sdrService.activeVfoId = saved.activeVfoId;
  sdrService.captureCenterHz = saved.captureCenterHz;
  sdrService.armed = saved.armed;
}

const saved = saveState();
beforeEach(() => {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1000);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(200);
});
afterEach(() => {
  restoreState(JSON.parse(JSON.stringify(saved)));
  vi.restoreAllMocks();
});

// 2 m, a 600 kHz view round 145.5 MHz, the dB scale 0 … −120 over the
// 200 px row (0.6 dB a pixel).
function onTwoMetres() {
  sdrService.captureCenterHz = 145_500_000;
  sdrService.resetView();
  sdrService.setViewWindow(145_500_000, 600_000);
  Object.assign(sdrService.settings, { dbMode: 'manual', dbTop: 0, dbBottom: -120, dbmOffset: 0 });
  const a = sdrService.getActiveVfo();
  Object.assign(a, { freqHz: 145_500_000, mode: 'nfm', bandwidth: 12_500, stepHz: 12_500, squelchEnabled: true, squelchOpenOn: 'level', squelchDbfs: -62, muted: false, solo: false });
  sdrService.vfos = [a];
  return a;
}

function addVfo(freqHz, { active = false } = {}) {
  const keep = sdrService.activeVfoId;
  const id = sdrService.addVfo(freqHz, 'nfm', { bandwidth: 12_500 });
  if (!active) sdrService.activeVfoId = keep;
  const vfo = sdrService.vfos.find(v => v.id === id);
  vfo.squelchEnabled = true;
  return vfo;
}

function renderScreen() {
  const refs = { spec: createRef(), water: createRef(), stack: createRef() };
  const result = renderWithDevice(
    <SpectrumScreen specCanvasRef={refs.spec} waterCanvasRef={refs.water} stackRef={refs.stack} frozen={false} viewInfo="" />,
    { wrapper: SdrProvider },
  );
  const overlay = screen.getByTestId('sdr-spectrum-overlay');
  vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue(SPEC);
  return { ...result, overlay };
}

const mouse = (clientX, clientY, extra = {}) => ({ pointerType: 'mouse', pointerId: 1, button: 0, clientX, clientY, ...extra });
const levels = (map) => act(() => { eventBus.emit('sdrLevels', map); });

describe('VFO flags', () => {
  it('one flag per VFO in view, named by its mode, width and squelch', () => {
    const a = onTwoMetres();
    const b = addVfo(145_700_000);
    addVfo(146_500_000); // out of view: no flag, an edge marker
    renderScreen();
    expect(screen.getByRole('button', { name: `VFO ${a.id}, NFM, 12.5 kHz, squelch closed` })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: `VFO ${b.id}, NFM, 12.5 kHz, squelch closed` })).toBeInTheDocument();
    expect(screen.getAllByTestId(/^sdr-vfo-flag-/)).toHaveLength(2);
    // Its visible text: the letter, the mode and the short width, hidden from
    // assistive technology, which reads the twin that names the flag (label
    // in name, SC 2.5.3: no aria-label leaving the shown words out).
    const flag = screen.getByTestId(`sdr-vfo-flag-${a.id}`);
    expect(flag).not.toHaveAttribute('aria-label');
    const shown = screen.getByTestId(`sdr-passband-label-${a.id}`);
    expect(shown.textContent).toMatch(new RegExp(`^${a.id} · NFM 12\\.5k`));
    expect(shown).toHaveAttribute('aria-hidden', 'true');
  });

  it('the name holds every word the flag shows: "muted" too (label in name, SC 2.5.3)', () => {
    const a = onTwoMetres();
    const b = addVfo(145_700_000);
    renderScreen();
    act(() => sdrService.setVfoMuted(b.id, true));
    expect(screen.getByTestId(`sdr-passband-label-${b.id}`)).toHaveTextContent('(muted)');
    expect(screen.getByTestId(`sdr-vfo-flag-${b.id}`)).toHaveAccessibleName(`VFO ${b.id}, NFM, 12.5 kHz, squelch closed, muted`);
    expect(screen.getByTestId(`sdr-vfo-flag-${a.id}`)).toHaveAccessibleName(`VFO ${a.id}, NFM, 12.5 kHz, squelch closed`);
  });

  it('the name changes on a squelch transition only, never on a level tick', () => {
    const a = onTwoMetres();
    renderScreen();
    const flag = screen.getByTestId(`sdr-vfo-flag-${a.id}`);
    const tick = (dbfs, open) => levels({ [a.id]: { dbfs, open, floor: -100, stereo: false, outside: false } });
    tick(-90, false);
    const before = computeAccessibleName(flag);
    let renders = 0;
    const observer = new MutationObserver(() => { renders += 1; });
    observer.observe(flag, { attributes: true, childList: true, subtree: true, characterData: true });
    for (let i = 0; i < 20; i++) tick(-90 + (i % 5), false);
    expect(computeAccessibleName(flag)).toBe(before);
    expect(renders).toBe(0);
    tick(-40, true);
    expect(flag).toHaveAccessibleName(`VFO ${a.id}, NFM, 12.5 kHz, squelch open`);
    expect(flag.querySelector('[data-squelch]')).toHaveAttribute('data-squelch', 'open');
    observer.disconnect();
    // Squelch off: the word says so.
    act(() => sdrService.setVfoSquelchEnabled(a.id, false));
    expect(flag).toHaveAccessibleName(`VFO ${a.id}, NFM, 12.5 kHz, squelch off`);
  });

  it('pressing a flag activates its VFO and tunes nothing', () => {
    onTwoMetres();
    const b = addVfo(145_700_000);
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const requestVfo = vi.spyOn(sdrService, 'requestVfo');
    renderScreen();
    const flag = screen.getByTestId(`sdr-vfo-flag-${b.id}`);
    fireEvent.pointerDown(flag, mouse(700, 10));
    fireEvent.pointerUp(flag, mouse(700, 10));
    fireEvent.click(flag);
    expect(requestVfo).toHaveBeenCalledWith(b.id);
    expect(tune).not.toHaveBeenCalled();
    expect(sdrService.activeVfoId).toBe(b.id);
  });

  it('flags that would overlap collapse to the letter; the active one never does', () => {
    const a = onTwoMetres();
    // 3 kHz apart in a 600 kHz view: 5 px between them.
    const b = addVfo(145_503_000);
    renderScreen();
    const fa = screen.getByTestId(`sdr-vfo-flag-${a.id}`);
    const fb = screen.getByTestId(`sdr-vfo-flag-${b.id}`);
    expect(fa).not.toHaveAttribute('data-collapsed');
    expect(fb).toHaveAttribute('data-collapsed');
    // The letter steps off the whole flag (its press would be A's there):
    // past A's box, about 7 px a character plus its chrome.
    const left = el => parseFloat(el.style.left);
    expect(left(fb) >= left(fa) + 'A · NFM 12.5k'.length * 7 || left(fb) + 19 <= left(fa)).toBe(true);
    // The name is whole either way.
    expect(fb).toHaveAccessibleName(`VFO ${b.id}, NFM, 12.5 kHz, squelch closed`);
    // B active: now A gives way.
    act(() => sdrService.setActiveVfo(b.id));
    expect(fb).not.toHaveAttribute('data-collapsed');
    expect(fa).toHaveAttribute('data-collapsed');
  });
});

describe('flag widths and the edge markers', () => {
  it('a flag\'s width counts "(muted)": a muted neighbour that now reaches the active flag collapses', () => {
    onTwoMetres();
    // B's whole flag ends 28 px short of A's; "(muted)" adds 56 px.
    const b = addVfo(145_373_500);
    const { rerender } = renderScreen();
    const fb = () => screen.getByTestId(`sdr-vfo-flag-${b.id}`);
    expect(fb()).not.toHaveAttribute('data-collapsed');
    act(() => sdrService.setVfoMuted(b.id, true));
    expect(fb()).toHaveAttribute('data-collapsed');
    void rerender;
  });

  it('the active flag steps off an edge marker too, rather than lie under it', () => {
    const a = onTwoMetres();
    a.freqHz = 145_780_000; // its flag would run into the end of the row
    addVfo(146_100_000); // off the view to the right: "146.100 B ›"
    renderScreen();
    const flag = screen.getByTestId(`sdr-vfo-flag-${a.id}`);
    const edgeLeft = 664 - 4 - ('146.100 B'.length * 7 + 26) - 2;
    // Its estimated width: "A · NFM 12.5k" at 7 px a character plus chrome.
    expect(parseFloat(flag.style.left) + 'A · NFM 12.5k'.length * 7 + 22).toBeLessThanOrEqual(edgeLeft);
  });

  it('a flag at the start edge never lies under the edge marker there', () => {
    onTwoMetres();
    const b = addVfo(145_206_250); // its passband starts at the view's start
    addVfo(145_100_000); // off the view to the left: "‹ C 145.100"
    renderScreen();
    const flag = screen.getByTestId(`sdr-vfo-flag-${b.id}`);
    expect(flag).toHaveAttribute('data-collapsed');
    expect(parseFloat(flag.style.left)).toBeGreaterThanOrEqual(4 + 'C 145.100'.length * 7 + 26);
  });
});

describe('flags at every presentation are whole 24 px targets (tablet sweep, 834 px)', () => {
  it('with no room on either side of a long active flag, the neighbour\'s letter takes a second row instead of lying under it', () => {
    const a = onTwoMetres();
    // The active flag carries a long bookmark name: it fills most of the row.
    sdrService.settings.bookmarks = [{ id: 'long', name: 'Regional broadcaster, northern relay, morning programme on 98.8', freqHz: a.freqHz, mode: 'nfm', stepHz: 12_500 }];
    vi.spyOn(sdrService, 'matchingBookmark').mockImplementation(hz => (hz === a.freqHz ? sdrService.settings.bookmarks[0] : null));
    const c = addVfo(145_250_000);
    addVfo(144_000_000); // off the view to the left: its edge marker takes the start of the row
    // A 300 px canvas (a narrow tablet column): no room for C's letter
    // beside the active flag, nor before it.
    const observers = [];
    const Original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback) { this.callback = callback; observers.push(this); }
      observe() {}
      disconnect() {}
    };
    try {
      renderScreen();
    } finally {
      globalThis.ResizeObserver = Original;
    }
    act(() => observers.forEach(o => o.callback([{ contentRect: { width: 300, height: 200 } }])));
    const fa = screen.getByTestId(`sdr-vfo-flag-${a.id}`);
    const fc = screen.getByTestId(`sdr-vfo-flag-${c.id}`);
    expect(fa).not.toHaveAttribute('data-collapsed');
    expect(fc).toHaveAttribute('data-collapsed');
    expect(fc).toHaveAttribute('data-row', '1');
    expect(fa).toHaveAttribute('data-row', '0');
    // The second row sits a whole flag lower (24 px + 4 px), in CSS.
    const css = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrSpectrum/VfoFlags.module.scss'), 'utf8');
    expect(css).toMatch(/\.flag\[data-row='1'\] \{\s*top: 30px;/);
    expect(css).toMatch(/max-width: min\(100%, 240px\);/);
  });
});

describe('edge markers', () => {
  it('a VFO out of view inside the capture: the marker pans the view to it', () => {
    onTwoMetres();
    const b = addVfo(146_000_000);
    const requestVfo = vi.spyOn(sdrService, 'requestVfo');
    renderScreen();
    const marker = screen.getByRole('button', { name: `Show VFO ${b.id} at 146.000 MHz` });
    expect(marker.textContent).toMatch(new RegExp(`146\\.000\\s*${b.id}`));
    fireEvent.click(marker);
    expect(sdrService.view.centerHz).toBe(146_000_000);
    expect(requestVfo).not.toHaveBeenCalled();
  });

  it('a VFO outside the capture: the marker asks for it (Re-centre here)', () => {
    onTwoMetres();
    const b = addVfo(140_000_000);
    const requestVfo = vi.spyOn(sdrService, 'requestVfo').mockImplementation(() => {});
    // Streaming, the stick's capture is 144.3–146.7 MHz: 140 MHz is outside it.
    vi.spyOn(sdrService, 'isVfoInCapture').mockImplementation(id => id !== b.id);
    const view = { ...sdrService.view };
    renderScreen();
    const marker = screen.getByRole('button', { name: `Show VFO ${b.id} at 140.000 MHz` });
    expect(marker.textContent).toMatch(new RegExp(`${b.id}\\s*140\\.000`));
    fireEvent.click(marker);
    expect(requestVfo).toHaveBeenCalledWith(b.id);
    expect(sdrService.view).toEqual(view);
  });
});

describe('passband edges', () => {
  it('under 24 px on screen the edges are inert and the tip says to zoom in; from 24 px they drag', () => {
    const a = onTwoMetres();
    // 12.5 kHz of a 600 kHz view on 1000 px: 20.8 px.
    const setBw = vi.spyOn(sdrService, 'setVfoBandwidth');
    const { overlay } = renderScreen();
    const edge = 500 + (12_500 / 600_000) * 1000 / 2; // the upper edge
    fireEvent.pointerMove(overlay, mouse(edge, 100));
    expect(screen.getByText('Zoom in to change the width with the mouse')).toBeInTheDocument();
    fireEvent.pointerDown(overlay, mouse(edge, 100));
    fireEvent.pointerMove(overlay, mouse(edge + 30, 100));
    fireEvent.pointerUp(overlay, mouse(edge + 30, 100));
    expect(setBw).not.toHaveBeenCalled();
    fireEvent.pointerLeave(overlay);

    // Wider than 24 px: the edge drags the width.
    act(() => sdrService.setVfoBandwidth(a.id, 25_000));
    setBw.mockClear();
    const wide = 500 + (25_000 / 600_000) * 1000 / 2;
    fireEvent.pointerMove(overlay, mouse(wide, 100));
    expect(screen.queryByText('Zoom in to change the width with the mouse')).toBeNull();
    fireEvent.pointerDown(overlay, mouse(wide, 100));
    fireEvent.pointerMove(overlay, mouse(wide + 30, 100));
    fireEvent.pointerUp(overlay, mouse(wide + 30, 100));
    expect(setBw).toHaveBeenCalled();
  });
});

describe('the squelch line', () => {
  it('sits at the active VFO\'s threshold, says "SQL −62", and a 10 dB mouse drag sets −52 in whole dB', () => {
    const a = onTwoMetres();
    const setDb = vi.spyOn(sdrService, 'setVfoSquelchDb');
    renderScreen();
    const line = screen.getByTestId('sdr-squelch-line');
    expect(line).toHaveAttribute('aria-hidden', 'true');
    expect(parseFloat(line.style.top)).toBeCloseTo((62 / 120) * 100, 1);
    expect(line.textContent).toContain('SQL −62');
    // 10 dB up = 16.7 px at 0.6 dB a pixel.
    fireEvent.pointerDown(line, mouse(500, 103.3));
    fireEvent.pointerMove(line, mouse(500, 98));
    fireEvent.pointerMove(line, mouse(500, 86.6));
    fireEvent.pointerUp(line, mouse(500, 86.6));
    expect(setDb).toHaveBeenLastCalledWith(a.id, -52);
    for (const [, value] of setDb.mock.calls) expect(Number.isInteger(value)).toBe(true);
    expect(sdrService.getActiveVfo().squelchDbfs).toBe(-52);
    expect(line.textContent).toContain('SQL −52');
  });

  it('in SNR mode it sits at the noise plus the margin, and a drag sets the margin', () => {
    const a = onTwoMetres();
    Object.assign(a, { squelchOpenOn: 'snr', squelchSnrDb: 10 });
    const setSnr = vi.spyOn(sdrService, 'setVfoSquelchSnrDb');
    renderScreen();
    levels({ [a.id]: { dbfs: -95, open: false, floor: -90, stereo: false, outside: false } });
    const line = screen.getByTestId('sdr-squelch-line');
    expect(parseFloat(line.style.top)).toBeCloseTo((80 / 120) * 100, 1);
    fireEvent.pointerDown(line, mouse(500, 133.3));
    fireEvent.pointerMove(line, mouse(500, 125));
    fireEvent.pointerUp(line, mouse(500, 125));
    expect(setSnr).toHaveBeenLastCalledWith(a.id, 15);
  });

  it('no line with the squelch off, or the active VFO out of view', () => {
    const a = onTwoMetres();
    a.squelchEnabled = false;
    renderScreen();
    expect(screen.queryByTestId('sdr-squelch-line')).toBeNull();
    act(() => {
      a.squelchEnabled = true;
      sdrService.setViewCenter(146_000_000);
    });
    expect(screen.queryByTestId('sdr-squelch-line')).toBeNull();
  });

  it('a touch on the line goes to the spectrum (a tap tunes there), not to the line', async () => {
    const a = onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const setDb = vi.spyOn(sdrService, 'setVfoSquelchDb');
    renderScreen();
    const line = screen.getByTestId('sdr-squelch-line');
    const touch = (x, y) => ({ pointerType: 'touch', pointerId: 5, isPrimary: true, button: 0, clientX: x, clientY: y });
    fireEvent.pointerDown(line, touch(502, 103));
    fireEvent.pointerUp(line, touch(502, 103));
    await act(async () => {});
    expect(setDb).not.toHaveBeenCalled();
    expect(tune).toHaveBeenCalledTimes(1);
    expect(tune.mock.calls[0][0]).toBe(a.id);
  });
});
