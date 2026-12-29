'use client';

// App code (not a port).
import SdrMessages from '../SdrMessages/SdrMessages';
import SdrLoadError from '../SdrMessages/SdrLoadError';
import useSdrPresentation from '../useSdrPresentation';
import cx from '@/ui/cx';
import SdrDock from '@/features/sdr/SdrDock/SdrDock';
import S from './SdrDock.module.scss';

/**
 * The SDR dock's lazy entry: RadioDock.js loads this module
 * through ONE inline `dynamic(() => import(…), { ssr: false })` and renders
 * it while the RTL-SDR family streams or was just lost, with `state`
 * ('live' | 'lost') and `host` (the shell's Link, router and dock store,
 * frozen; see SdrDock). No other file names this module (pinned in
 * tests/unit/sdrLazyService.test.js).
 *
 * The third SDR messages root (after the workspace and the strip): until
 * `sdr.js` arrives it holds the dock's room with an empty, unseen frame
 * (the StripFrame rule: nothing to read yet, no initial-load key); a failed
 * load (a deploy mid-session) shows the compact load error with Reload.
 */
export default function SdrDockEntry({ host, state }) {
  return (
    <SdrMessages fallback={<DockFrame host={host} />} error={<DockFrame host={host} failed />}>
      <SdrDock host={host} state={state} />
    </SdrMessages>
  );
}

function DockFrame({ host, failed = false }) {
  const presentation = useSdrPresentation();
  const collapsed = host.useCollapsed();
  const shape = presentation === 'phone' ? 'bar' : presentation === 'desktop' && !collapsed ? 'docked' : 'rail';
  return (
    <div className={cx(S.placeholder, S[`placeholder-${shape}`])} aria-hidden={failed ? undefined : 'true'}>
      {failed && <SdrLoadError compact />}
    </div>
  );
}
