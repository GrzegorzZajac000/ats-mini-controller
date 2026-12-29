'use client';

import { useLocale } from 'next-intl';
import { useEffect } from 'react';
import sdrService from '@/sdr/SdrService';
import { registerService } from '@/sdr/sdrStore';

/**
 * Loads the SDR engine for the layout's session. SdrProvider renders this
 * through its one lazy dynamic() once the RTL-SDR family is selected, so an
 * ATS-only visitor never downloads the DSP chain and the Worker never holds
 * it; the static SdrService import below is what puts the engine into this
 * lazy chunk.
 *
 * SdrService registers itself in sdrStore when its module runs (the SDR
 * status strip and the workspace carry the same module, and may load
 * first); the call here states this component's one job and is a no-op
 * then. Nothing is undone on unmount: switching back to ATS stops the stick
 * (deviceFamily.js) but the singleton stays, so a later switch to RTL-SDR
 * finds it ready.
 *
 * It also tells the service the page's language, on mount
 * and on every switch, for the one text the engine writes itself: the media
 * session title. It lives here, not in the workspace, because the stick
 * plays on while a guide is open and the language can change there.
 */
export default function SdrSessionHost() {
  const locale = useLocale();
  useEffect(() => {
    registerService(sdrService);
  }, []);
  useEffect(() => {
    sdrService.setUiLocale(locale);
  }, [locale]);
  return null;
}
