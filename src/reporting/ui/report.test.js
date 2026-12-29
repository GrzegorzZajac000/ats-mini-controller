import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { newRoomId } from '@/bridge/protocol';
import { resetConsentForTests, saveChoice } from '@/consent/consentStore';
import { startAnalytics } from '@/analytics/track';
import { renderWithIntl } from '../../../tests/utils/render';
import { attachLogBuffer, resetLogBufferForTests } from '../connectionLogBuffer';
import { attachDeviceFacts, resetDeviceFactsForTests } from '../deviceFacts';
import { registerSecretSource } from '../secretSources';
import ReportLink from './ReportLink';
import ReportRoot from './ReportRoot';

// The dialog is judged by what a person and a screen reader get, so most
// queries are by role and name. No test here sets NEXT_PUBLIC_GA_ID: the
// report works without a measurement ID, and `consent()` is only for the
// two events that do need consent.

const dialog = () => screen.getByRole('dialog', { name: 'Send a report' });
const send = () => within(dialog()).getByRole('button', { name: 'Send report' });
const preview = () => JSON.parse(within(dialog()).getByRole('region', { name: 'Content of the report' }).textContent);
const sentBodies = fetchMock => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));
const openReport = (payload = { source: 'footer' }) => act(() => eventBus.emit('report:open', payload));
const log = message => act(() => eventBus.emit('addLog', { message }));
const dataLayer = () => (window.dataLayer ?? []).map(a => [...a]);

let fetchMock;
beforeEach(() => {
  resetLogBufferForTests(); attachLogBuffer();
  resetDeviceFactsForTests(); attachDeviceFacts();
  resetConsentForTests();
  window.dataLayer = undefined; window.gtag = undefined;
  fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetchMock);
  history.replaceState(null, '', '/en');
});
afterEach(() => { vi.useRealTimers(); });

const consent = () => { vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000'); saveChoice({ analytics: true }); startAnalytics(); };

describe('opening', () => {
  it('stays closed and sends nothing until something asks for it', () => {
    renderWithIntl(<ReportRoot />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('opens on report:open, with the focus on its title (inside the dialog), and sends nothing yet', () => {
    renderWithIntl(<ReportRoot />);
    openReport();
    expect(dialog()).toBeInTheDocument();
    expect(dialog().contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(within(dialog()).getByRole('heading', { name: 'Send a report' }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('works with no measurement ID and no consent decision at all', () => {
    expect(process.env.NEXT_PUBLIC_GA_ID ?? '').toBe('');
    renderWithIntl(<ReportRoot />);
    openReport({ source: 'error_view', error: new Error('boom') });
    expect(dialog()).toBeInTheDocument();
    expect(send()).toBeEnabled();
    expect(window.dataLayer).toBeUndefined();
  });

  it('shows the warning about personal data, the contact link and an optional description with a 2000 limit', () => {
    renderWithIntl(<ReportRoot />);
    openReport();
    const field = within(dialog()).getByRole('textbox', { name: /What went wrong/ });
    expect(field).toHaveAttribute('maxlength', '2000');
    expect(field).not.toBeRequired();
    expect(field).toHaveAccessibleDescription(/Do not enter personal data/);
    expect(within(dialog()).getByRole('link', { name: 'contact@atsminiradio.com' })).toHaveAttribute('href', 'mailto:contact@atsminiradio.com');
    expect(within(dialog()).queryByRole('textbox', { name: /e-?mail/i })).toBeNull();
  });

  it('can be opened again, from another place, after it was closed', async () => {
    const { user } = renderWithIntl(<ReportRoot />);
    openReport({ source: 'footer' });
    await user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Send a report' })).toBeNull());
    openReport({ source: 'radio_tools' });
    expect(preview().source).toBe('radio_tools');
  });
});

describe('nothing leaves without a click, and what is sent is what is shown', () => {
  it('typing, toggling and previewing send nothing', async () => {
    const { user } = renderWithIntl(<ReportRoot />);
    log('Received: 0x2.38 FM 10250 kHz');
    openReport();
    await user.type(within(dialog()).getByRole('textbox', { name: /What went wrong/ }), 'No sound');
    await user.click(within(dialog()).getByRole('switch', { name: 'Include the connection log' }));
    await user.click(within(dialog()).getByRole('switch', { name: 'Include the connection log' }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Send posts the preview, unchanged, to /api/report', async () => {
    const { user } = renderWithIntl(<ReportRoot />);
    log('Received: 0x2.38 FM 10250 kHz');
    const error = new TypeError('boom');
    openReport({ source: 'error_view', error });
    await user.type(within(dialog()).getByRole('textbox', { name: /What went wrong/ }), 'No sound');
    const shown = preview();
    await user.click(send());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/report');
    expect(init.method).toBe('POST');
    expect(init.headers['content-type']).toBe('application/json');
    expect(sentBodies(fetchMock)[0]).toEqual(shown);
    expect(shown).toMatchObject({ source: 'error_view', error_code: 'TypeError', description: 'No sound' });
    expect(shown.log_text).toContain('Received: 0x2.38 FM 10250 kHz');
  });

  it('the preview follows the typing, and is what is sent after the last change', async () => {
    const { user } = renderWithIntl(<ReportRoot />);
    openReport();
    const field = within(dialog()).getByRole('textbox', { name: /What went wrong/ });
    await user.type(field, 'one');
    expect(preview().description).toBe('one');
    await user.type(field, ' two');
    expect(preview().description).toBe('one two');
    await user.click(send());
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(sentBodies(fetchMock)[0].description).toBe('one two');
  });

  it('switching the log off removes log_text from the preview and from what is sent', async () => {
    const { user } = renderWithIntl(<ReportRoot />);
    log('Received: 0x2.38 FM 10250 kHz');
    openReport();
    const toggle = within(dialog()).getByRole('switch', { name: 'Include the connection log' });
    expect(toggle).toBeChecked();
    expect(preview().log_text).toBeTruthy();
    await user.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(preview()).not.toHaveProperty('log_text');
    await user.click(send());
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(sentBodies(fetchMock)[0]).not.toHaveProperty('log_text');
    expect(JSON.stringify(sentBodies(fetchMock)[0])).not.toContain('10250');
  });

  it('bridge secrets are gone from the preview, the description included, and so from the body', async () => {
    const room = newRoomId();
    const unregister = registerSecretSource(() => [room, 'my own long passphrase']);
    try {
      const { user } = renderWithIntl(<ReportRoot />);
      log(`Share link https://atsminiradio.com/en/remote#${room} password my own long passphrase`);
      openReport();
      await user.type(within(dialog()).getByRole('textbox', { name: /What went wrong/ }), `link was /remote#${room} ok`);
      const text = within(dialog()).getByRole('region', { name: 'Content of the report' }).textContent;
      expect(text).not.toContain(room);
      expect(text).not.toContain('my own long passphrase');
      await user.click(send());
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      const body = JSON.stringify(sentBodies(fetchMock)[0]);
      expect(body).not.toContain(room);
      expect(body).not.toContain('my own long passphrase');
    } finally { unregister(); }
  });

  it('a second press while sending does not send twice', async () => {
    let finish;
    fetchMock.mockImplementation(() => new Promise(resolve => { finish = () => resolve(new Response(null, { status: 204 })); }));
    const { user } = renderWithIntl(<ReportRoot />);
    openReport();
    await user.click(send());
    await user.click(within(dialog()).getByRole('button', { name: 'Send report' }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => finish());
  });
});

describe('the outcome is announced, and a failure keeps the text', () => {
  const status = () => within(dialog()).getByRole('status');

  it('has a live status region before anything happens (so the first message is announced)', () => {
    renderWithIntl(<ReportRoot />);
    openReport();
    expect(status()).toHaveTextContent('');
  });

  it('on success says so in the status and offers Done instead of Send, with focus kept inside the dialog', async () => {
    const { user } = renderWithIntl(<ReportRoot />);
    openReport();
    await user.click(send());
    await waitFor(() => expect(status()).toHaveTextContent('Report sent. Thank you.'));
    expect(within(dialog()).queryByRole('button', { name: 'Send report' })).toBeNull();
    expect(dialog().contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Done' }));
  });

  it.each([
    ['a network error', () => { throw new TypeError('Failed to fetch'); }],
    ['a 503', async () => new Response(null, { status: 503 })],
    ['a 400', async () => new Response(null, { status: 400 })],
    ['a 413', async () => new Response(null, { status: 413 })],
  ])('after %s the description stays, the failure is announced and Send can be pressed again', async (_name, impl) => {
    fetchMock.mockImplementationOnce(impl);
    const { user } = renderWithIntl(<ReportRoot />);
    openReport();
    const field = within(dialog()).getByRole('textbox', { name: /What went wrong/ });
    await user.type(field, 'No sound after update');
    await user.click(send());
    await waitFor(() => expect(status()).toHaveTextContent(/could not be sent/));
    expect(field).toHaveValue('No sound after update');
    expect(preview().description).toBe('No sound after update');
    expect(send()).toBeEnabled();
    await user.click(send());
    await waitFor(() => expect(status()).toHaveTextContent('Report sent. Thank you.'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('focus returns to the trigger', () => {
  it('Cancel, Escape and the X all hand the focus back to the button that opened it', async () => {
    function Page() {
      return <><ReportLink label="Report a problem" source="footer" /><ReportRoot /></>;
    }
    const { user } = renderWithIntl(<Page />);
    const trigger = screen.getByRole('button', { name: 'Report a problem' });
    for (const close of [
      () => user.click(within(dialog()).getByRole('button', { name: 'Cancel' })),
      () => user.keyboard('{Escape}'),
      () => user.click(within(dialog()).getByRole('button', { name: 'Close', exact: true })),
    ]) {
      await user.click(trigger);
      expect(dialog().contains(document.activeElement)).toBe(true);
      await close();
      await waitFor(() => expect(document.activeElement).toBe(trigger));
    }
  });
});

describe('analytics events need consent, the dialog does not', () => {
  it('without consent: opening and sending write no report_open and no report_sent', async () => {
    const { user } = renderWithIntl(<ReportRoot />);
    openReport({ source: 'footer' });
    await user.click(send());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(dataLayer()).toEqual([]);
  });

  it('with consent: report_open and report_sent carry the placement, nothing else', async () => {
    consent();
    const { user } = renderWithIntl(<ReportRoot />);
    openReport({ source: 'connect_failed', error: { name: 'NetworkError' } });
    await user.click(send());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const events = dataLayer().filter(a => a[0] === 'event' && String(a[1]).startsWith('report_'));
    expect(events.map(a => [a[1], a[2]])).toEqual([['report_open', { placement: 'connect_failed' }], ['report_sent', { placement: 'connect_failed' }]]);
  });

  it('a failed send is not a report_sent', async () => {
    consent();
    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 503 }));
    const { user } = renderWithIntl(<ReportRoot />);
    openReport({ source: 'footer' });
    await user.click(send());
    await waitFor(() => expect(within(dialog()).getByRole('status')).toHaveTextContent(/could not be sent/));
    expect(dataLayer().some(a => a[1] === 'report_sent')).toBe(false);
  });
});

describe('ReportLink', () => {
  it('is a button that announces a dialog and emits report:open with its source', async () => {
    const seen = vi.fn();
    eventBus.on('report:open', seen);
    const { user } = renderWithIntl(<ReportLink label="Report a problem" source="footer" className="x" />);
    const button = screen.getByRole('button', { name: 'Report a problem' });
    expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    await user.click(button);
    expect(seen).toHaveBeenCalledWith({ source: 'footer' });
  });
});
