import { act, render, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { PanelsProvider } from '@/features/controller/panels/PanelsContext';
import useOverlayState from '@/hooks/overlays/useOverlayState';
import { saveChoice, resetConsentForTests } from '@/consent/consentStore';
import { startAnalytics } from './track';

vi.mock('next-intl/server', () => ({ getTranslations: async () => (key) => key }));

const sent = () => (window.dataLayer ?? []).map(a => [...a]).filter(a => a[0] === 'event');
const features = () => sent().filter(a => a[1] === 'feature_use').map(a => a[2].feature);

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
  window.localStorage.clear(); resetConsentForTests();
  document.head.innerHTML = ''; window.dataLayer = undefined; window.gtag = undefined;
});
const consent = () => { saveChoice({ analytics: true }); startAnalytics(); };

it('overlays report the feature whichever way they were opened', () => {
  consent();
  renderHook(() => useOverlayState({ connected: true, showToast: vi.fn(), withWelcome: false }));
  act(() => {
    eventBus.emit('scanner:open', { tab: 'spectrum' });
    eventBus.emit('seek:open'); eventBus.emit('decoder:open');
    eventBus.emit('gallery:open'); eventBus.emit('cockpit:open'); eventBus.emit('themeEditor:open');
  });
  expect(features()).toEqual(['scanner', 'seek', 'decoder', 'gallery', 'cockpit', 'theme_editor']);
});

it('opening a side panel reports it once, closing and re-selecting the open one does not', () => {
  consent();
  render(<PanelsProvider>{null}</PanelsProvider>);
  act(() => { eventBus.emit('panel:open', 'terminal'); eventBus.emit('panel:open', 'terminal'); eventBus.emit('panel:open', 'audio'); });
  expect(features()).toEqual(['terminal', 'audio']);
});

it('nothing is sent for features without consent', () => {
  renderHook(() => useOverlayState({ connected: true, showToast: vi.fn(), withWelcome: false }));
  act(() => { eventBus.emit('gallery:open'); });
  expect(window.dataLayer).toBeUndefined();
});

it('ProductCard sends the placement and the catalogue id, not the URL', async () => {
  consent();
  const { default: ProductCard } = await import('@/components/ProductCard/ProductCard');
  const product = { productId: '1005001234', sourceUrl: 'https://aliexpress.com/item/1005001234.html', label: 'X', description: 'd' };
  const { container } = render(await ProductCard({ product, snapshot: null, placement: 'gear_page' }));
  const links = container.querySelectorAll('a[rel~="sponsored"]');
  expect(links).toHaveLength(2);
  links.forEach(a => { a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
  const clicks = sent().filter(a => a[1] === 'affiliate_click');
  expect(clicks).toHaveLength(2);
  for (const c of clicks) expect(c[2]).toEqual({ placement: 'gear_page', product_id: '1005001234' });
  expect(JSON.stringify(clicks)).not.toContain('aliexpress');
  links.forEach(a => expect(a.getAttribute('rel')).toBe('sponsored nofollow noopener noreferrer'));
});

// --- memory, always on screen on a wide window ---------------------------
vi.mock('@/hooks/useEibi', () => ({
  default: () => ({ stations: [], meta: null, refreshing: false, refreshPhase: null, refreshPct: 0, error: null, refresh: () => {} }),
}));

it('memory is reported on the first real action in the always-visible list, once', async () => {
  consent();
  const { makeDeviceControl, renderWithDevice } = await import('../../tests/utils/contexts');
  const { screen } = await import('@testing-library/react');
  const { default: MemoryStationsSidebar } = await import('@/features/controller/MemoryStationsSidebar/MemoryStationsSidebar');
  const slots = [{ slotNumber: 1, band: 'VHF', frequency: 145500000, mode: 'FM' }, { slotNumber: 2, band: 'MW1', frequency: 999000, mode: 'AM' }];
  const control = makeDeviceControl({ serial: { connected: true }, memory: { memorySlots: slots } });
  const { user } = renderWithDevice(<MemoryStationsSidebar />, { control });
  expect(features()).not.toContain('memory'); // merely on screen is not use
  await user.click(screen.getByRole('button', { name: 'Edit slot 2' }));
  await user.click(screen.getByRole('button', { name: 'Edit slot 1' }));
  expect(features().filter(f => f === 'memory')).toHaveLength(1);
});

it('the gear cards on Resources report gear_nav_click with their placement', async () => {
  consent();
  const { renderWithIntl } = await import('../../tests/utils/render');
  const { screen } = await import('@testing-library/react');
  const { default: GearTeaserCard } = await import('@/features/content/GearTeaserCard/GearTeaserCard');
  const { user } = renderWithIntl(<GearTeaserCard />);
  const links = screen.getAllByRole('link');
  await user.click(links[0]);
  await user.click(links.at(-1));
  const nav = sent().filter(a => a[1] === 'gear_nav_click').map(a => a[2]);
  expect(nav).toEqual([{ placement: 'resources' }, { placement: 'resources' }]);
});
