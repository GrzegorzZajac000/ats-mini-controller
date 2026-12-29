// App code (not a port). Fit of the decoder views:
// the Export menu opens toward the card, DecoderMenu stays inside the
// viewport, menus and pictures are height-capped with vertical scroll only,
// and table cells wrap at word boundaries (never mid-word by default).
import { readFileSync } from 'node:fs';
import { act, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Download } from 'lucide-react';
import { renderWithIntl } from '../../../../tests/utils/render';
import { imageInProgress } from './viewFixtures';

const { default: DecoderMenu } = await import('./DecoderMenu');
const { default: ExportMenu } = await import('./ExportMenu');
const { default: ImageView } = await import('./ImageView');

const panelOf = trigger => document.getElementById(trigger.getAttribute('aria-controls'));
const items = [{ id: 'a', label: 'Alpha', onSelect: () => {} }, { id: 'b', label: 'Beta', onSelect: () => {} }];

// Lays the menu out: the root's box in the viewport and the panel's width.
function layout({ left, right, panelWidth, viewport = 1024 }) {
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(viewport);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function width() {
    return this.id && this.hasAttribute('data-align') ? panelWidth : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
    return { left, right, top: 0, bottom: 40, width: right - left, height: 40, x: left, y: 0 };
  });
}

afterEach(() => vi.restoreAllMocks());

describe('DecoderMenu placement', () => {
  it('Export opens toward the card: its panel is end-aligned under the button', async () => {
    const { user } = renderWithIntl(<ExportMenu formats={['csv']} onExport={() => {}} />);
    const trigger = screen.getByRole('button', { name: 'Export' });
    await user.click(trigger);
    expect(panelOf(trigger)).toHaveAttribute('data-align', 'end');
  });

  it('keeps the asked side when it fits', async () => {
    layout({ left: 700, right: 800, panelWidth: 240 });
    const { user } = renderWithIntl(<DecoderMenu label="Menu" icon={Download} items={items} align="end" />);
    const trigger = screen.getByRole('button', { name: 'Menu' });
    await user.click(trigger);
    const panel = panelOf(trigger);
    expect(panel).toHaveAttribute('data-align', 'end');
    expect(panel.style.left).toBe('');
  });

  it('flips to the other side when the asked one leaves the viewport', async () => {
    layout({ left: 16, right: 116, panelWidth: 240 });
    const { user } = renderWithIntl(<DecoderMenu label="Menu" icon={Download} items={items} align="end" />);
    const trigger = screen.getByRole('button', { name: 'Menu' });
    await user.click(trigger);
    expect(panelOf(trigger)).toHaveAttribute('data-align', 'start');

    vi.restoreAllMocks();
    layout({ left: 900, right: 1000, panelWidth: 240 });
    const second = renderWithIntl(<DecoderMenu label="Other" icon={Download} items={items} />);
    const trigger2 = screen.getByRole('button', { name: 'Other' });
    await second.user.click(trigger2);
    expect(panelOf(trigger2)).toHaveAttribute('data-align', 'end');
  });

  it('when neither side fits (a 320 px phone), the panel is pinned inside the viewport', async () => {
    layout({ left: 110, right: 210, panelWidth: 240, viewport: 320 });
    const { user } = renderWithIntl(<DecoderMenu label="Menu" icon={Download} items={items} align="end" />);
    const trigger = screen.getByRole('button', { name: 'Menu' });
    await user.click(trigger);
    const offset = parseFloat(panelOf(trigger).style.left);
    expect(Number.isFinite(offset)).toBe(true);
    const panelLeft = 110 + offset;
    expect(panelLeft).toBeGreaterThanOrEqual(0);
    expect(panelLeft + 240).toBeLessThanOrEqual(320);
  });
});

const block = (css, selector) => {
  const start = css.indexOf(`${selector} {`);
  expect(start, `${selector} rule exists`).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf('\n}\n', start));
};

describe('height caps and wrapping (styles)', () => {
  it('a menu panel is height-capped and scrolls vertically only', () => {
    const rule = block(readFileSync('src/features/sdr/SdrDecoderViews/DecoderMenu.module.scss', 'utf8'), '.panel');
    expect(rule).toMatch(/max-block-size:\s*min\([^;]*dvh\)/);
    expect(rule).toMatch(/overflow-y:\s*auto/);
    expect(rule).not.toMatch(/overflow-x:\s*(auto|scroll)/);
  });

  it('a picture frame is height-capped and scrolls vertically only', () => {
    const rule = block(readFileSync('src/features/sdr/SdrDecoderViews/ImageView.module.scss', 'utf8'), '.frame');
    expect(rule).toMatch(/max-block-size:\s*min\([^;]*dvh\)/);
    expect(rule).toMatch(/overflow-y:\s*auto/);
    expect(rule).not.toMatch(/overflow-x:\s*(auto|scroll)/);
  });

  it('table cells keep words whole by default; only a narrow container (≤ 45rem) lets a word break anywhere', () => {
    const css = readFileSync('src/features/sdr/SdrDecoderViews/DecoderTable.module.scss', 'utf8');
    expect(css).toMatch(/^\.head,\n\.cell \{[^}]*overflow-wrap:\s*break-word/m);
    // Every `anywhere` sits inside the narrow container query, none at top level.
    const top = css.replace(/@container[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
    expect(top).not.toMatch(/overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/@container \(max-width: 45rem\) \{\s*\.head,\s*\.cell \{\s*overflow-wrap: anywhere;/);
  });
});

describe('ImageView scroll frame', () => {
  it('the picture frame is a focusable, named scroll region from the first render (never a scrollable region the keyboard cannot reach, even while it grows)', () => {
    renderWithIntl(<ImageView image={imageInProgress({ width: 100, height: 40, lines: 40 })} />);
    const canvas = screen.getByRole('img');
    const frame = canvas.parentElement;
    expect(frame).toHaveAttribute('tabindex', '0');
    expect(frame).toHaveAttribute('role', 'group');
    expect(frame).toHaveAttribute('aria-labelledby', canvas.id);
    expect(screen.getByRole('group')).toHaveAccessibleName(canvas.getAttribute('aria-label'));
  });

  it('the canvas keeps the full-resolution picture (its pixel size is the image size)', () => {
    renderWithIntl(<ImageView image={imageInProgress({ width: 1568, height: 4000, lines: 4000 })} />);
    const canvas = screen.getByRole('img');
    expect(canvas).toHaveAttribute('width', '1568');
    expect(canvas).toHaveAttribute('height', '4000');
  });
});
