/* Contract: the bookmark editor offers more colours than
 * the six theme tokens (fixed hex colours that keep 3:1 against both
 * themes' panel, WCAG 1.4.11) plus a custom colour: a native colour input
 * with a hex field, stored as "#rrggbb", whose swatch says when it is hard
 * to see on a theme. Tags are chips with a visible × button named
 * "Remove tag {name}", and a tag field that Enter or an "Add" button adds. */
import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import BookmarkDialog from './BookmarkDialog';
import {
  bookmarkColourCss, contrastRatio, EXTRA_BOOKMARK_COLOURS, isHexColour, THEME_PANELS,
} from './bookmarkColours';

const bookmark = {
  id: 'b1', name: 'APRS', freqHz: 144800000, mode: 'nfm', bandwidthHz: null, squelchDb: null,
  group: 'Favourites', tags: ['packet'], colour: 'accent', notes: '', showOnSpectrum: true, includeInScan: true,
};

function renderDialog(props = {}) {
  const onSave = vi.fn();
  const view = renderWithDevice(
    <BookmarkDialog open onClose={() => {}} bookmark={bookmark} groups={['Favourites']} onSave={onSave} onDelete={() => {}} {...props} />,
    { wrapper: SdrProvider },
  );
  return { ...view, onSave };
}

describe('bookmark colours', () => {
  it('should compute WCAG contrast ratios', () => {
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 1);
    expect(contrastRatio('#777777', '#777777')).toBeCloseTo(1, 5);
  });

  it('should keep every extra colour at 3:1 or more against both themes\' panels', () => {
    expect(EXTRA_BOOKMARK_COLOURS.length).toBeGreaterThanOrEqual(6);
    for (const { hex } of EXTRA_BOOKMARK_COLOURS) {
      for (const panel of Object.values(THEME_PANELS)) expect(contrastRatio(hex, panel)).toBeGreaterThanOrEqual(3);
    }
  });

  it('should read a token name as its theme variable and a hex as itself', () => {
    expect(bookmarkColourCss('warning')).toBe('var(--color-fg-warning)');
    expect(bookmarkColourCss('#1a2b3c')).toBe('#1a2b3c');
    expect(bookmarkColourCss('url(x)')).toBe('var(--color-fg-accent)');
    expect(isHexColour('#A0b1C2')).toBe(true);
    expect(isHexColour('#abc')).toBe(false);
  });
});

describe('BookmarkDialog colours and tags', () => {
  it('should offer the six theme colours and the extra ones, and save an extra one as hex', async () => {
    const { user, onSave } = renderDialog();
    const group = screen.getByRole('radiogroup', { name: 'Colour' });
    const radios = within(group).getAllByRole('radio');
    expect(radios.length).toBe(6 + EXTRA_BOOKMARK_COLOURS.length + 1);
    await user.click(within(group).getByRole('radio', { name: 'Purple' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ colour: '#9b59d0' }));
  });

  it('should save a custom colour typed as hex', async () => {
    const { user, onSave } = renderDialog();
    await user.click(screen.getByRole('radio', { name: 'Custom colour' }));
    const hex = screen.getByRole('textbox', { name: 'Hex colour' });
    await user.clear(hex);
    await user.type(hex, '#2E8BC0');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ colour: '#2e8bc0' }));
  });

  it('should follow the native colour picker', async () => {
    const { user, onSave } = renderDialog();
    await user.click(screen.getByRole('radio', { name: 'Custom colour' }));
    fireEvent.input(screen.getByLabelText('Pick a colour'), { target: { value: '#d2691e' } });
    expect(screen.getByRole('textbox', { name: 'Hex colour' })).toHaveValue('#d2691e');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ colour: '#d2691e' }));
  });

  it('should refuse a malformed hex with a visible reason and not save', async () => {
    const { user, onSave } = renderDialog();
    await user.click(screen.getByRole('radio', { name: 'Custom colour' }));
    const hex = screen.getByRole('textbox', { name: 'Hex colour' });
    await user.clear(hex);
    await user.type(hex, '#12');
    expect(hex).toHaveAttribute('aria-invalid', 'true');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText('Enter a colour as # and six hex digits.')).toBeInTheDocument();
  });

  it('should say when a custom colour is hard to see on a theme', async () => {
    const { user } = renderDialog();
    await user.click(screen.getByRole('radio', { name: 'Custom colour' }));
    const hex = screen.getByRole('textbox', { name: 'Hex colour' });
    await user.clear(hex);
    await user.type(hex, '#111111');
    expect(screen.getByText(/hard to see on the dark theme/i)).toBeInTheDocument();
    await user.clear(hex);
    await user.type(hex, '#2e8bc0');
    expect(screen.queryByText(/hard to see/i)).toBeNull();
  });

  it('should start on Custom with the stored hex for a bookmark that has one', () => {
    renderDialog({ bookmark: { ...bookmark, colour: '#5b6ee2' } });
    expect(screen.getByRole('radio', { name: 'Custom colour' })).toBeChecked();
    expect(screen.getByRole('textbox', { name: 'Hex colour' })).toHaveValue('#5b6ee2');
  });

  it('should show each tag with a remove button and remove it', async () => {
    const { user, onSave } = renderDialog();
    const remove = screen.getByRole('button', { name: 'Remove tag packet' });
    expect(remove).toHaveTextContent('×');
    await user.click(remove);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ tags: [] }));
  });

  // The new-tag field has a visible label tied to it.
  it('should give the new-tag field a visible label', () => {
    renderDialog();
    const input = screen.getByLabelText('New tag');
    expect(input.tagName).toBe('INPUT');
    const label = document.querySelector(`label[for="${input.id}"]`);
    expect(label).not.toBeNull();
    expect(label).toHaveTextContent('New tag');
    expect(input).not.toHaveAttribute('aria-label');
  });

  it('should add a tag with the Add button and with Enter, clearing the field', async () => {
    const { user, onSave } = renderDialog();
    const field = screen.getByRole('textbox', { name: 'New tag' });
    await user.type(field, 'aprs');
    await user.click(screen.getByRole('button', { name: 'Add tag' }));
    expect(field).toHaveValue('');
    await user.type(field, 'iss{Enter}');
    expect(screen.getByRole('button', { name: 'Remove tag iss' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ tags: ['packet', 'aprs', 'iss'] }));
  });
});

describe('BookmarkRow colour dot', () => {
  it('should paint a hex colour as itself and a token as its theme variable', async () => {
    const { BookmarkRow } = await import('./BookmarksList');
    const { container } = renderWithDevice(
      <ul>
        <BookmarkRow bookmark={{ ...bookmark, id: 'h', colour: '#d2691e' }} tuned={false} onTune={() => {}} onEdit={() => {}} />
        <BookmarkRow bookmark={{ ...bookmark, id: 't', colour: 'info' }} tuned={false} onTune={() => {}} onEdit={() => {}} />
      </ul>,
      { wrapper: SdrProvider },
    );
    const dots = container.querySelectorAll('li > span[aria-hidden="true"]');
    expect(dots[0].style.backgroundColor).toBe('rgb(210, 105, 30)');
    expect(dots[1].getAttribute('style')).toContain('var(--color-fg-info)');
  });
});

// The service keeps a valid "#rrggbb" (lower case), still
// takes a token, and turns anything else into 'accent'. The app's JSON
// export carries the hex through a round trip; CSV and SDR# files carry
// no colour at all, so their imports get 'accent' (no nearest-token guess).
describe('SdrService bookmark colour', () => {
  const run = async work => {
    const { default: service } = await import('@/sdr/SdrService');
    const saved = service.bookmarks.map(b => ({ ...b }));
    try {
      await work(service);
    } finally {
      service.bookmarks = saved;
      service.persistBookmarks();
    }
  };

  it('should keep a hex colour, lower-cased, keep a token, and drop anything else to accent', () => run(service => {
    expect(service.addBookmark({ freqHz: 145_000_000, name: 'Hex', colour: '#D2691E' }).colour).toBe('#d2691e');
    expect(service.addBookmark({ freqHz: 145_100_000, name: 'Tok', colour: 'info' }).colour).toBe('info');
    expect(service.addBookmark({ freqHz: 145_200_000, name: 'Bad', colour: '#12' }).colour).toBe('accent');
    expect(service.addBookmark({ freqHz: 145_300_000, name: 'Css', colour: 'red; x' }).colour).toBe('accent');
  }));

  it('should carry a hex colour through a JSON export and import', () => run(async service => {
    const { parseBookmarkFile, serializeBookmarks } = await import('@/sdr/bookmarkImport');
    const text = serializeBookmarks([{ freqHz: 146_000_000, name: 'Round', group: 'G', colour: '#9b59d0' }]);
    const { entries } = parseBookmarkFile(text);
    service.importBookmarks(entries, { policy: 'keep' });
    expect(service.bookmarks.find(b => b.name === 'Round').colour).toBe('#9b59d0');
  }));

  it('should give a CSV import the accent colour (CSV carries none)', () => run(async service => {
    const { parseBookmarkFile } = await import('@/sdr/bookmarkImport');
    const { format, entries } = parseBookmarkFile('name,frequency\nCsvOne,146500000\n');
    expect(format).toBe('csv');
    service.importBookmarks(entries, { policy: 'keep' });
    expect(service.bookmarks.find(b => b.name === 'CsvOne').colour).toBe('accent');
  }));
});
