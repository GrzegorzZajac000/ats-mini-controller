'use client';

import { useSdr } from '../SdrProvider/SdrProvider';
import SdrMessages from '../SdrMessages/SdrMessages';
import SdrLoadError from '../SdrMessages/SdrLoadError';
// The folder/name form, not './SdrStatusBar': scripts/test-devices.mjs's
// "rendered by nothing" check looks for it.
import SdrStatusBar from '@/features/sdr/SdrStatusBar/SdrStatusBar';
import S from './SdrStatusBar.module.scss';

// The strip's frame (same height as the strip), so neither wait below moves
// the page. Empty while waiting, so hidden from assistive tech; with content
// (the load error) it is an ordinary region of the page.
function StripFrame({ children }) {
  if (!children) return <div className={S.bar} aria-hidden="true"><div className={S.inner} /></div>;
  return <div className={S.bar}><div className={S.inner}>{children}</div></div>;
}

/**
 * The SDR strip's lazy entry: StatusBar loads this file, never SdrStatusBar
 * itself, through its one ssr:false dynamic(), so the strip and the engine
 * it reads (SdrService, statically, through SdrStatusBar) stay out of the
 * controller page's initial JS.
 *
 * SdrService registers itself in the store when this chunk runs, so the
 * session is ready by the strip's first render; the guard only covers a
 * store that has not caught up (never a crash on a null service). Then the
 * SDR messages: the strip reads Sdr* namespaces, which no page carries up
 * front (SdrMessages). Both waits show the strip's empty frame; a failed
 * messages chunk shows a compact alert with Reload inside it.
 */
export default function SdrStatusBarEntry() {
  const { ready } = useSdr();
  if (!ready) return <StripFrame />;
  return (
    <SdrMessages fallback={<StripFrame />} error={<StripFrame><SdrLoadError compact /></StripFrame>}>
      <SdrStatusBar />
    </SdrMessages>
  );
}
