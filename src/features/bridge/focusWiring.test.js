import { describe, expect, it } from 'vitest';
import RadioToolsMenu from '@/features/controller/StatusBar/RadioToolsMenu';
import { PanelsProvider } from '@/features/controller/panels/PanelsContext';
import AppHeader from '@/shell/AppHeader/AppHeader';
import SearchButton from '@/shell/SearchButton/SearchButton';
import { makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../tests/utils/contexts';
import { renderWithIntl } from '../../../tests/utils/render';
import { STABLE_TARGETS, firstVisible } from './focusReturn';

// BridgeHost sends focus to these hooks when what had it is gone; removing
// one from its component must fail here, not silently drop focus to <body>.
describe('focus-return targets', () => {
  it('the site header carries the brand link and the search buttons', () => {
    const { container } = renderWithIntl(<AppHeader />);
    expect(container.querySelector('a[data-bridge-return="header"]')).not.toBeNull();
    expect(container.querySelectorAll('button[data-bridge-return="search"]').length).toBeGreaterThan(0);
  });

  it('the search button, compact or not, is a target', () => {
    const { container } = renderWithIntl(<><SearchButton /><SearchButton compact /></>);
    expect(container.querySelectorAll('[data-bridge-return="search"]')).toHaveLength(2);
  });

  it('Radio tools wraps its button in the menu target', () => {
    const { container } = renderWithDevice(<PanelsProvider><RadioToolsMenu /></PanelsProvider>, { status: makeDeviceStatus(), control: makeDeviceControl() });
    expect(container.querySelector('[data-bridge-return="menu"] button')).not.toBeNull();
  });

  it('the candidates are tried menu, search, brand', () => {
    expect(STABLE_TARGETS.map(s => s.match(/"(\w+)"/)[1])).toEqual(['menu', 'search', 'header']);
    expect(firstVisible([])).toBeNull();
  });
});
