import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { saveChoice, resetConsentForTests } from '@/consent/consentStore';
import { startAnalytics } from './track';
import TrackedLink from './TrackedLink';

const events = name => (window.dataLayer ?? []).map(a => [...a]).filter(a => a[0] === 'event' && a[1] === name);

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
  window.localStorage.clear(); resetConsentForTests();
  document.head.innerHTML = ''; window.dataLayer = undefined; window.gtag = undefined;
});

const REL = 'sponsored nofollow noopener noreferrer';
const affiliate = () => (
  <TrackedLink event="affiliate_click" params={{ placement: 'gear_page', product_id: '1005001' }}
    href="https://s.click.aliexpress.com/e/_abc?aff=1" target="_blank" rel={REL}>Buy</TrackedLink>
);

it('without consent a click sends nothing', () => {
  render(affiliate());
  fireEvent.click(screen.getByRole('link'));
  expect(window.dataLayer).toBeUndefined();
});

it('an affiliate click sends affiliate_click with our catalogue id, not the URL, and does not touch navigation', () => {
  saveChoice({ analytics: true }); startAnalytics();
  render(affiliate());
  const a = screen.getByRole('link');
  const notPrevented = fireEvent.click(a);
  expect(notPrevented).toBe(true); // default action (navigation) not cancelled
  const [sent] = events('affiliate_click');
  expect(sent[2]).toEqual({ placement: 'gear_page', product_id: '1005001' });
  expect(JSON.stringify(sent)).not.toContain('aliexpress');
  expect(a.getAttribute('rel')).toBe(REL);
  expect(a.getAttribute('href')).toBe('https://s.click.aliexpress.com/e/_abc?aff=1');
  expect(a.getAttribute('target')).toBe('_blank');
});

it('a throwing tracker never blocks the click', () => {
  saveChoice({ analytics: true }); startAnalytics();
  window.gtag = () => { throw new Error('boom'); };
  render(affiliate());
  expect(fireEvent.click(screen.getByRole('link'))).toBe(true);
});

it('internal links send gear_nav_click with the placement only', () => {
  saveChoice({ analytics: true }); startAnalytics();
  render(<TrackedLink internal event="gear_nav_click" params={{ placement: 'guide' }} href="/gear/ats-mini-radio">Gear</TrackedLink>);
  fireEvent.click(screen.getByRole('link'));
  expect(events('gear_nav_click')[0][2]).toEqual({ placement: 'guide' });
});
