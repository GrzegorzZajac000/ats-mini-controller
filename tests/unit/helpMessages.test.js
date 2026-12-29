import { act, render, screen } from '@testing-library/react';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import enGlobal from '@/i18n/messages/en/index.js';
import plGlobal from '@/i18n/messages/pl/index.js';
import deGlobal from '@/i18n/messages/de/index.js';
import itGlobal from '@/i18n/messages/it/index.js';
import itHelp from '@/i18n/messages/it/help.js';
import HelpMessages, { resetHelpMessagesCache } from '@/shell/HelpMessages/HelpMessages';

// en/pl/de stand in with one probe namespace each (a vitest factory runs once
// per load; a loaded module stays cached for the file). Italian stays real:
// the generated help.js, which must still let the page's own messages through. The failed-chunk retry has a file of its
// own (helpMessagesRetry.test.js): it ends with its chunk loaded.
const chunk = vi.hoisted(() => {
  const gate = {};
  gate.promise = new Promise(resolve => { gate.open = resolve; });
  return { loads: { en: 0, pl: 0, de: 0 }, gate };
});
vi.mock('@/i18n/messages/en/help', () => {
  chunk.loads.en += 1;
  return { default: { HelpProbe: { line: 'Help text in English' } } };
});
vi.mock('@/i18n/messages/pl/help', () => {
  chunk.loads.pl += 1;
  return { default: { HelpProbe: { line: 'Tekst pomocy po polsku' } } };
});
// German waits until the test opens the gate, so two mounts can ask while
// the first request is still out.
vi.mock('@/i18n/messages/de/help', async () => {
  chunk.loads.de += 1;
  await chunk.gate.promise;
  return { default: { HelpProbe: { line: 'Hilfetext auf Deutsch' } } };
});

const GLOBAL = { en: enGlobal, pl: plGlobal, de: deGlobal, it: itGlobal };
const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 20); }));

function Page({ locale, children }) {
  return (
    <NextIntlClientProvider locale={locale} messages={GLOBAL[locale]} timeZone="UTC">
      {children}
    </NextIntlClientProvider>
  );
}

// Reads a Help key and a page (index.js) key: the merge must keep both.
function Probe({ id = 'probe' }) {
  const help = useTranslations('HelpProbe');
  const shell = useTranslations('AppShell.device');
  return <p data-testid={id}>{`${help('line')} | ${shell('rtlSdr')}`}</p>;
}

function PageProbe() {
  return <p data-testid="page-probe">{useTranslations('AppShell.device')('rtlSdr')}</p>;
}

describe('HelpMessages', () => {
  beforeEach(() => {
    resetHelpMessagesCache();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the fallback until the help namespaces load, then the children with both Help and page keys', async () => {
    const errors = vi.spyOn(console, 'error');
    render(<Page locale="en"><HelpMessages fallback={<p>short global line</p>}><Probe /></HelpMessages></Page>);
    expect(screen.getByText('short global line')).toBeInTheDocument();
    expect(screen.queryByTestId('probe')).toBeNull();
    expect(await screen.findByTestId('probe')).toHaveTextContent(`Help text in English | ${enGlobal.AppShell.device.rtlSdr}`);
    expect(screen.queryByText('short global line')).toBeNull();
    expect(errors).not.toHaveBeenCalled();
  });

  it('renders nothing while loading when no fallback is given', async () => {
    const { container } = render(<Page locale="en"><HelpMessages><Probe /></HelpMessages></Page>);
    expect(container).toBeEmptyDOMElement();
    expect(await screen.findByTestId('probe')).toBeInTheDocument();
  });

  it('a locale loaded once renders at once on the next mount, with no second load', async () => {
    const first = render(<Page locale="pl"><HelpMessages fallback={<p>waiting</p>}><Probe /></HelpMessages></Page>);
    expect(await screen.findByTestId('probe')).toHaveTextContent('Tekst pomocy po polsku');
    const loads = chunk.loads.pl;
    first.unmount();
    // The remount has no wait: the children are there on the first render.
    render(<Page locale="pl"><HelpMessages fallback={<p>waiting</p>}><Probe /></HelpMessages></Page>);
    expect(screen.getByTestId('probe')).toHaveTextContent(`Tekst pomocy po polsku | ${plGlobal.AppShell.device.rtlSdr}`);
    expect(screen.queryByText('waiting')).toBeNull();
    await settle();
    expect(chunk.loads.pl).toBe(loads);
  });

  it('follows the page locale (a language switch)', async () => {
    const { rerender } = render(<Page locale="en"><HelpMessages><Probe /></HelpMessages></Page>);
    expect(await screen.findByTestId('probe')).toHaveTextContent('Help text in English');
    rerender(<Page locale="pl"><HelpMessages><Probe /></HelpMessages></Page>);
    expect(await screen.findByTestId('probe')).toHaveTextContent('Tekst pomocy po polsku');
  });

  it('two mounts waiting on the same locale share one request, and both render once it lands', async () => {
    render(
      <Page locale="de">
        <HelpMessages fallback={<p>waiting a</p>}><Probe id="a" /></HelpMessages>
        <HelpMessages fallback={<p>waiting b</p>}><Probe id="b" /></HelpMessages>
      </Page>,
    );
    await settle();
    expect(screen.getByText('waiting a')).toBeInTheDocument();
    expect(screen.getByText('waiting b')).toBeInTheDocument();
    expect(chunk.loads.de).toBe(1);
    await act(async () => { chunk.gate.open(); });
    expect(await screen.findByTestId('a')).toHaveTextContent('Hilfetext auf Deutsch');
    expect(screen.getByTestId('b')).toHaveTextContent('Hilfetext auf Deutsch');
    expect(chunk.loads.de).toBe(1);
  });

  // Italian stays real: the generated it/help.js, whatever Help* namespaces it holds.
  it('the real help.js leaves the page messages reachable beside its own namespaces', async () => {
    expect(Object.keys(itHelp).every(ns => ns.startsWith('Help'))).toBe(true);
    const errors = vi.spyOn(console, 'error');
    render(<Page locale="it"><HelpMessages fallback={<p>waiting</p>}><PageProbe /></HelpMessages></Page>);
    expect(screen.getByText('waiting')).toBeInTheDocument();
    expect(await screen.findByTestId('page-probe')).toHaveTextContent(itGlobal.AppShell.device.rtlSdr);
    expect(errors).not.toHaveBeenCalled();
  });
});
