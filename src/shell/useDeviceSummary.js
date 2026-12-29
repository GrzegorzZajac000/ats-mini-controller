'use client';

import { useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';
import { formatFirmwareVersion } from '@/const/firmware';
import { getServerSnapshot, getSnapshot, subscribe } from '@/sdr/sdrStore';
import { DEVICE_FAMILY_RTL_SDR, useDeviceFamily } from './deviceFamilyStore';
import useDeviceIdentity from './useDeviceIdentity';

const FIRMWARES = ['official', 'monster', 'berndt'];

// Only what the chrome shows of the stick, each as a primitive: the store
// notifies on every session change (settings, VFOs, status), and a selected
// string re-renders the header only when the name or the tuner changes, not
// at the rate settings move. The selectors read the same snapshot the store
// hands React (getSnapshot re-reads a quiet store once).
const stickName = snapshot => snapshot.deviceInfo?.label?.replace(/^RTL-SDR\s+/i, '') || null;
const stickTuner = snapshot => snapshot.deviceInfo?.tuner || null;
const getStickName = () => stickName(getSnapshot());
const getStickTuner = () => stickTuner(getSnapshot());
const getIsFile = () => getSnapshot().deviceInfo?.file != null;
const getServerIsFile = () => false;
const getServerStickName = () => stickName(getServerSnapshot());
const getServerStickTuner = () => stickTuner(getServerSnapshot());

/**
 * How the chrome names the connected radio. ATS: the firmware, only once
 * detection has established it (identityConfirmed), because before that the
 * active profile is a default, not a finding. `short` ("Official 2.38") or
 * null; `subtitle` for the ATS device option. RTL-SDR: `short` is the stick
 * ("Blog V4 · R828D", null without one) and `sdrSubtitle` its option's
 * description (null stick: undefined, the option keeps its generic line).
 * The stick is read from sdrStore with useSyncExternalStore: the header sits
 * outside DeviceSession, so useSdr() is not there, and the store is the part
 * of the SDR session that costs the initial bundle nothing. It selects the
 * stick's name and tuner only (see the selectors above).
 */
export default function useDeviceSummary() {
  const t = useTranslations('AppShell.device');
  const identity = useDeviceIdentity();
  const family = useDeviceFamily();
  const name = useSyncExternalStore(subscribe, getStickName, getServerStickName);
  const tuner = useSyncExternalStore(subscribe, getStickTuner, getServerStickTuner);
  const stick = name ? t('rtlSdrStick', { stick: name, tuner: tuner || 'none' }) : null;
  const file = useSyncExternalStore(subscribe, getIsFile, getServerIsFile);
  const sdrSubtitle = stick ? t(file ? 'rtlSdrFile' : 'rtlSdrDetected', { summary: stick }) : undefined;

  const known = identity.connected && identity.identityConfirmed && FIRMWARES.includes(identity.profileId);
  if (!known) {
    return { short: family === DEVICE_FAMILY_RTL_SDR ? stick : null, subtitle: t('atsMiniDescription'), sdrSubtitle, identity };
  }
  const firmware = t(`firmware.${identity.profileId}`);
  const version = formatFirmwareVersion(identity.version);
  return {
    short: family === DEVICE_FAMILY_RTL_SDR ? stick : [firmware, version].filter(Boolean).join(' '),
    subtitle: version ? t('detected', { firmware, version }) : t('detectedNoVersion', { firmware }),
    sdrSubtitle,
    identity,
  };
}
