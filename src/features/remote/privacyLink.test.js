import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { guestSnapshot, listeningSnapshot, stubSession } from '../../../tests/utils/guestSession';
import { renderWithIntl } from '../../../tests/utils/render';
import JoinScreen from './JoinScreen';
import ListenerView from './ListenerView';

// The guest page is a bare route: no site footer, so no link to the privacy
// policy unless the page carries its own. Connecting shows the host the
// guest's IP address (ICE `all`), and Cloudflare processes it (signaling and,
// when needed, the TURN relay), so the password form says both before
// anything is sent (GDPR Art. 13). The link opens in a new tab, so a
// listening session survives it.
const LINK = { name: /^Privacy policy.*opens in a new tab/ };

describe('the guest page names what connecting reveals and links the privacy policy', () => {
  it('on the password form, before anything is sent', () => {
    renderWithIntl(<JoinScreen snapshot={guestSnapshot()} session={stubSession()} password="" onPassword={() => {}} />);
    expect(screen.getByText(/Connecting shows the host your IP address/)).toBeInTheDocument();
    expect(screen.getByText(/Cloudflare processes it to connect the browsers and, when needed, to relay the connection/)).toBeInTheDocument();
    const link = screen.getByRole('link', LINK);
    expect(link).toHaveAttribute('href', '/en/privacy-policy');
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('while listening, without claiming the sound always goes directly or promising what other browsers do', () => {
    renderWithIntl(<ListenerView snapshot={listeningSnapshot()} session={stubSession()} />);
    // Two copies, the desktop column's and the phone footer's; CSS shows one.
    const links = screen.getAllByRole('link', LINK);
    expect(links).toHaveLength(2);
    for (const link of links) expect(link).toHaveAttribute('href', '/en/privacy-policy');
    expect(screen.getAllByText(/through a relay server only when no direct path works/)).toHaveLength(2);
    expect(screen.queryByText(/directly between the two devices/)).toBeNull();
    // The service can vouch only for itself: the host's and the guests' own browsers can record.
    expect(screen.getAllByText(/The service does not record or store the audio or the commands\./)).toHaveLength(2);
    expect(screen.queryByText(/Nothing is recorded/)).toBeNull();
  });
});
