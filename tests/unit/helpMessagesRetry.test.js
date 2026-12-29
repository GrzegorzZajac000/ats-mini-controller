import { act, render, screen } from '@testing-library/react';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import itGlobal from '@/i18n/messages/it/index.js';
import HelpMessages from '@/shell/HelpMessages/HelpMessages';

// The Italian help chunk as the network sees it: `fail` loads answer like a
// chunk that is gone after a deploy (404), then it loads. A module that
// failed is asked for again on the next import (vitest re-runs the factory,
// as the bundler re-requests a chunk); one that loaded is cached, so this
// case, which ends loaded, has a file of its own.
const chunk = vi.hoisted(() => ({ fail: 0, loads: 0 }));
vi.mock('@/i18n/messages/it/help', async () => {
  chunk.loads += 1;
  if (chunk.fail > 0) {
    chunk.fail -= 1;
    throw new Error('Failed to load chunk /_next/static/chunks/help-it.js');
  }
  return { default: { HelpProbe: { line: 'Testo di aiuto' } } };
});

const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 20); }));

function Page({ children }) {
  return <NextIntlClientProvider locale="it" messages={itGlobal} timeZone="UTC">{children}</NextIntlClientProvider>;
}

function Probe({ id = 'probe' }) {
  return <p data-testid={id}>{useTranslations('HelpProbe')('line')}</p>;
}

describe('HelpMessages: a failed help chunk', () => {
  it('keeps the fallback (no endless wait, no retry loop), and a new mount asks again and renders the help', async () => {
    const errors = vi.spyOn(console, 'error');
    chunk.fail = 1;
    const before = chunk.loads;
    const first = render(
      <Page>
        <HelpMessages fallback={<p>short line a</p>}><Probe id="a" /></HelpMessages>
        <HelpMessages fallback={<p>short line b</p>}><Probe id="b" /></HelpMessages>
      </Page>,
    );
    await settle();
    // Both mounts waited on the one failed request and keep their fallback.
    expect(chunk.loads).toBe(before + 1);
    expect(screen.getByText('short line a')).toBeInTheDocument();
    expect(screen.getByText('short line b')).toBeInTheDocument();
    expect(screen.queryByTestId('a')).toBeNull();
    // No retry while these mounts live.
    await settle();
    expect(chunk.loads).toBe(before + 1);
    first.unmount();
    // A fresh mount (the next failure, a navigation) asks again.
    render(<Page><HelpMessages fallback={<p>short line</p>}><Probe /></HelpMessages></Page>);
    expect(await screen.findByTestId('probe')).toHaveTextContent('Testo di aiuto');
    expect(screen.queryByText('short line')).toBeNull();
    expect(chunk.loads).toBe(before + 2);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
