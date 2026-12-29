import { StrictMode } from 'react';
import { render, renderHook } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, vi } from 'vitest';
import messagesEnGlobal from '@/i18n/messages/en/index.js';
import messagesEnSdr from '@/i18n/messages/en/sdr.js';
import messagesEnHelp from '@/i18n/messages/en/help.js';

// A missing or malformed message is a real bug (the user would see a raw key),
// so every render collects next-intl errors and the test fails on any.
const intlErrors = [];
afterEach(() => {
  const errors = intlErrors.splice(0);
  expect(errors, 'next-intl reported missing/invalid messages').toEqual([]);
});

const NOW = new Date('2026-09-27T12:00:00Z');

// The app ships the RTL-SDR namespaces apart (sdr.js, loaded by
// SdrMessages round the SDR roots) and the help namespaces apart (help.js,
// loaded by HelpMessages where help shows); tests render those components on
// their own, outside those wrappers, so the default messages carry all three.
const messagesEn = { ...messagesEnGlobal, ...messagesEnSdr, ...messagesEnHelp };

function Providers({ children, locale = 'en', messages = messagesEn }) {
  return (
    <StrictMode>
      <NextIntlClientProvider
        locale={locale}
        messages={messages}
        timeZone="UTC"
        now={NOW}
        onError={err => intlErrors.push(`${err.code}: ${err.message}`)}
      >
        {children}
      </NextIntlClientProvider>
    </StrictMode>
  );
}

/**
 * Render with StrictMode + real English messages. `fakeTimers: true` wires
 * user-event to vi's clock so typing/clicking does not deadlock.
 */
export function renderWithIntl(ui, { fakeTimers = false, wrapper: Extra, ...options } = {}) {
  const Wrapper = ({ children }) => (
    <Providers>{Extra ? <Extra>{children}</Extra> : children}</Providers>
  );
  const user = userEvent.setup(fakeTimers ? { advanceTimers: vi.advanceTimersByTime } : {});
  return { user, ...render(ui, { wrapper: Wrapper, ...options }) };
}

export function renderHookWithIntl(hook, options = {}) {
  return renderHook(hook, { wrapper: ({ children }) => <Providers>{children}</Providers>, ...options });
}
