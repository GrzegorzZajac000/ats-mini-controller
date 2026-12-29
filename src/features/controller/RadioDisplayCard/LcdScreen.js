import { formatFrequency } from '../format';
import S from './RadioDisplayCard.module.scss';

/**
 * The radio's screen when there is no screenshot to show
 * (black LCD, green monospace): drawn from the live status frame. Purely a
 * picture of the readouts next to it, so it is hidden from assistive
 * technology; `message` replaces the frequency while there is nothing to draw.
 */
export default function LcdScreen({ status, message }) {
  const { value, unit } = formatFrequency(status?.frequencyHz, status?.mode);
  const digits = value.replace(/\s/g, '');
  const meter = Math.max(0, Math.min(1, (status?.rssi ?? 0) / 60));
  return (
    <div className={S.lcd} aria-hidden="true">
      {status && !message ? (
        <>
          <div className={S.lcdRow}>
            <span>{status.mode}</span>
            <span>{status.bandName}</span>
            {status.bandwidthIdx && <span>BW {status.bandwidthIdx}</span>}
            <span>AGC {status.agcIdx}</span>
            <span className={S.lcdSpacer} />
            {status.voltage != null && <span>{Number(status.voltage).toFixed(2)}V</span>}
          </div>
          <div className={S.lcdFreq}>
            <span className={S.lcdDigits} style={{ '--chars': Math.max(digits.length, 1) }}>{digits}</span>
            <span>{unit}</span>
          </div>
          <div className={S.lcdRow}>
            <span>S</span>
            <span className={S.lcdMeter}><span style={{ width: `${meter * 100}%` }} /></span>
            <span>VOL {status.volume ?? '—'}</span>
            <span>STEP {status.stepIdx ?? '—'}</span>
          </div>
        </>
      ) : (
        <span className={S.lcdMessage}>{message}</span>
      )}
    </div>
  );
}
