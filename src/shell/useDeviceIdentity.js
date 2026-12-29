'use client';

import { useSyncExternalStore } from 'react';
import { getDeviceIdentity, getServerDeviceIdentity, subscribeDeviceIdentity } from './deviceIdentityStore';

/** The connected radio as the site chrome sees it (see deviceIdentityStore). */
export default function useDeviceIdentity() {
  return useSyncExternalStore(subscribeDeviceIdentity, getDeviceIdentity, getServerDeviceIdentity);
}
