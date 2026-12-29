'use client';

// App code (not a port).
// "Add to log" on an FT8 spot row.

import { BookPlus, Check } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import Button from '@/ui/Button/Button';

// Spots added this session, by call, frequency and slot time: the button
// stays "In the log" across a re-render, a view switch and the tab's remount.
const added = new Set();
const keyOf = spot => `${spot.call}|${spot.freqHz}|${spot.atMs}`;

/** Forget the session's added spots (tests). */
export function resetLoggedSpots() {
  added.clear();
}

/**
 * The Logbook entry for a spot: the spot's slot time and frequency
 * (dial + audio), mode FT8, the band the band table finds for it (empty
 * without one), no RSSI and no SNR (FT8's figure is a score, not dB: it goes
 * in the notes), the call as the station, the RECEIVER's locator as the
 * grid (the Logbook's grid is the listener's), never shared: skipReason
 * 'decoder' keeps it off the community feed and its manual Publish.
 */
export function spotEntry(spot, { score = null, receiverGrid = '', bandName = '' } = {}) {
  const scoreText = Number.isFinite(score) ? ` · score ${score}` : '';
  // An FT4 spot (mode 'FT4') is logged as FT4; A WSPR spot
  // as WSPR, its power and SNR (dB in 2500 Hz) in the notes; anything else as FT8.
  const mode = spot.mode === 'FT4' || spot.mode === 'WSPR' ? spot.mode : 'FT8';
  const wsprText = mode === 'WSPR'
    ? `${Number.isFinite(spot.dBm) ? ` ${spot.dBm} dBm` : ''}${Number.isFinite(spot.snrDb) ? ` · SNR ${spot.snrDb} dB` : ''}`
    : '';
  return {
    utc: spot.atMs,
    freqHz: spot.freqHz,
    mode,
    bandName,
    bandwidth: '',
    rssi: null,
    snr: null,
    station: spot.call,
    grid: receiverGrid ?? '',
    shared: false,
    skipReason: 'decoder',
    notes: `${mode} ${spot.call}${spot.grid ? ` ${spot.grid}` : ''}${wsprText}${scoreText}`,
  };
}

/**
 * One button per spot row. The Logbook loads on the press (a dynamic
 * import(): no file of the decoder UI imports it statically, so it never
 * rides the decoders chunk), the result is one polite toast ("Added to the
 * log", "Already in the log"), a failure an alert. A spot added this session
 * keeps a focusable, aria-disabled button that says "In the log". Nothing is
 * published (publishHeard is never called on this path).
 */
export default function LogSpotButton({ spot, score = null, receiverGrid = '', showToast }) {
  const t = useTranslations('SdrDecoderViews');
  const key = keyOf(spot);
  const [, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const inLog = added.has(key);

  const press = async () => {
    if (inLog || busy) return;
    setBusy(true);
    try {
      const { logbookService, bandNameFor } = await import('../logSpotEntry');
      const result = await logbookService.add(spotEntry(spot, { score, receiverGrid, bandName: bandNameFor(spot.freqHz) }));
      if (result?.added) {
        added.add(key);
        showToast?.(t('spot.added', { call: spot.call }), 'success', 6000, null, { live: 'polite' });
      } else if (result?.reason === 'duplicate') {
        added.add(key);
        showToast?.(t('spot.duplicate', { call: spot.call }), 'info', 6000, null, { live: 'polite' });
      } else {
        showToast?.(t('spot.failed', { call: spot.call }), 'error', 8000);
      }
    } catch {
      showToast?.(t('spot.failed', { call: spot.call }), 'error', 8000);
    } finally {
      setBusy(false);
      setTick(n => n + 1);
    }
  };

  return (
    <Button
      variant="ghost"
      size="sm"
      icon={inLog ? Check : BookPlus}
      loading={busy}
      aria-disabled={inLog || busy || undefined}
      aria-label={inLog ? t('spot.inLogName', { call: spot.call }) : t('spot.addName', { call: spot.call })}
      data-sdr-log-spot=""
      onClick={press}
    >
      {inLog ? t('spot.inLog') : t('spot.add')}
    </Button>
  );
}
