import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { getGearContent } from '@/content/gear';
import { renderWithIntl } from '../../../tests/utils/render';
import GearHubView from './views/GearHubView';

// An async server component; the hub's structure is what is under test.
vi.mock('@/components/AffiliateDisclosure/AffiliateDisclosure', () => ({ default: () => null }));

const cardNames = section => within(section).getAllByRole('link').map(a => a.textContent);

describe('GearHubView', () => {
  it.each(['en', 'pl'])('%s: receivers under one heading, everything else under the other, every page once', locale => {
    const { GEAR_ITEMS } = getGearContent(locale);
    renderWithIntl(<GearHubView locale={locale} lang={locale} structuredData={{}} />, { locale });

    const headings = screen.getAllByRole('heading', { level: 2 });
    expect(headings).toHaveLength(2);
    const [receivers, accessories] = headings.map(h => h.closest('section'));
    // Each section is named by its own heading.
    expect(receivers).toHaveAccessibleName(headings[0].textContent);
    expect(accessories).toHaveAccessibleName(headings[1].textContent);

    const receiverTitles = GEAR_ITEMS.filter(item => item.category === 'radio').map(item => item.title);
    const otherTitles = GEAR_ITEMS.filter(item => item.category !== 'radio').map(item => item.title);
    expect(receiverTitles.length).toBeGreaterThan(0);
    expect(otherTitles.length).toBeGreaterThan(0);
    expect(cardNames(receivers)).toEqual(receiverTitles);
    expect(cardNames(accessories)).toEqual(otherTitles);
  });
});
