/* Contract: the band plan list's second group, "Airport frequencies
 * in view", the text twin of the spectrum's airport-label strip: the labels
 * the Aviation body publishes that lie in the view, the first six and "Show
 * all" in one list, each row a button that tunes the active VFO in AM
 * (6 kHz and an 8.33 kHz step on an 8.33 kHz channel, 8 kHz and 25 kHz
 * on a 25 kHz one), named with the channel as published and its spacing. */
import { act, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import messagesPl from '@/i18n/messages/pl/index.js';
import messagesPlSdr from '@/i18n/messages/pl/sdr.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { clearAviationLabels, setAviationLabels } from '../stations/aviationLabels';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import BandPlanList, { airChannelMhz } from './BandPlanList';

describe('airChannelMhz', () => {
  it.each([
    [118_100_000, 25, 118.1],
    [132_000_000, 8.33, 132.005],
    [132_008_333, 8.33, 132.01],
    [132_016_667, 8.33, 132.015],
    [132_025_000, 8.33, 132.03],
    [132_033_333, 8.33, 132.035],
    [136_991_667, 8.33, 136.99],
  ])('%i Hz at %s kHz is channel %s', (hz, spacing, mhz) => {
    expect(airChannelMhz(hz, spacing)).toBeCloseTo(mhz, 6);
  });

  it('is null for a literal frequency', () => {
    expect(airChannelMhz(132_020_000, null)).toBeNull();
  });
});

describe('BandPlanList: airport frequencies in view', () => {
  const saved = { settings: { ...sdrService.settings }, view: { ...sdrService.view } };
  afterEach(() => {
    sdrService.settings = { ...saved.settings };
    sdrService.view = { ...saved.view };
    clearAviationLabels();
    vi.restoreAllMocks();
  });
  const view = (centerHz = 119_700_000, widthHz = 3_000_000) => {
    sdrService.settings.bandPlan = false;
    sdrService.view = { centerHz, widthHz };
  };
  const renderList = () => renderWithDevice(<BandPlanList />, { wrapper: SdrProvider });
  const LABELS = [
    { freqHz: 118_300_000, text: 'EPWA TWR', spacing: 25 },
    { freqHz: 119_808_333, text: 'EPWA APP', spacing: 8.33 },
    { freqHz: 120_000_000, text: 'EPWA ATIS', spacing: 25 },
    { freqHz: 120_500_000, text: 'EPMO TWR', spacing: 25 },
    { freqHz: 120_525_000, text: 'EPMO GND', spacing: 25 },
    { freqHz: 120_700_000, text: 'EPWA DEL', spacing: 25 },
    { freqHz: 121_020_000, text: 'EPXX CTAF', spacing: null },
    { freqHz: 125_000_000, text: 'FAR AWAY', spacing: 25 },
  ];

  it('shows nothing while the Aviation body publishes no label', () => {
    view();
    renderList();
    expect(screen.queryByRole('heading', { name: 'Airport frequencies in view' })).toBeNull();
  });

  it('lists the labels in view, first six, then all in the same list; tells when none is in view', async () => {
    view();
    const { user } = renderList();
    act(() => setAviationLabels(LABELS));
    expect(screen.getByRole('heading', { name: 'Airport frequencies in view' })).toBeInTheDocument();
    const rows = () => screen.getAllByRole('button').filter(b => b.hasAttribute('data-air-row'));
    expect(rows()).toHaveLength(6);
    expect(rows()[0]).toHaveAccessibleName('EPWA TWR · 118.300 MHz, 25 kHz spacing');
    expect(rows()[1]).toHaveAccessibleName('EPWA APP · 119.810 MHz, 8.33 kHz spacing');
    const toggle = screen.getByRole('button', { name: 'Show all 7 airport frequencies' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(rows()).toHaveLength(7);
    expect(rows()[6]).toHaveAccessibleName('EPXX CTAF · 121.020 MHz, off the channel grid');
    // One list: the rows are its items.
    const list = document.getElementById(toggle.getAttribute('aria-controls'));
    expect(within(list).getAllByRole('listitem')).toHaveLength(7);
    // Away from them: said in words.
    act(() => { sdrService.view = { centerHz: 440_000_000, widthHz: 2_400_000 }; eventBus.emit('sdrSettings', sdrService.snapshotSettings()); });
    expect(screen.getByText('No airport frequency in view.')).toBeInTheDocument();
  });

  it('a row tunes the active VFO in AM with the channel’s width and step', async () => {
    view();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const setMode = vi.spyOn(sdrService, 'setVfoMode').mockImplementation(() => {});
    const setStep = vi.spyOn(sdrService, 'setVfoStep').mockImplementation(() => {});
    const started = vi.fn();
    eventBus.on('radio:tuneStarted', started);
    try {
      const { user } = renderList();
      act(() => setAviationLabels(LABELS));
      await user.click(screen.getByRole('button', { name: /^EPWA APP/ }));
      const id = sdrService.activeVfoId;
      expect(tune).toHaveBeenCalledWith(id, 119_808_333);
      await vi.waitFor(() => expect(setMode).toHaveBeenCalledWith(id, 'am', 6000));
      expect(setStep).toHaveBeenCalledWith(id, 8330);
      expect(started).toHaveBeenCalledWith({ freqHz: 119_808_333 });
    } finally {
      eventBus.off('radio:tuneStarted', started);
    }
  });

  it('pl: the channel in the page’s decimal sign', async () => {
    view();
    const Polish = ({ children }) => (
      <NextIntlClientProvider locale="pl" messages={{ ...messagesPl, ...messagesPlSdr }} timeZone="UTC">
        <SdrProvider>{children}</SdrProvider>
      </NextIntlClientProvider>
    );
    renderWithDevice(<BandPlanList />, { wrapper: Polish });
    act(() => setAviationLabels(LABELS));
    expect(screen.getAllByRole('button').find(b => b.hasAttribute('data-air-row'))).toHaveTextContent('EPWA TWR · 118,300 MHz');
  });

  it('a refused tune says so through the guard, and nothing is left unhandled', async () => {
    view();
    vi.spyOn(sdrService, 'tune').mockRejectedValue(new Error('refused'));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const { user, control } = renderList();
      act(() => setAviationLabels(LABELS));
      await user.click(screen.getByRole('button', { name: /^EPWA APP/ }));
      await vi.waitFor(() => expect(control.toast.showToast).toHaveBeenCalled());
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('focus on "Show all" when the list shrinks to six or fewer goes to the heading, not <body>', async () => {
    view();
    renderList();
    act(() => setAviationLabels(LABELS));
    const toggle = screen.getByRole('button', { name: 'Show all 7 airport frequencies' });
    act(() => toggle.focus());
    act(() => setAviationLabels(LABELS.slice(0, 3)));
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Airport frequencies in view' })).toHaveFocus();
  });
});
