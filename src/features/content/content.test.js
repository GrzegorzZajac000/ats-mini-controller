import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import readMinutes from '@/functions/readMinutes';
import Breadcrumb from '@/ui/Breadcrumb/Breadcrumb';
import { renderWithIntl } from '../../../tests/utils/render';
import Faq from './Faq/Faq';
import GuidesBrowser from './GuidesBrowser/GuidesBrowser';
import Prose from './Prose/Prose';
import ShowMore from './ShowMore/ShowMore';
import SupportSummary from './SupportSummary/SupportSummary';
import TableOfContents from './TableOfContents/TableOfContents';

afterEach(() => vi.unstubAllGlobals());

describe('Prose', () => {
  it('anchors headings, marks notes, and makes wide tables reachable by keyboard', () => {
    const { container } = renderWithIntl(
      <Prose blocks={[
        { type: 'h2', id: 'setup', text: 'Setup' },
        { type: 'note', text: 'Careful with **power**.' },
        { type: 'table', columns: ['File', 'Address'], rows: [['a.bin', '0x0']] },
        { type: 'p', text: 'See [the site](https://example.com) or [guides](/guides).' },
      ]}
      />,
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Setup' })).toHaveAttribute('id', 'setup');
    expect(screen.getByRole('note')).toHaveTextContent('Careful with power.');
    expect(container.querySelector('table').parentElement).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('columnheader', { name: 'File' })).toHaveAttribute('scope', 'col');
    expect(screen.getByRole('link', { name: /the site.*opens in a new tab/ })).toHaveAttribute('target', '_blank');
    expect(screen.getByRole('link', { name: 'guides' })).not.toHaveAttribute('target');
  });
});

describe('TableOfContents', () => {
  it('marks the section being read with aria-current="location"', async () => {
    document.body.insertAdjacentHTML('beforeend', '<h2 id="a">A</h2><h2 id="b">B</h2>');
    const top = { a: -400, b: 40 };
    for (const id of ['a', 'b']) document.getElementById(id).getBoundingClientRect = () => ({ top: top[id] });
    renderWithIntl(<TableOfContents items={[{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }]} title="On this page" />);
    const nav = screen.getByRole('navigation', { name: 'On this page' });
    await waitFor(() => expect(within(nav).getByRole('link', { name: 'B' })).toHaveAttribute('aria-current', 'location'));
    expect(within(nav).getByRole('link', { name: 'A' })).not.toHaveAttribute('aria-current');
    document.getElementById('a').remove();
    document.getElementById('b').remove();
  });

  it('inline: a disclosure that closes when a section is chosen', async () => {
    const { user } = renderWithIntl(<TableOfContents variant="inline" items={[{ id: 'x', text: 'X' }]} title="On this page" mobileLabel="On this page · 1 section" />);
    const toggle = screen.getByRole('button', { name: 'On this page · 1 section' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    await user.click(screen.getByRole('link', { name: 'X' }));
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('Faq', () => {
  it('is a list of native disclosures, the first open', () => {
    const { container } = renderWithIntl(<Faq items={[{ q: 'Free?', a: 'Yes.' }, { q: 'Transmit?', a: 'No.' }]} />);
    const details = container.querySelectorAll('details');
    expect(details).toHaveLength(2);
    expect(details[0]).toHaveAttribute('open');
    expect(details[1]).not.toHaveAttribute('open');
  });
});

describe('Breadcrumb', () => {
  it('shows a section without a page as text, and the current page last', () => {
    renderWithIntl(<Breadcrumb items={[{ label: 'Home', href: '/' }, { label: 'Learn' }, { label: 'Guides' }]} />);
    const nav = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(within(nav).getAllByRole('link').map(a => a.textContent)).toEqual(['Home']);
    expect(within(nav).getByText('Guides')).toHaveAttribute('aria-current', 'page');
  });
});

describe('ShowMore', () => {
  it('keeps every item in the page, hides the rest until opened', async () => {
    const { user } = renderWithIntl(
      <ShowMore initial={2} showAllLabel="Show all 3" showFewerLabel="Show fewer">
        <li key="1">One</li><li key="2">Two</li><li key="3">Three</li>
      </ShowMore>,
    );
    expect(screen.getByText('Three')).not.toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Show all 3' }));
    expect(screen.getByText('Three')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Show fewer' })).toHaveAttribute('aria-expanded', 'true');
  });
});

describe('GuidesBrowser', () => {
  const sections = ['connection', 'tuning', 'signal', 'finding', 'memory'].map(id => ({ id, title: `Topic ${id}` }));
  const articles = [
    ...['a', 'b', 'c', 'd'].map(s => ({ slug: `tuning-${s}`, title: `Tuning ${s}`, summary: 'steps', section: 'tuning', topicLabel: 'Topic tuning', minutes: 3 })),
    { slug: 'usb', title: 'Connecting over USB', summary: 'cables', section: 'connection', topicLabel: 'Topic connection', minutes: 5 },
    { slug: 'bw', title: 'Bandwidth', summary: 'filters', section: 'signal', topicLabel: 'Topic signal', minutes: 2 },
    { slug: 'eibi', title: 'EiBi schedules', summary: 'Amazônia on air', section: 'finding', topicLabel: 'Topic finding', minutes: 4 },
  ];

  it('features three topics, lists the rest, and a topic shows all its guides', async () => {
    const { user } = renderWithIntl(<GuidesBrowser sections={sections} articles={articles} />);
    expect(screen.getByRole('heading', { name: 'Topic tuning' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /^Tuning / })).toHaveLength(3);
    const more = screen.getByRole('region', { name: 'More topics' });
    await user.click(within(more).getByRole('button', { name: /Topic finding · 1 guide/ }));
    expect(screen.getByRole('radio', { name: 'Topic finding' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('link', { name: 'EiBi schedules' })).toBeInTheDocument();
    await user.click(within(screen.getByRole('radiogroup', { name: 'Topic' })).getByRole('radio', { name: /All/ }));
    await user.click(screen.getByRole('button', { name: 'All 4 guides' }));
    expect(screen.getAllByRole('link', { name: /^Tuning / })).toHaveLength(4);
  });

  it('a device filter narrows the guides and the topics, and the cards carry their tags', async () => {
    const tagged = [
      { slug: 'usb', title: 'Connecting over USB', summary: 'cables', section: 'connection', topicLabel: 'Topic connection', minutes: 5, devices: ['ats-mini'] },
      { slug: 'sdr', title: 'RTL-SDR first steps', summary: 'drivers', section: 'tuning', topicLabel: 'Topic tuning', minutes: 4, devices: ['rtl-sdr'] },
      { slug: 'eibi', title: 'EiBi schedules', summary: 'shortwave', section: 'finding', topicLabel: 'Topic finding', minutes: 4, devices: ['ats-mini', 'rtl-sdr'] },
    ];
    const { user } = renderWithIntl(<GuidesBrowser sections={sections} articles={tagged} />);
    const deviceGroup = screen.getByRole('radiogroup', { name: 'Device' });
    expect(within(deviceGroup).getByRole('radio', { name: /All devices/ })).toHaveAttribute('aria-checked', 'true');
    const eibiCard = screen.getByRole('link', { name: 'EiBi schedules' }).closest('li');
    expect(within(within(eibiCard).getByRole('list', { name: 'Devices' })).getAllByRole('listitem').map(li => li.textContent)).toEqual(['ATS Mini', 'RTL-SDR']);

    await user.click(within(screen.getByRole('radiogroup', { name: 'Topic' })).getByRole('radio', { name: 'Topic connection' }));
    await user.click(within(deviceGroup).getByRole('radio', { name: /RTL-SDR/ }));
    // The chosen topic has no RTL-SDR guide, so the hub falls back to all topics.
    expect(within(screen.getByRole('radiogroup', { name: 'Topic' })).getByRole('radio', { name: /All/ })).toHaveAttribute('aria-checked', 'true');
    expect(within(screen.getByRole('radiogroup', { name: 'Topic' })).queryByRole('radio', { name: 'Topic connection' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('link').map(a => a.textContent).sort()).toEqual(['EiBi schedules', 'RTL-SDR first steps']);
    expect(screen.getByRole('status')).toHaveTextContent('2 guides shown');

    await user.click(within(deviceGroup).getByRole('radio', { name: /ATS Mini/ }));
    expect(screen.getAllByRole('link').map(a => a.textContent).sort()).toEqual(['Connecting over USB', 'EiBi schedules']);
  });

  it('search matches titles and summaries without accents and says how many', async () => {
    const { user } = renderWithIntl(<GuidesBrowser sections={sections} articles={articles} />);
    await user.type(screen.getByRole('searchbox', { name: 'Search the guides' }), 'amazonia');
    expect(screen.getAllByRole('link').map(a => a.textContent)).toEqual(['EiBi schedules']);
    expect(screen.getByRole('status')).toHaveTextContent('1 guide shown');
    await user.clear(screen.getByRole('searchbox'));
    await user.type(screen.getByRole('searchbox'), 'zzz');
    expect(screen.getByText('No guide matches “zzz”.')).toBeInTheDocument();
  });
});

describe('SupportSummary', () => {
  const answer = body => vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => body })));

  it('loading is busy and says so; data shows the total, count, a bar chart and the payments', async () => {
    const today = new Date().toISOString().slice(0, 10);
    answer({ windowDays: 30, count: 2, totals: [{ currency: 'USD', amountCents: 800 }], payments: [{ date: today, amountCents: 500, currency: 'USD' }, { date: today, amountCents: 300, currency: 'USD' }] });
    renderWithIntl(<SupportSummary />);
    const card = screen.getByRole('region', { name: 'Last 30 days' });
    expect(card).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Loading the support summary');
    await waitFor(() => expect(card).toHaveAttribute('aria-busy', 'false'));
    expect(within(card).getByText('$8')).toBeInTheDocument();
    expect(within(card).getByRole('img', { name: 'Support per day over the last 30 days' })).toBeInTheDocument();
    expect(within(card).getAllByRole('listitem')).toHaveLength(2);
  });

  it('empty shows zeros and the coffee button; a failure says so in the status line', async () => {
    answer({ windowDays: 30, count: 0, totals: [], payments: [] });
    const { unmount } = renderWithIntl(<SupportSummary />);
    expect(await screen.findByText(/No support in the last 30 days yet/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Buy me a coffee' })).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    unmount();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503 })));
    renderWithIntl(<SupportSummary />);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('unavailable right now'));
  });
});

describe('readMinutes', () => {
  it('counts words across block types at ~200 a minute, at least one', () => {
    expect(readMinutes([{ type: 'p', text: 'word '.repeat(450) }, { type: 'ul', items: ['a b', 'c'] }])).toBe(2);
    expect(readMinutes([])).toBe(1);
  });
});

describe('search from a missing page', () => {
  it('the 404 search button opens the palette', async () => {
    const { default: SearchSiteButton } = await import('./StatusPage/SearchSiteButton');
    const open = vi.fn();
    eventBus.on('search:open', open);
    renderWithIntl(<SearchSiteButton label="Search the site" />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Search the site' })));
    expect(open).toHaveBeenCalled();
  });
});

describe('NotFoundView', () => {
  it('says what happened, offers three ways on and four popular pages; the radio display stays out of the way', async () => {
    const { default: NotFoundView } = await import('@/features/content/views/NotFoundView');
    const { container } = renderWithIntl(<NotFoundView />);
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the controller' })).toHaveAttribute('href', '/en');
    expect(screen.getByRole('link', { name: 'Browse the guides' })).toHaveAttribute('href', '/en/guides');
    expect(screen.getByRole('button', { name: 'Search the site' })).toHaveAttribute('aria-haspopup', 'dialog');
    const popular = screen.getByRole('navigation', { name: 'Popular pages' });
    expect(within(popular).getAllByRole('link').map(a => a.getAttribute('href'))).toEqual(['/en/guides/connecting-usb-bluetooth', '/en/firmware', '/en/resources', '/en/about']);
    const display = container.querySelector('[aria-hidden="true"]');
    expect(display).toHaveTextContent('404.000kHz');
  });
});
