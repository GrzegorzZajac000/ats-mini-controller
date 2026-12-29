import config from '@/const/config';
import cx from '@/ui/cx';
import S from './Cockpit.module.scss';

const SEGMENTS = 24;
const SCALE = ['S1', 'S3', 'S5', 'S7', 'S9', '+20'];

/**
 * Segmented signal meter (24 segments, accent below S9,
 * support above). A role="meter" with the RSSI as its value; not animated
 * and not a live region (it changes twice a second).
 */
export default function SMeterBar({ rssi, label }) {
  const max = config.signal.rssiMax;
  const value = Number.isFinite(rssi) ? Math.max(0, Math.min(max, rssi)) : 0;
  const lit = Math.round((value / max) * SEGMENTS);
  return (
    <div className={S.meter} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-valuetext={`${value} dBµV`}>
      <div className={S.segments} aria-hidden="true">
        {Array.from({ length: SEGMENTS }, (_, i) => (
          <span key={i} className={cx(S.segment, i < lit && (i >= SEGMENTS * (2 / 3) ? S.segmentHigh : S.segmentOn))} />
        ))}
      </div>
      <div className={S.scale} aria-hidden="true">
        {SCALE.map(mark => <span key={mark}>{mark}</span>)}
      </div>
    </div>
  );
}
