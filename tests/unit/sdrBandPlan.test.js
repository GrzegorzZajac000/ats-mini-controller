/* Contract: the band plan is data plus keys; every key has a message in all
 * four locales, the list under "Signals in view" is the text twin of the
 * aria-hidden strip, and both (and the grid's Band cell) speak the page's
 * language. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it } from 'vitest';
import messagesPl from '@/i18n/messages/pl/index.js';
import messagesPlSdr from '@/i18n/messages/pl/sdr.js';
import { BAND_PLANS, segmentAt, segmentsInView } from '@/sdr/bandplan';
import sdrService from '@/sdr/SdrService';
import BandPlanList from '../../src/features/sdr/SdrCenterColumn/BandPlanList';
import { SdrProvider } from '../../src/features/sdr/SdrProvider/SdrProvider';
import { renderWithDevice } from '../utils/contexts';

const LOCALES = ['en', 'pl', 'de', 'it'];
const load = locale => JSON.parse(readFileSync(path.join(process.cwd(), 'src/i18n/messages', locale, 'SdrBandPlan.json'), 'utf8'));

describe('band plan data', () => {
  it('every segment has a key, and every key and detailKey has a message in all four locales', () => {
    for (const locale of LOCALES) {
      const msg = load(locale);
      for (const [region, segments] of Object.entries(BAND_PLANS)) {
        for (const s of segments) {
          expect(msg.labels[s.key], `${locale} ${region} ${s.key}`).toBeTruthy();
          if (s.detailKey) {
            const template = msg.details[s.detailKey];
            expect(template, `${locale} ${region} ${s.detailKey}`).toBeTruthy();
            // The template carries every parameter the segment supplies.
            for (const name of Object.keys(s.detailParams ?? {})) expect(template, `${locale} ${s.detailKey}`).toContain(`{${name}}`);
          }
        }
      }
    }
  });

  it('keeps the English fallbacks and the lookup shapes', () => {
    const s = segmentAt('region1', 145500000);
    expect(s).toMatchObject({ key: 'fmSimplex', label: 'FM simplex', detailKey: 'callingAt', detailParams: { f: '145.500' }, detail: 'Calling 145.500' });
    expect(segmentsInView('region1', 145200000, 145800000).length).toBeGreaterThan(2);
  });
});

function setBandPlan({ on = true, centerHz = 145500000, widthHz = 2000000, region = 'region1' } = {}) {
  sdrService.settings.bandPlan = on;
  sdrService.settings.region = region;
  sdrService.view = { centerHz, widthHz };
}

describe('BandPlanList', () => {
  const saved = { settings: { ...sdrService.settings }, view: { ...sdrService.view } };
  afterEach(() => {
    sdrService.settings = { ...saved.settings };
    sdrService.view = { ...saved.view };
  });
  const renderList = () => renderWithDevice(<BandPlanList />, { wrapper: SdrProvider });

  it('lists the first six segments in view, in frequency order, with details', () => {
    setBandPlan();
    renderList();
    const expected = segmentsInView('region1', 144500000, 146500000);
    expect(expected.length).toBeGreaterThan(6);
    const items = within(screen.getByRole('list')).getAllByRole('listitem').map(li => li.textContent);
    expect(items).toHaveLength(6);
    expect(items[0]).toMatch(/ MHz · /);
    expect(screen.getByRole('heading', { name: 'Band plan in view' })).toBeInTheDocument();
    const froms = items.map(text => Number(text.split('–')[0]));
    expect(froms).toEqual([...froms].sort((a, b) => a - b));
  });

  it('one toggle shows all segments in the same list, exactly those the strip draws', async () => {
    setBandPlan();
    const { user } = renderList();
    const expected = segmentsInView('region1', 144500000, 146500000);
    const trigger = screen.getByRole('button', { name: `Show all ${expected.length} segments` });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveAttribute('aria-controls', screen.getByRole('list').id);
    // Not live: nothing here is announced when the view changes.
    expect(document.querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull();
    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('list')).toHaveLength(1);
    const items = screen.getAllByRole('listitem').map(li => li.textContent);
    expect(items).toHaveLength(expected.length);
    expect(items).toContain('145.206–145.5625 MHz · FM simplex · Calling 145.500');
    const froms = items.map(text => Number(text.split('–')[0]));
    expect(froms).toEqual([...froms].sort((a, b) => a - b));
  });

  it('a view with six segments or fewer has no toggle', () => {
    setBandPlan({ centerHz: 145500000, widthHz: 20000 });
    renderList();
    expect(segmentsInView('region1', 145490000, 145510000).length).toBeLessThanOrEqual(6);
    expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
  });

  it('follows the region', async () => {
    setBandPlan({ region: 'region2' });
    const { user } = renderList();
    const more = screen.queryByRole('button', { name: /Show all/ });
    if (more) await user.click(more);
    expect(screen.getAllByRole('listitem').map(li => li.textContent)).toContain('145.2–145.5 MHz · Repeater outputs · FM');
  });

  it('when a recentre leaves six or fewer segments under the focused toggle, focus goes to the heading', async () => {
    setBandPlan();
    const { user } = renderList();
    const toggle = screen.getByRole('button', { name: /^Show all \d+ segments$/ });
    await user.click(toggle);
    expect(toggle).toHaveFocus();
    act(() => {
      sdrService.view = { centerHz: 145500000, widthHz: 20000 };
      sdrService.setViewCenter(145500000);
    });
    expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
    const heading = screen.getByRole('heading', { name: 'Band plan in view' });
    expect(heading).toHaveAttribute('tabindex', '-1');
    expect(heading).toHaveFocus();
  });

  it('says so when the band plan is off, and when no segment is in view', () => {
    setBandPlan({ on: false });
    const { unmount } = renderList();
    expect(screen.getByText('The band plan is off (Display → Band plan).')).toBeInTheDocument();
    expect(screen.queryByRole('list')).toBeNull();
    unmount();
    setBandPlan({ centerHz: 98000000, widthHz: 2000000 });
    renderList();
    expect(screen.getByText('No band plan segment in view.')).toBeInTheDocument();
  });

  it('reads Polish labels in the Polish page', async () => {
    setBandPlan();
    const messages = { ...messagesPl, ...messagesPlSdr };
    render(
      <NextIntlClientProvider locale="pl" messages={messages} timeZone="UTC">
        <SdrProvider><BandPlanList /></SdrProvider>
      </NextIntlClientProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: /^Pokaż wszystkie segmenty/ }));
    expect(screen.getAllByRole('listitem').map(li => li.textContent))
      // Polish writes a decimal comma, the detail's MHz too.
      .toContain('145,206–145,5625 MHz · FM simpleks · Wywoławcza 145,500');
    expect(screen.getByRole('heading', { name: 'Plan pasma w widoku' })).toBeInTheDocument();
  });
});
