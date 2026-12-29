import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import messagesEn from '@/i18n/messages/en/index.js';

// Moved out of sdrLazyService.test.js: the provider is mocked for the whole
// file here (a vi.doMock there outlived its vi.doUnmock and leaked into the
// cases after it). The session never becomes ready: the engine has not
// loaded.
vi.mock('@/features/sdr/SdrProvider/SdrProvider', () => ({
  useSdr: () => ({ ready: false, service: null, status: 'idle', error: null }),
  useSdrLevels: () => ({ levels: {}, stats: null, streamHealth: { dropping: false, dropped: 0, pct: 0, lostPerSec: 0 } }),
}));

const { default: SdrWorkspace } = await import('@/features/sdr/SdrWorkspace/SdrWorkspace');

function WithIntl({ children }) {
  return <NextIntlClientProvider locale="en" messages={messagesEn} timeZone="UTC">{children}</NextIntlClientProvider>;
}

describe('the SDR workspace before the session is ready', () => {
  it('shows a loading status, and nothing else, until the session is ready', () => {
    const { container } = render(<WithIntl><SdrWorkspace /></WithIntl>);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Loading the receiver…');
    expect(container.querySelectorAll('button, input, select, [role="tablist"]')).toHaveLength(0);
  });
});
