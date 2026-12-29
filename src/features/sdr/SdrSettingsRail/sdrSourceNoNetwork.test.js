/* Contract (no rtl_tcp anywhere; the
 * IQ file is a way in): the receiver's ways in are a USB stick and an IQ file
 * from this device, never a network source. The Source panel names the
 * stick's source as a readout (no source switch, no network source, not
 * even a disabled one); the IQ file comes in through the connect card's
 * "Open an IQ file", and no locale keeps a network source's text. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import SdrConnectCard from '../SdrConnectCard/SdrConnectCard';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SourceBody from './SourceBody';

const LOCALES = ['en', 'pl', 'de', 'it'];
const sourceMessages = locale => JSON.parse(readFileSync(path.join(process.cwd(), `src/i18n/messages/${locale}/SdrSource.json`), 'utf8'));

describe('the ways in and network sources', () => {
  it('the Source panel shows one "USB" readout for the stick and no source switch or network source', () => {
    renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
    expect(screen.queryByRole('radiogroup', { name: 'Source' })).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /IQ file|Network/ })).not.toBeInTheDocument();
    const label = screen.getByText('Connection');
    expect(label.closest('[class*="row"]')).toHaveTextContent(/^Connection\s*USB$/);
    expect(screen.queryByText('Network')).not.toBeInTheDocument();
  });

  it('the connect card opens an IQ file and offers no network source', () => {
    renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });
    const card = screen.getByTestId('sdr-connect');
    expect(within(card).getByRole('button', { name: 'Open an IQ file' })).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: /rtl_tcp|network|server/i })).toBeNull();
  });

  it.each(LOCALES)('%s: SdrSource has no network source text', locale => {
    const messages = sourceMessages(locale);
    for (const key of Object.keys(messages.mode)) expect(['label', 'usb', 'file']).toContain(key);
    expect(JSON.stringify(messages)).not.toMatch(/rtl_tcp|spyserver/i);
  });
});
