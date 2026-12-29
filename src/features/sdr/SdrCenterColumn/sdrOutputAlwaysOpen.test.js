/* Contract: on a desktop and a tablet the
 * Output section is open for good: its tabs are a tablist from the first
 * render, "Signals in view" selected, and there is no collapse (no
 * show/hide chevron). Its body is at least 500 px tall and the Signals
 * and Events grids scroll inside it (the stylesheets; the e2e layout spec
 * measures it). The
 * phone's Radio view keeps its collapsed bar (the room under the
 * spectrum goes to the controls). */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MOBILE_QUERY, TABLET_QUERY } from '@/hooks/useMediaQuery';
import { resetMedia, setMedia } from '../../../../tests/setup/browserStubs';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrCenterColumn from './SdrCenterColumn';

const renderColumn = () => renderWithDevice(<SdrCenterColumn />, { wrapper: SdrProvider });

afterEach(() => resetMedia());

describe('the Output section is always open on desktop and tablet', () => {
  for (const [name, media] of [['desktop', {}], ['tablet', { [TABLET_QUERY]: true }]]) {
    it(`${name}: a tablist from the start, Signals selected, no collapse`, () => {
      setMedia(media);
      renderColumn();
      const bar = screen.getByTestId('sdr-output-bar');
      expect(within(bar).getByRole('tab', { name: /^Signals in view/ })).toHaveAttribute('aria-selected', 'true');
      expect(within(bar).getByRole('tabpanel')).toBeInTheDocument();
      expect(within(bar).queryByRole('button', { name: 'Hide output panel' })).toBeNull();
      expect(within(bar).queryByRole('button', { name: 'Show output panel' })).toBeNull();
    });
  }

  it('phone: the collapsed bar stays', () => {
    setMedia({ [MOBILE_QUERY]: true });
    renderColumn();
    expect(within(screen.getByTestId('sdr-output-bar')).getByRole('button', { name: 'Show output panel' })).toBeInTheDocument();
  });

  it('the body is at least 500 px tall; the Signals and Events grids get the room and scroll inside', () => {
    const read = file => readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrCenterColumn', file), 'utf8');
    const rule = (css, sel) => css.slice(css.indexOf(sel), css.indexOf('\n}', css.indexOf(sel)));
    expect(rule(read('SdrCenterColumn.module.scss'), '.output.always > .panel {')).toMatch(/min-height: 500px;/);
    for (const file of ['SignalsTable.module.scss', 'EventsBody.module.scss']) {
      const always = rule(read(file), ':global([data-sdr-output-always]) .scroll {');
      expect(always, file).toMatch(/max-height: 420px;/);
    }
  });
});
