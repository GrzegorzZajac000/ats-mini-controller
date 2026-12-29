'use client';

// App code (not a port).
import { PanelLeftClose, Radio } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { trackSdrFeature } from '@/analytics/sdrFeatures';
import ToastStack from '@/features/overlays/ToastStack/ToastStack';
import { SDR_STATUS } from '@/sdr/status';
import Button from '@/ui/Button/Button';
import IconButton from '@/ui/IconButton/IconButton';
import StatusChip from '@/ui/StatusChip/StatusChip';
import cx from '@/ui/cx';
import SdrStatusVolume from '../SdrStatusBar/StripVolume';
import SdrTuning from '../SdrTuning/SdrTuning';
import { useSdr } from '../SdrProvider/SdrProvider';
import { SurfaceShownProvider } from '../surfaceShown';
import useNonModalOverlay from '../useNonModalOverlay';
import useReconnectLost from '../useReconnectLost';
import useSdrNews from '../useSdrNews';
import useSdrPresentation from '../useSdrPresentation';
import { useSdrCapabilities } from '../useSdrCapabilities';
import DockBar, { dropSheetMark } from './DockBar';
import DockLost from './DockLost';
import DockOverload, { DockOverloadNews } from './DockOverload';
import DockPlayback from './DockPlayback';
import DockRail from './DockRail';
import DockSearch from './DockSearch';
import { setDismissedLoss, useDismissedLoss } from './dockState';
import S from './SdrDock.module.scss';

// Everything the dock draws carries this attribute (the aside or the bar,
// and the sheet's dialog inside the same wrapper), so focus can be told to
// be "in the dock".
const DOCK = '[data-sdr-dock]';

const inDock = element => element instanceof Element && element.closest(DOCK) !== null;

/** Focus that is nowhere a user can be: <body>, a removed or hidden element. */
const focusGone = element => !(element instanceof HTMLElement)
  || element === document.body
  || !element.isConnected
  || element.closest('[hidden], [inert]') !== null;

/** The page's main region, made focusable if it is not (never <body>). */
function focusMain() {
  const main = document.getElementById('main-content');
  if (!main) return;
  if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
  main.focus({ preventScroll: true });
}

/** Try `pick()` now and once more on the next frame (a dialog closing returns focus late). */
function rescue(pick) {
  const run = () => {
    if (!focusGone(document.activeElement)) return true;
    const target = pick();
    target?.focus();
    return !!target;
  };
  if (!run()) requestAnimationFrame(run);
}

/**
 * The SDR radio dock on content pages (the ATS dock's three shapes): while the RTL-SDR
 * family streams (or was just lost), every content page gets a receiver
 * panel at its start edge. RadioDock.js decides when and passes `state`
 * ('live' | 'lost') and `host`, the shell's pieces (the locale Link, the
 * router, the dock store) as one frozen object: importing them from SDR
 * code would re-partition the pages' shared chunks.
 *
 *   ≥ 1280   docked beside the page, 400 px, open by default; folded to the
 *            56 px rail (remembered with the ATS dock's key: "the radio
 *            panel is folded away" holds for both families)
 *   640–1279 the rail; the panel opens over the page, non-modal: Escape, an
 *            outside press and focus leaving close it (WCAG 2.4.11)
 *   < 640    a 64 px mini bar above the BottomBar; the panel is a sheet
 *
 * The panel: the VFO tabs, the active VFO's ten digits, mode, bandwidth,
 * step, squelch, its meter and actions (SdrTuning layout "dock"), the
 * master volume, "Open the receiver". No spectrum. Lost: the dock
 * stays (no layout jump) and offers Reconnect in place; "Close panel" hides
 * it until the next RUNNING.
 *
 * The dock mounts its own toasts and the news nobody pressed for
 * (useSdrNews, the overload's one announcement): on a content page nothing
 * of the receiver page runs. It brings the palette its tuner and the SDR
 * shortcuts list (DockSearch). No SDR key handler: letter keys
 * on a guide belong to the reader (2.1.4).
 */
export default function SdrDock({ host, state }) {
  const { status } = useSdr();
  const lostState = useReconnectLost();
  const dismissed = useDismissedLoss();
  useSdrNews();
  const lost = state === 'lost';
  const at = lostState.loss?.at ?? null;
  // A new session forgets a closed loss: the next loss shows the dock again.
  useLayoutEffect(() => {
    if (status === SDR_STATUS.RUNNING && dismissed !== null) setDismissedLoss(null);
  }, [status, dismissed]);
  const hidden = lost && dismissed !== null && dismissed === at;
  // The dock on screen with a running session (a stick, or an IQ file): its
  // use, once per page load.
  useEffect(() => {
    if (status === SDR_STATUS.RUNNING && !lost) trackSdrFeature('dock');
  }, [status, lost]);
  return (
    <>
      {!hidden && (
        <DockShell
          host={host}
          lost={lost}
          lostState={lostState}
          onCloseLost={() => setDismissedLoss(at)}
        />
      )}
      {/* The receiver page's overlays are not here: the toasts (a refused
          tune, a recording that stopped, Undo) come with the dock. */}
      <ToastStack />
    </>
  );
}

function DockShell({ host, lost, lostState, onCloseLost }) {
  const presentation = useSdrPresentation();
  const collapsed = host.useCollapsed();
  const shape = presentation === 'phone' ? 'bar' : presentation === 'desktop' && !collapsed ? 'docked' : 'rail';

  // <html data-radio-dock>: the shape, for the layouts sized to the page
  // (below-wide-page) and the room the phone bar takes.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute(host.attribute, shape);
    return () => root.removeAttribute(host.attribute);
  }, [host.attribute, shape]);
  // "Skip to radio controls" appears with #radio-dock, from the mounted
  // dock (this chunk loads on demand: a link to an element not yet there
  // would change the URL and leave focus behind; WCAG 2.4.1).
  useLayoutEffect(() => {
    host.setPresent(true);
    return () => host.setPresent(false);
  }, [host]);
  // The dock going away with focus inside (Close panel, a family switch, a
  // Disconnect elsewhere): focus goes to the page's main region. The layout
  // clean-up runs before React takes the dock's elements out.
  useLayoutEffect(() => () => {
    if (inDock(document.activeElement)) focusMain();
  }, []);

  // Focus inside the dock, known from focus events: a control removed under
  // focus leaves activeElement on <body> before any effect can look.
  const focusInside = useRef(false);
  useEffect(() => {
    const onIn = event => { focusInside.current = inDock(event.target); };
    document.addEventListener('focusin', onIn);
    return () => document.removeEventListener('focusin', onIn);
  }, []);

  // A loss removes the controls (the tuning, the volume): focus that was on
  // one moves to Reconnect (else "Open the receiver"). A reopen that lands
  // removes the lost block: focus left nowhere, or still in the block, goes
  // to the frequency field (on a phone, where the field is in the closed
  // sheet, to the bar).
  const wasLost = useRef(lost);
  useLayoutEffect(() => {
    const before = wasLost.current;
    wasLost.current = lost;
    if (before === lost || !focusInside.current) return;
    const dock = () => document.querySelector(DOCK);
    if (lost) {
      rescue(() => dock()?.querySelector('[data-sdr-dock-reconnect]')
        ?? dock()?.querySelector('[data-sdr-dock-open]')
        ?? dock()?.querySelector('[data-sdr-dock-rail-toggle]'));
    } else {
      rescue(() => dock()?.querySelector('[data-sdr-freq]')
        ?? dock()?.querySelector('[data-sdr-dock-bar-open]')
        ?? dock()?.querySelector('[data-sdr-dock-rail-toggle]'));
    }
  }, [lost]);

  // A reconnect that answered and left the dock lost (not plugged, not
  // found): the button that was pressed stays; focus that fell anyway goes
  // back to it.
  const reconnect = async () => {
    await lostState.reconnect();
    rescue(() => document.querySelector(`${DOCK} [data-sdr-dock-reconnect]`)
      ?? document.querySelector(`${DOCK} [data-sdr-dock-open]`));
  };
  const lostProps = { ...lostState, reconnect };

  const t = useTranslations('SdrDock');
  const Link = host.Link;
  const footer = touch => (
    <div className={cx(S.footer, touch && S.footerTouch)}>
      <Button as={Link} href="/" variant="secondary" icon={Radio} className={S.footerButton} data-sdr-dock-open="" onClick={dropSheetMark}>
        {t('openReceiver')}
      </Button>
    </div>
  );
  const body = lost
    ? <DockLost key={lostState.loss?.at ?? ''} lost={lostProps} onClose={onCloseLost} />
    : (
      <>
        <DockOverload host={host} live />
        <DockPlayback />
        <SdrTuning layout="dock" />
        <SdrStatusVolume />
      </>
    );

  return (
    <div className={S.frame} data-sdr-dock="">
      {presentation === 'phone' ? (
        <DockBar
          host={host}
          lost={lost}
          lostState={lostProps}
          onCloseLost={onCloseLost}
          body={body}
          footer={footer(true)}
        />
      ) : (
        <DockSide
          host={host}
          tablet={presentation === 'tablet'}
          collapsed={collapsed}
          lost={lost}
          body={body}
          footer={footer(false)}
        />
      )}
      <DockOverloadNews live={!lost} />
      <DockSearch host={host} />
    </div>
  );
}

// ── Desktop and tablet: one <aside>, a rail and/or the panel ──
function DockSide({ host, tablet, collapsed, lost, body, footer }) {
  const t = useTranslations('SdrDock');
  // A file session: the chip says "File", not "USB".
  const file = useSdrCapabilities().transport === 'file';
  const ids = useId();
  const panelId = `${ids}-panel`;
  const [overlayOpen, setOverlayOpen] = useState(false);
  const panelRef = useRef(null);
  const railToggleRef = useRef(null);
  const panelToggleRef = useRef(null);
  const headingRef = useRef(null);
  const focusNext = useRef(null);
  const open = tablet ? overlayOpen : !collapsed;
  const showRail = tablet || collapsed;

  // A toggle that goes away hands focus to its counterpart; the tablet
  // overlay moves focus to its heading when it opens.
  useLayoutEffect(() => {
    const next = focusNext.current;
    focusNext.current = null;
    if (next === 'rail') railToggleRef.current?.focus();
    else if (next === 'panel') panelToggleRef.current?.focus();
    else if (next === 'heading') headingRef.current?.focus();
  });

  const { onKeyDown, onBlur } = useNonModalOverlay({
    open: tablet && overlayOpen,
    panelRef,
    openerRef: railToggleRef,
    onClose: () => setOverlayOpen(false),
    fallback: () => railToggleRef.current,
    exempt: element => railToggleRef.current?.contains(element) ?? false,
  });

  const toggleFromRail = () => {
    if (tablet) {
      if (overlayOpen) {
        focusNext.current = 'rail';
        setOverlayOpen(false);
      } else {
        focusNext.current = 'heading';
        setOverlayOpen(true);
      }
      return;
    }
    focusNext.current = 'panel';
    host.setCollapsed(false);
  };
  const fold = () => {
    focusNext.current = 'rail';
    if (tablet) setOverlayOpen(false);
    else host.setCollapsed(true);
  };

  return (
    <aside
      id={host.id}
      tabIndex={-1}
      aria-label={t('title')}
      className={cx(S.dock, tablet ? S.tablet : S.desktop, open && S.open)}
      data-testid="sdr-dock"
      data-sdr-dock-shape={tablet || collapsed ? 'rail' : 'docked'}
    >
      {showRail && (
        <DockRail
          host={host}
          toggleRef={railToggleRef}
          panelId={panelId}
          expanded={open}
          lost={lost}
          onToggle={toggleFromRail}
        />
      )}
      <div
        ref={panelRef}
        id={panelId}
        className={cx(S.panel, tablet && S.overlay)}
        hidden={!open}
        data-motion=""
        data-testid="sdr-dock-panel"
        {...(tablet ? { onKeyDown, onBlur } : {})}
      >
        <SurfaceShownProvider value={open}>
          {open && (
            <>
              <header className={S.header}>
                <Radio className={cx(S.headerIcon, lost && S.headerIconLost)} aria-hidden="true" />
                <h2 ref={headingRef} className={S.title} tabIndex={-1}>{t('title')}</h2>
                <StatusChip state={lost ? 'disconnected' : 'connected'} className={S.chip}>
                  {lost ? t('disconnected') : t(file ? 'file' : 'usb')}
                </StatusChip>
                <IconButton
                  ref={panelToggleRef}
                  icon={PanelLeftClose}
                  label={t('toggle')}
                  title={t('hide')}
                  aria-expanded="true"
                  aria-controls={panelId}
                  className={S.headerToggle}
                  onClick={fold}
                />
              </header>
              <div className={S.body}>{body}</div>
              {footer}
            </>
          )}
        </SurfaceShownProvider>
      </div>
    </aside>
  );
}
