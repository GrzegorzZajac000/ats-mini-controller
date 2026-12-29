import { act, render, screen } from '@testing-library/react';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import itGlobal from '@/i18n/messages/it/index.js';
import itSdrStatus from '@/i18n/messages/it/SdrStatus.json';
import SdrMessages from '@/features/sdr/SdrMessages/SdrMessages';
import SdrLoadError from '@/features/sdr/SdrMessages/SdrLoadError';

// The retry after a failed SDR messages chunk, in a file of its own: it ends
// with the chunk loaded, and vitest keeps a loaded mock for the rest of the
// file, so beside the failure cases (sdrMessagesFailure.test.js) it took
// their failure away in some orders (--sequence.shuffle).
//
// The Italian SDR messages chunk as the network sees it: `fail` loads answer
// like a chunk that is gone after a deploy (404), then it loads. A module
// that failed is asked for again on the next import (vitest re-runs the
// factory, as the bundler re-requests a chunk); one that loaded is cached.
const chunk = vi.hoisted(() => ({ fail: 0, loads: 0 }));
vi.mock('@/i18n/messages/it/sdr', async () => {
  chunk.loads += 1;
  if (chunk.fail > 0) {
    chunk.fail -= 1;
    throw new Error('Failed to load chunk /_next/static/chunks/sdr-it.js');
  }
  return vi.importActual('@/i18n/messages/it/sdr');
});

const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 20); }));

function Page({ children }) {
  return <NextIntlClientProvider locale="it" messages={itGlobal} timeZone="UTC">{children}</NextIntlClientProvider>;
}

function Probe() {
  return <p data-testid="probe">{useTranslations('SdrStatus')('tools.label')}</p>;
}

describe('SdrMessages: a new mount after a failed chunk asks again', () => {
  it('shows an alert with a Reload button instead of a wait that never ends, and a new mount tries again', async () => {
    chunk.fail = 1;
    const before = chunk.loads;
    const first = render(<Page><SdrMessages fallback={<p>waiting</p>} error={<SdrLoadError />}><Probe /></SdrMessages></Page>);
    expect(screen.getByText('waiting')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent(itGlobal.Controller.sdrLoadFailed);
    expect(screen.getByRole('button', { name: itGlobal.Controller.sdrReload })).toBeEnabled();
    expect(screen.queryByText('waiting')).toBeNull();
    expect(screen.queryByTestId('probe')).toBeNull();
    // No retry loop while this mount lives.
    await settle();
    expect(chunk.loads).toBe(before + 1);
    first.unmount();
    // A fresh mount (navigation back, the language switch) asks again.
    render(<Page><SdrMessages fallback={<p>waiting</p>} error={<SdrLoadError />}><Probe /></SdrMessages></Page>);
    expect(await screen.findByTestId('probe')).toHaveTextContent(itSdrStatus.tools.label);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(chunk.loads).toBe(before + 2);
  });
});
