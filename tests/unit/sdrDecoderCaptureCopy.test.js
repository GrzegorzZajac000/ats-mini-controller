// App code (not a port). The capture tap's words: "Centre the
// capture on 1090 MHz", "Needs 2 MS/s or more", "best at 2.4 MS/s", and
// "Decode here" offering first the entries usual at its frequency.
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import messages from '@/i18n/messages/en/sdr.js';
import { sdrFormatter } from '@/functions/sdrFormat';
import { renderWithIntl } from '../utils/render.js';

const { default: AddDecoderMenu } = await import('@/features/sdr/SdrDecoders/AddDecoderMenu');
const { statusText } = await import('@/features/sdr/SdrDecoders/DecoderCard');

const ADSB = Object.freeze({ id: 'adsb', titleKey: 'adsb', tap: 'capture', needs: { tap: 'capture', rateHz: 2_400_000, minCaptureRateHz: 2_000_000, fixedHz: 1_090_000_000, bwHz: 1_600_000 }, hintHz: [], feedable: { ok: true } });
const ACARS = Object.freeze({ id: 'acars', titleKey: 'acars', tap: 'iq', needs: { tap: 'iq', rateHz: 24_000, bwHz: 20_000 }, hintHz: [131_725_000, 131_525_000], feedable: { ok: true } });
const CW = Object.freeze({ id: 'cw', titleKey: 'cw', tap: 'audio', needs: { tap: 'audio', rateHz: 48_000 }, hintHz: [], feedable: { ok: true } });

// statusText's t: the SdrDecoders namespace, ICU-free placeholders.
const t = (key, values = {}) => key.split('.').reduce((o, k) => o[k], messages.SdrDecoders).replace(/\{(\w+)\}/g, (_, k) => values[k]);
const fmt = sdrFormatter('en');

describe('a capture run\'s status', () => {
  it('outside: where to centre; held for its rate: what it needs; otherwise the status word', () => {
    expect(statusText(t, fmt, { status: 'outside' }, ADSB)).toBe('Centre the capture on 1090.000 MHz');
    expect(statusText(t, fmt, { status: 'unsupported', reason: 'rate' }, ADSB)).toBe('Needs 2 MS/s or more');
    expect(statusText(t, fmt, { status: 'decoding' }, ADSB)).toBe('Decoding');
    // An iq entry outside keeps the general words.
    expect(statusText(t, fmt, { status: 'outside' }, ACARS)).toBe('Outside the capture');
  });
});

describe('Add decoder', () => {
  const open = async props => {
    const user = userEvent.setup();
    renderWithIntl(<AddDecoderMenu activeVfo={{ id: 'A', freqHz: 145_500_000 }} runs={[]} notRunning={false} onStart={() => {}} {...props} />);
    await user.click(screen.getByRole('button', { name: 'Add decoder' }));
    return [...document.querySelectorAll('[data-sdr-decoders-add] li')].map(li => li.textContent);
  };

  it('ADS-B names 1090 MHz and the rate it decodes best at; outside, where to centre', async () => {
    const texts = await open({ items: [CW, { ...ADSB, feedable: { ok: false, reason: 'outside' } }], iqFreqHz: null });
    const adsb = texts.find(x => x.startsWith('ADS-B'));
    expect(adsb).toContain('Reads the capture at 1090.000 MHz · best at 2.4 MS/s');
    expect(adsb).toContain('Centre the capture on 1090.000 MHz');
  });

  it('"Decode here" at 131.725 MHz offers ACARS first and says it is usual there', async () => {
    const texts = await open({ items: [CW, ADSB, ACARS], iqFreqHz: 131_725_000 });
    expect(texts[0]).toMatch(/^ACARS/);
    expect(texts[0]).toContain('Listens at 131.725 MHz · usual at this frequency');
    expect(texts.slice(1).some(x => /usual at this frequency/.test(x))).toBe(false);
  });

  it('near 1090 MHz ADS-B comes first (its fixedHz within half its bandwidth)', async () => {
    const texts = await open({ items: [CW, ACARS, ADSB], iqFreqHz: 1_090_300_000 });
    expect(texts[0]).toMatch(/^ADS-B/);
  });
});
