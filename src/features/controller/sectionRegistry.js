// Section id → component for the controller (ControllerView.js). The four
// side panels still host their original bodies (Propagation, Audio,
// Logbook, Terminal). Null-prototype: a plain `{}` would let a section id of
// 'toString'/'constructor' resolve through Object.prototype to a function.
import dynamic from 'next/dynamic';
import AudioPanel from '@/components/AudioPanel/AudioPanel';
import LogbookPanel from '@/components/LogbookPanel/LogbookPanel';
import PropagationPanel from '@/components/PropagationPanel/PropagationPanel';
import Terminal from '@/components/Terminal/Terminal';
import { SECTION_IDS } from '@/devices/sections';
import ConnectCard from './ConnectCard/ConnectCard';
import ControlsCard from './ControlsCard/ControlsCard';
import MemoryStationsSidebar from './MemoryStationsSidebar/MemoryStationsSidebar';
import RadioDisplayCard from './RadioDisplayCard/RadioDisplayCard';
import TuneSection from './TuneSection';

export const SECTION_COMPONENTS = Object.freeze({
  __proto__: null,
  [SECTION_IDS.CONNECTION]: ConnectCard,
  [SECTION_IDS.DISPLAY]: RadioDisplayCard,
  [SECTION_IDS.TUNE]: TuneSection,
  [SECTION_IDS.CONTROLS]: ControlsCard,
  [SECTION_IDS.MEMORY]: MemoryStationsSidebar,
  [SECTION_IDS.PROPAGATION]: PropagationPanel,
  [SECTION_IDS.AUDIO]: AudioPanel,
  [SECTION_IDS.LOGBOOK]: LogbookPanel,
  [SECTION_IDS.TERMINAL]: Terminal,
});

/** The component for a dashboard section id, or null. */
export function getSectionComponent(id) {
  return SECTION_COMPONENTS[id] || null;
}

// Whole-dashboard components for devices that name one in
// `device.dashboardComponent` (a string key — devices are plain-Node
// reachable and cannot import React). ControllerView's escape hatch renders
// the resolved component instead of walking dashboard sections.
//
// Loaded lazily behind ONE inline `dynamic(() => import(...), { ssr: false })`
// per entry — the SDR workspace must not bloat the initial bundle, and
// WebUSB only exists client-side anyway. No named loader shared with a
// prefetch, no second import() site: both made Turbopack emit the client
// code into an SSR chunk for the bridge host and the radio dock.
const DASHBOARD_COMPONENTS = Object.freeze({
  __proto__: null,
  sdr: dynamic(() => import('@/features/sdr/SdrWorkspace/SdrWorkspace'), { ssr: false }),
});

/** The whole-dashboard component for a device's dashboard key, or null. */
export function getDashboardComponent(key) {
  return (key && DASHBOARD_COMPONENTS[key]) || null;
}
