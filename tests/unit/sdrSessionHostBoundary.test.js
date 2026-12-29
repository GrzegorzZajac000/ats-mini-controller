import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setDeviceFamily } from '@/shell/deviceFamilyStore';
import { SdrProvider } from '@/features/sdr/SdrProvider/SdrProvider';

// What `next/dynamic` is in the App Router (React.lazy, a failed load throws
// into the tree). Plain vitest resolves the Pages Router one, which swallows
// load errors into its `loading` component and would hide the crash.
vi.mock('next/dynamic', async () => {
  const app = await import('next/dist/shared/lib/app-dynamic');
  return { default: app.default.default ?? app.default };
});

// The engine chunk as the network sees it: `fail` loads answer like a chunk
// that is gone after a deploy (404), then it loads. A module that failed is
// asked for again on the next import (vitest re-runs the factory, as the
// bundler re-requests a chunk); one that loaded is cached.
const chunk = vi.hoisted(() => ({ fail: 0, loads: 0 }));
vi.mock('@/features/sdr/SdrProvider/SdrSessionHost', () => {
  chunk.loads += 1;
  if (chunk.fail > 0) {
    chunk.fail -= 1;
    throw new Error('Failed to load chunk /_next/static/chunks/sdr-engine.js');
  }
  return { default: () => <p>SDR engine host</p> };
});

const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 20); }));

describe('SdrProvider: the engine chunk failing to load', () => {
  it('takes only the host down, keeps the page, and a later switch to RTL-SDR tries again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {}); // React reports the caught error
    chunk.fail = 1;
    act(() => setDeviceFamily('rtlsdr'));
    render(<SdrProvider><p>The rest of the app</p></SdrProvider>);
    await settle();
    expect(chunk.loads).toBe(1);
    expect(screen.getByText('The rest of the app')).toBeInTheDocument();
    expect(screen.queryByText('SDR engine host')).toBeNull();
    // No retry loop while the family stays put.
    await settle();
    expect(chunk.loads).toBe(1);
    // Back to ATS and to RTL-SDR again: a NEW lazy component asks again
    // (React.lazy keeps a rejected load for good).
    act(() => setDeviceFamily('ats'));
    await settle();
    act(() => setDeviceFamily('rtlsdr'));
    expect(await screen.findByText('SDR engine host')).toBeInTheDocument();
    expect(chunk.loads).toBe(2);
    expect(screen.getByText('The rest of the app')).toBeInTheDocument();
  });
});
