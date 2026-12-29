'use client';

import ErrorView from '@/features/content/views/ErrorView';

// App Router error boundary — without it any unhandled exception in the
// component tree (e.g. while processing device data) blanks the whole page
// and the user loses the connection state with no way back but a manual
// reload.
//
// `reset()` alone is not enough. It re-renders the same module graph, so it
// recovers a render-time fault but CANNOT recover a module-evaluation one
// (a ReferenceError thrown while a module initialises) — only re-fetching
// the module can, which means a reload. Offer both, and once reset() has
// been tried and the boundary is still here, say so instead of leaving the
// user pressing a button that structurally cannot work.
export default function Error({ error, reset }) {
  return <ErrorView error={error} reset={reset} />;
}
