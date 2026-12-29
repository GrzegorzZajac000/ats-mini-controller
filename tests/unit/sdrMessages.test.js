import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { act, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectNamespaces, renderIndex, renderSdrIndex, isSdrNamespace, isHelpNamespace, isGlobalNamespace } from '../../scripts/generate-messages.mjs';
import enGlobal from '@/i18n/messages/en/index.js';
import plGlobal from '@/i18n/messages/pl/index.js';
import deGlobal from '@/i18n/messages/de/index.js';
import itGlobal from '@/i18n/messages/it/index.js';
import enSdr from '@/i18n/messages/en/sdr.js';
import plSdr from '@/i18n/messages/pl/sdr.js';
import deSdr from '@/i18n/messages/de/sdr.js';
import itSdr from '@/i18n/messages/it/sdr.js';
import SdrMessages, { resetSdrMessagesCache } from '@/features/sdr/SdrMessages/SdrMessages';

// What `next/dynamic` is in the App Router (React.lazy). The DeviceSession
// test below renders the real provider, whose host loads through it.
vi.mock('next/dynamic', async () => {
  const app = await import('next/dist/shared/lib/app-dynamic');
  return { default: app.default.default ?? app.default };
});

// jsdom gives import.meta.url an http: scheme; vitest runs from the repo root.
const ROOT = process.cwd();
const MESSAGES = path.join(ROOT, 'src/i18n/messages');
const GLOBAL = { en: enGlobal, pl: plGlobal, de: deGlobal, it: itGlobal };
const SDR = { en: enSdr, pl: plSdr, de: deSdr, it: itSdr };

describe('the SDR namespaces leave the global message payload', () => {
  it('index.js (every page, the Worker, t.js) holds no Sdr* namespace; sdr.js holds every one of them', () => {
    for (const locale of Object.keys(GLOBAL)) {
      const onDisk = collectNamespaces(path.join(MESSAGES, locale));
      const sdrOnDisk = onDisk.filter(isSdrNamespace);
      // 16 at the split; later SDR namespaces join them by name alone.
      expect(sdrOnDisk.length, locale).toBeGreaterThanOrEqual(16);
      expect(Object.keys(GLOBAL[locale]).filter(ns => ns.startsWith('Sdr')), locale).toEqual([]);
      expect(Object.keys(SDR[locale]).sort(), locale).toEqual(sdrOnDisk);
      // Nothing lost: index.js and sdr.js together are every namespace on disk
      // but the lazy Help* ones (help.js, pinned by helpMessagesPins.test.js).
      expect([...Object.keys(GLOBAL[locale]), ...Object.keys(SDR[locale])].sort(), locale).toEqual(onDisk.filter(ns => !isHelpNamespace(ns)).sort());
    }
  });

  it('the generated files on disk are what the generator renders now (no stale aggregator)', () => {
    for (const locale of Object.keys(GLOBAL)) {
      const dir = path.join(MESSAGES, locale);
      const namespaces = collectNamespaces(dir);
      expect(readFileSync(path.join(dir, 'index.js'), 'utf8'), locale).toBe(renderIndex(namespaces.filter(isGlobalNamespace)));
      expect(readFileSync(path.join(dir, 'sdr.js'), 'utf8'), locale).toBe(renderSdrIndex(namespaces.filter(isSdrNamespace)));
    }
    expect(readdirSync(MESSAGES).filter(f => !f.startsWith('.')).sort()).toEqual(['de', 'en', 'it', 'pl']);
  });

  it('t.js and request.js read index.js, never sdr.js', () => {
    const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    const tjs = strip(readFileSync(path.join(ROOT, 'src/i18n/t.js'), 'utf8'));
    const request = strip(readFileSync(path.join(ROOT, 'src/i18n/request.js'), 'utf8'));
    expect(tjs).toMatch(/from '\.\/messages\/en\/index\.js'/);
    expect(request).toMatch(/messages\/\$\{locale\}\/index\.js/);
    expect(tjs + request).not.toMatch(/sdr/i);
  });
});

function Probe() {
  const shell = useTranslations('AppShell.device');
  const sdr = useTranslations('SdrStatus');
  return <p data-testid="probe">{`${shell('rtlSdr')} | ${sdr('tools.label')}`}</p>;
}

function Page({ locale, children }) {
  return (
    <NextIntlClientProvider locale={locale} messages={{ AppShell: GLOBAL[locale].AppShell }} timeZone="UTC">
      {children}
    </NextIntlClientProvider>
  );
}

describe('SdrMessages', () => {
  // Each test starts with nothing loaded (the cache is module-level).
  beforeEach(() => {
    resetSdrMessagesCache();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('adds the SDR namespaces to the page messages, renders its fallback until they load, and follows the locale', async () => {
    const errors = vi.spyOn(console, 'error');
    const { rerender } = render(<Page locale="en"><SdrMessages fallback={<p>waiting</p>}><Probe /></SdrMessages></Page>);
    expect(await screen.findByTestId('probe')).toHaveTextContent('RTL-SDR | Radio tools');
    rerender(<Page locale="pl"><SdrMessages fallback={<p>waiting</p>}><Probe /></SdrMessages></Page>);
    await waitFor(() => expect(screen.getByTestId('probe')).toHaveTextContent(`RTL-SDR | ${plSdr.SdrStatus.tools.label}`));
    expect(plSdr.SdrStatus.tools.label).not.toBe(enSdr.SdrStatus.tools.label);
    expect(errors).not.toHaveBeenCalled();
  });

  it('a locale it has loaded once renders at once on the next mount (the language switch remounts the layout)', async () => {
    const first = render(<Page locale="en"><SdrMessages fallback={<p>waiting</p>}><Probe /></SdrMessages></Page>);
    expect(screen.getByText('waiting')).toBeInTheDocument();
    expect(await screen.findByTestId('probe')).toHaveTextContent('RTL-SDR | Radio tools');
    first.unmount();
    // The remount has no wait: the probe is there on the first render.
    render(<Page locale="en"><SdrMessages fallback={<p>waiting</p>}><Probe /></SdrMessages></Page>);
    expect(screen.getByTestId('probe')).toHaveTextContent('RTL-SDR | Radio tools');
    expect(screen.queryByText('waiting')).toBeNull();
  });

  it('shows the fallback (not the children) while a locale loads', async () => {
    render(<Page locale="de"><SdrMessages fallback={<p>waiting</p>}><Probe /></SdrMessages></Page>);
    expect(screen.getByText('waiting')).toBeInTheDocument();
    expect(screen.queryByTestId('probe')).toBeNull();
    expect(await screen.findByTestId('probe')).toHaveTextContent(`RTL-SDR | ${deSdr.SdrStatus.tools.label}`);
  });
});

describe('a language switch while a stick streams', () => {
  it('remounting the layout in Polish keeps the stream running and switches the strip to Polish', async () => {
    localStorage.setItem('ats-mini-device-family', 'rtlsdr');
    const errors = vi.spyOn(console, 'error');
    const { default: sdrService, SDR_STATUS } = await import('@/sdr/SdrService');
    const { default: DeviceSession } = await import('@/features/controller/DeviceSession/DeviceSession');
    const { default: SdrStatusBarEntry } = await import('@/features/sdr/SdrStatusBar/SdrStatusBarEntry');
    const disconnect = vi.spyOn(sdrService, 'disconnect');
    const saved = { status: sdrService.status, deviceInfo: sdrService.deviceInfo };
    // A running stick, as far as the UI can tell (the strip reads status,
    // the active VFO and settings; no radio is needed for that).
    sdrService.deviceInfo = { label: 'Blog V4', tuner: 'R828D', basicMode: false };
    act(() => sdrService.setStatus(SDR_STATUS.RUNNING, null));
    try {
      const layout = locale => (
        <NextIntlClientProvider locale={locale} messages={GLOBAL[locale]} timeZone="UTC">
          {/* key: the [locale] layout remounts on a language switch */}
          <DeviceSession key={locale}><SdrStatusBarEntry /></DeviceSession>
        </NextIntlClientProvider>
      );
      const { rerender } = render(layout('en'));
      expect(await screen.findByRole('region', { name: enSdr.SdrStatus.label })).toBeInTheDocument();
      expect(screen.getByText(enSdr.SdrStatus.stream.ok)).toBeInTheDocument();
      rerender(layout('pl'));
      expect(await screen.findByRole('region', { name: plSdr.SdrStatus.label })).toBeInTheDocument();
      expect(screen.getByText(plSdr.SdrStatus.stream.ok)).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: enSdr.SdrStatus.label })).toBeNull();
      expect(sdrService.status).toBe(SDR_STATUS.RUNNING);
      expect(disconnect).not.toHaveBeenCalled();
      expect(errors).not.toHaveBeenCalled();
    } finally {
      sdrService.status = saved.status;
      sdrService.deviceInfo = saved.deviceInfo;
    }
  });
});
