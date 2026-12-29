import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetSponsorsAccess } from '@/hooks/useSponsorsAccess';
import { renderWithIntl } from '../../../tests/utils/render';
import { resetSponsorCardDismissed, SPONSOR_CARD_KEY } from '../sponsorCardStore';
import SponsorCard from './SponsorCard';

// The access probe answers when the test says so.
function probe() {
  let answer;
  vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { answer = ok => resolve({ ok }); })));
  return ok => answer(ok);
}
const allow = ok => vi.stubGlobal('fetch', vi.fn(async () => ({ ok })));

afterEach(() => {
  resetSponsorsAccess();
  resetSponsorCardDismissed();
  document.documentElement.removeAttribute('data-sponsor-card');
});

describe('SponsorCard', () => {
  it('appears where the sponsor pages are available, with the coffee link and why', async () => {
    const answer = probe();
    renderWithIntl(<SponsorCard />);
    expect(screen.queryByRole('region')).toBeNull();
    answer(true);
    const card = await screen.findByRole('region', { name: 'Enjoying ATS Mini Controller?' });
    expect(card).toHaveTextContent('Free, no accounts, analytics only with your consent.');
    expect(screen.getByRole('link', { name: /Buy me a coffee.*opens in a new tab/ })).toHaveAttribute('target', '_blank');
    expect(screen.getByRole('link', { name: 'Why support?' })).toHaveAttribute('href', expect.stringMatching(/\/sponsors$/));
  });

  it('never appears where they are not', async () => {
    const answer = probe();
    const { container } = renderWithIntl(<SponsorCard reserve />);
    answer(false);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('`reserve` keeps the box, invisible and out of reach, until the probe answers', async () => {
    const answer = probe();
    const { container } = renderWithIntl(<SponsorCard reserve />);
    const box = container.querySelector('[data-sponsor-card]');
    expect(box).toHaveAttribute('inert');
    expect(box).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    answer(true);
    await screen.findByRole('region', { name: 'Enjoying ATS Mini Controller?' });
    expect(box).not.toHaveAttribute('inert');
  });

  it('Hide: gone here and next time, and focus moves on instead of dropping to the page', async () => {
    allow(true);
    const { user } = renderWithIntl(<><SponsorCard /><button type="button">Next thing</button></>);
    await user.click(await screen.findByRole('button', { name: 'Hide this card' }));
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.getByRole('button', { name: 'Next thing' })).toHaveFocus();
    expect(localStorage.getItem(SPONSOR_CARD_KEY)).toBe('1');
    expect(document.documentElement).toHaveAttribute('data-sponsor-card', 'dismissed');
  });

  it('stays hidden for a visitor who hid it before', () => {
    localStorage.setItem(SPONSOR_CARD_KEY, '1');
    allow(true);
    const { container } = renderWithIntl(<SponsorCard reserve />);
    expect(container).toBeEmptyDOMElement();
  });

  it('Hide holds for the page even when storage is blocked', async () => {
    allow(true);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError'); });
    const { user } = renderWithIntl(<SponsorCard />);
    await user.click(await screen.findByRole('button', { name: 'Hide this card' }));
    expect(screen.queryByRole('region')).toBeNull();
  });
});
