'use client';

import { Fragment, useEffect, useMemo, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { getSectionComponent, getDashboardComponent } from '../sectionRegistry';
import FirmwareBanner from '@/components/FirmwareBanner/FirmwareBanner';
import ShareConfigBanner from '@/components/ShareConfigBanner/ShareConfigBanner';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import { SECTION_IDS } from '@/devices/sections';
import NextOverlays from '@/features/overlays/NextOverlays';
import SponsorCard from '@/shell/SponsorCard/SponsorCard';
import { publishDeviceIdentity } from '@/shell/deviceIdentityStore';
import HostedPanel from '../panels/HostedPanel';
import { PanelsProvider } from '../panels/PanelsContext';
import MobileSheet from '../MobileSheet/MobileSheet';
import PhoneTuningStatus from '../PhoneTuningStatus/PhoneTuningStatus';
import useSheetAutoClose from '../MobileSheet/useSheetAutoClose';
import AppPreview from '../AppPreview/AppPreview';
import DemoBanner from '../DemoBanner/DemoBanner';
import FirmwareUpdateBanner from '../FirmwareUpdateBanner/FirmwareUpdateBanner';
import DialVolumeBanner from '../DialVolumeBanner/DialVolumeBanner';
import IntroCard from '../IntroCard/IntroCard';
import StatusBar from '../StatusBar/StatusBar';
import { useLastSheet } from '../useView';
import { SIDEBAR_SHEETS } from '../viewStore';
import useMoreSheetTiles from './useMoreSheetTiles';
import S from './ControllerView.module.scss';

// Where each dashboard section id renders in the redesign. Same contract as
// the current UI's Dashboard.js (a device declares `{ id, ...options }`, this
// map decides the place), different places: Terminal is a side panel here.
// Null-prototype for the same reason as Dashboard.js's own map.
const LAYOUT_SLOT = Object.freeze({
  __proto__: null,
  [SECTION_IDS.CONNECTION]: 'primary',
  [SECTION_IDS.DISPLAY]: 'primary',
  [SECTION_IDS.TUNE]: 'primary',
  [SECTION_IDS.CONTROLS]: 'primary',
  [SECTION_IDS.MEMORY]: 'sidebar',
  [SECTION_IDS.PROPAGATION]: 'panel',
  [SECTION_IDS.AUDIO]: 'panel',
  [SECTION_IDS.LOGBOOK]: 'panel',
  [SECTION_IDS.TERMINAL]: 'panel',
});

const warnedUnknownIds = new Set();

function renderSection({ id, ...options }) {
  const Component = getSectionComponent(id);
  if (!Component) {
    if (!warnedUnknownIds.has(id)) {
      warnedUnknownIds.add(id);
      console.error(`ControllerView: no component registered for section id "${id}"`);
    }
    return null;
  }
  return <Component key={id} {...options} />;
}

// Module scope, like renderSection above: resolving inside the component
// body trips react-hooks/static-components ("created during render").
function renderDashboard(key) {
  const Component = getDashboardComponent(key);
  if (!Component) {
    console.error(`ControllerView: no dashboard registered for key "${key}"`);
    return null;
  }
  return <Component />;
}

/**
 * The controller page of the redesign:
 * status bar, the device's dashboard sections in
 * a primary column and a sidebar, and the side panels. The same device
 * providers (mounted by the layout, see DeviceSession) and the same
 * device-driven section walk as the current UI's Home + Dashboard;
 * the sections themselves are the current components until their redesign
 * phases replace them.
 */
export default function ControllerView() {
  useLeaveCleanup();
  return <ControllerPanels />;
}

// The device providers live in the locale layout (DeviceSession), so leaving
// this page keeps the radio connected. The microphone and the mini window
// do not stay: what plays the audio and fills the window is this page.
function useLeaveCleanup() {
  const { audio, pip } = useDeviceControlContext();
  const latest = useRef({ audio, pip });
  useEffect(() => {
    latest.current = { audio, pip };
  });
  useEffect(() => () => {
    const { audio: a, pip: p } = latest.current;
    a.stopAudio?.();
    if (p.isOpen) p.toggle();
  }, []);
}

function ControllerPanels() {
  const { device } = useDeviceStatusContext();
  const available = useMemo(
    () => (device.dashboardComponent ? [] : device.dashboard.filter(s => LAYOUT_SLOT[s.id] === 'panel').map(s => s.id)),
    [device],
  );
  return (
    <PanelsProvider available={available}>
      <ControllerBody />
    </PanelsProvider>
  );
}

// The parts every controller page has, then the body: a device that brings
// its own dashboard (the RTL-SDR workspace, `device.dashboardComponent`) gets
// DashboardBody, every other device the ATS walk. Two components, so the ATS
// hooks (More tiles, published sheets, sheet auto-close, condensed chrome)
// stay unconditional inside AtsBody and never run round a dashboard of its
// own: they read the ATS port, which is never open for the stick, and would
// close every SDR sheet at once. A family switch swaps the element
// type, so AtsBody's effects clean up (tiles, data-condensed) as it goes.
function ControllerBody() {
  const { device, detection } = useDeviceStatusContext();
  const { serial, share } = useDeviceControlContext();
  useIdentityPublisher(serial, detection);

  // The persistent banners render before the dashboardComponent escape hatch
  // (as in Dashboard.js), and both bodies show them: FirmwareBanner is the
  // only route to "this is a different firmware", so a device with its own
  // dashboard must see it too (pinned by scripts/test-devices.mjs).
  // FirmwareUpdateBanner shows only for a confirmed official radio,
  // DialVolumeBanner only once an official 2.49+ dial turned the volume.
  const banners = (
    <>
      <DemoBanner />
      {share.pendingConfig && (
        <ShareConfigBanner
          summary={share.pendingSummary}
          connected={serial.connected}
          applying={share.applying}
          applyStatus={share.applyStatus}
          onApply={share.applyPending}
          onCancel={share.cancelApply}
          onDismiss={share.dismissPending}
        />
      )}
      <FirmwareBanner
        decision={detection.decision}
        reconnectNeeded={detection.reconnectNeeded}
        berndtInfo={detection.berndtInfo}
        onConfirmBerndt={detection.confirmBerndt}
        onDismiss={detection.dismiss}
        onDismissReconnect={detection.dismissReconnect}
        onKeepChoice={detection.keepFirmwareChoice}
        onRedetect={detection.redetectFirmware}
      />
      <FirmwareUpdateBanner />
      <DialVolumeBanner />
    </>
  );

  if (device.dashboardComponent) return <DashboardBody dashboard={device.dashboardComponent} banners={banners} />;
  return <AtsBody banners={banners} />;
}

// A device's own dashboard: a key, not a component (devices cannot import
// React), resolved in bundled code by renderDashboard above. Its phone
// sheets, More tiles and auto-close are the dashboard's own business.
function DashboardBody({ dashboard, banners }) {
  const t = useTranslations('HomePage');
  return (
    <>
      <StatusBar />
      <main id="main-content" tabIndex={-1} className={S.page}>
        <h1 className={S.srOnly}>{t('title')}</h1>
        {banners}
        {renderDashboard(dashboard)}
      </main>
      <NextOverlays />
    </>
  );
}

function AtsBody({ banners }) {
  const t = useTranslations('HomePage');
  const tm = useTranslations('Controller.memory');
  const tv = useTranslations('Controller.views');
  const { device, capabilities } = useDeviceStatusContext();
  const { serial } = useDeviceControlContext();
  // Kept while the Memory/Stations sheet slides out, so its title stays put.
  const sidebarSheet = useLastSheet(SIDEBAR_SHEETS, 'memory');
  useMoreSheetTiles();
  useCondensedChrome(serial.connected);

  // The phone sheets this radio has.
  const sheets = useMemo(() => [
    ...(device.dashboard.some(s => s.id === SECTION_IDS.TUNE) ? ['tune'] : []),
    ...(device.dashboard.some(s => LAYOUT_SLOT[s.id] === 'sidebar') ? SIDEBAR_SHEETS : []),
  ], [device]);
  usePublishedSheets(sheets);
  useSheetAutoClose(serial.connected, sheets);

  const bySlot = slot => device.dashboard.filter(s => LAYOUT_SLOT[s.id] === slot);
  const sidebar = bySlot('sidebar');
  // No radio yet: the Connect card and "What is ATS Mini Controller?" are
  // the whole page (side by side on desktop) — no display, tuning, controls,
  // memory, stations or sponsor card until a radio is connected
  // (2026-09-28). On a phone the Tune, Memory and Stations sheets need a radio
  // too: the BottomBar keeps them disabled until one connects.
  const connected = serial.connected;
  const connection = bySlot('primary').find(s => s.id === SECTION_IDS.CONNECTION);

  return (
    <>
      <StatusBar />
      <div className={S.page}>
        <div className={S.banners}>{banners}</div>
        {/* One <main> round both columns: the phone sheets (Tune, Memory &
            stations; MobileSheet) stay inside the landmark the skip link and
            the "main" shortcut of screen readers go to. */}
        <main id="main-content" tabIndex={-1} className={S.layout}>
          <h1 className={S.srOnly}>{t('title')}</h1>
          {!connected ? (
            <div className={S.welcome}>
              {connection && <div className={S.section}>{renderSection(connection)}</div>}
              <div className={S.section}><IntroCard /></div>
              <AppPreview className={S.preview} />
            </div>
          ) : (
            <div className={S.primary}>
              {/* On a phone the Tune section is a sheet over the Radio view,
                  and a running tune shows its progress on the view itself. */}
              {bySlot('primary').map(section => (section.id === SECTION_IDS.TUNE ? (
                <Fragment key={section.id}>
                  <MobileSheet views={['tune']} title={tv('tune')} connected={connected}>
                    <div className={S.section}>{renderSection(section)}</div>
                  </MobileSheet>
                  <PhoneTuningStatus />
                </Fragment>
              ) : (
                <div key={section.id} className={S.section}>{renderSection(section)}</div>
              )))}
            </div>
          )}
          {connected && sidebar.length > 0 && (
            <MobileSheet
              views={SIDEBAR_SHEETS}
              title={sidebarSheet === 'stations' || !capabilities.memory ? tv('stations') : tv('memory')}
              connected={connected}
            >
              <aside className={S.sidebar} aria-label={tm('heading')}>
                {/* Above Memory & stations on desktop only (tablet has
                    it in the drawer, phones in the More sheet). It reserves its
                    box while the access probe is out, so the list below never
                    jumps down when the answer arrives. */}
                <SponsorCard reserve className={S.sidebarSponsor} />
                {sidebar.map(section => (
                  <div key={section.id} className={S.sidebarSection}>{renderSection(section)}</div>
                ))}
              </aside>
            </MobileSheet>
          )}
        </main>
      </div>
      {bySlot('panel').map(section => (
        <HostedPanel key={section.id} id={section.id} Component={getSectionComponent(section.id)} />
      ))}
      <NextOverlays />
    </>
  );
}

// With a radio connected the header and the status bar get a little lower
// (<html data-condensed>, read by their stylesheets), so display, tuning and
// controls fit a laptop screen. Leaving the controller restores them.
function useCondensedChrome(connected) {
  useEffect(() => {
    const root = document.documentElement;
    if (connected) root.setAttribute('data-condensed', '');
    else root.removeAttribute('data-condensed');
    return () => root.removeAttribute('data-condensed');
  }, [connected]);
}

// Tell the site chrome (device switcher, More sheet) what only the
// controller knows: the transport, its line rate, and whether detection has
// established the firmware.
// Which phone sheets this radio's controller has, for the BottomBar (site
// chrome, on every page): it disables the ones that are not there.
function usePublishedSheets(sheets) {
  useEffect(() => {
    publishDeviceIdentity({ sheets });
  }, [sheets]);
}

function useIdentityPublisher(serial, detection) {
  const transport = serial.connected ? serial.transport : null;
  const baudRate = serial.connected && serial.transport === 'usb' ? serial.baudRate : null;
  const identityConfirmed = Boolean(serial.connected && detection.identityConfirmed);
  useEffect(() => {
    publishDeviceIdentity({ transport, baudRate, identityConfirmed });
  }, [transport, baudRate, identityConfirmed]);
}
