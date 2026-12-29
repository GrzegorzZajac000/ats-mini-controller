import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import itGlobal from '@/i18n/messages/it/index.js';
import { resetSdrMessagesCache } from '@/features/sdr/SdrMessages/SdrMessages';
import SdrWorkspace from '@/features/sdr/SdrWorkspace/SdrWorkspace';

// What `next/dynamic` is in the App Router (React.lazy). The strip test
// renders the real DeviceSession, whose engine host loads through it.
vi.mock('next/dynamic', async () => {
  const app = await import('next/dist/shared/lib/app-dynamic');
  return { default: app.default.default ?? app.default };
});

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

function Page({ children }) {
  return <NextIntlClientProvider locale="it" messages={itGlobal} timeZone="UTC">{children}</NextIntlClientProvider>;
}

// Every case here ends in a failed load. Once the mocked chunk has loaded,
// vitest keeps it for the rest of the file (vi.resetModules skips mocks), so
// the case that ends in a load, the retry, has a file of its own
// (sdrMessagesRetry.test.js): here, in some orders (--sequence.shuffle), it
// left the chunk loaded for the cases after it.
describe('SdrMessages: the SDR messages chunk failing to load', () => {
  beforeEach(() => {
    resetSdrMessagesCache();
  });

  it('the workspace shows the alert and Reload where the connect card would be', async () => {
    chunk.fail = 1;
    render(<Page><SdrWorkspace /></Page>);
    expect(screen.getByRole('status')).toHaveTextContent(itGlobal.Controller.sdrLoading);
    expect(await screen.findByRole('alert')).toHaveTextContent(itGlobal.Controller.sdrLoadFailed);
    const reload = screen.getByRole('button', { name: itGlobal.Controller.sdrReload });
    reload.focus();
    expect(reload).toHaveFocus();
  });

  it('the status strip shows a compact alert and a focusable Reload inside its frame, not hidden', async () => {
    chunk.fail = 1;
    localStorage.setItem('ats-mini-device-family', 'rtlsdr');
    const { default: DeviceSession } = await import('@/features/controller/DeviceSession/DeviceSession');
    const { default: SdrStatusBarEntry } = await import('@/features/sdr/SdrStatusBar/SdrStatusBarEntry');
    render(<Page><DeviceSession><SdrStatusBarEntry /></DeviceSession></Page>);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(itGlobal.Controller.sdrLoadFailed);
    expect(alert.closest('[aria-hidden="true"]')).toBeNull();
    const reload = screen.getByRole('button', { name: itGlobal.Controller.sdrReload });
    expect(reload.closest('[aria-hidden="true"]')).toBeNull();
    reload.focus();
    expect(reload).toHaveFocus();
  });
});
