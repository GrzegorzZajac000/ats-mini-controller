'use client';

import { useEffect } from 'react';
import '@/styles/tokens.css';
import '@/styles/base.css';
import './global-error.css';

// Renders when the root layout itself throws, so there is no locale, no intl
// provider and no shell: English text only, and a plain <a> home link instead
// of the router. It replaces <html> and <body>, hence its own.
export default function GlobalError({ error }) {
  useEffect(() => {
    // Does nothing without analytics consent. Loaded only now: a static import
    // here put a second copy of the reporter into every page's first load
    // (measured, about 4.5 KB gzip). A failed load is not an error to report.
    import('@/reporting/clientErrors').then(({ reportClientError }) => reportClientError(error, { kind: 'global' }), () => {});
  }, [error]);

  return (
    <html lang="en">
      <body>
        <main className="global-error-page">
          <h1 className="global-error-title">Something went wrong</h1>
          <p className="global-error-text">An unexpected error stopped the page from loading. Reloading usually fixes it.</p>
          <div className="global-error-actions">
            <button type="button" className="global-error-action global-error-primary" onClick={() => window.location.reload()}>
              Reload the page
            </button>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a full page load on purpose: the client router may be what broke */}
            <a className="global-error-action global-error-secondary" href="/">Go to the home page</a>
          </div>
        </main>
      </body>
    </html>
  );
}
