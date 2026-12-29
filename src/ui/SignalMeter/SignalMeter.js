import cx from '../cx';
import S from './SignalMeter.module.scss';

const BARS = 5;

/**
 * Five-bar signal glyph. Decorative: the owner shows the
 * value as text beside it ("RSSI 42 dBµV"). `level` is 0–5.
 */
export default function SignalMeter({ level = 0, className }) {
  const lit = Math.max(0, Math.min(BARS, Math.round(level)));
  return (
    <span className={cx(S.meter, className)} aria-hidden="true">
      {Array.from({ length: BARS }, (_, i) => (
        <span key={i} className={cx(S.bar, i < lit && S.on)} style={{ height: `${6 + i * 3}px` }} />
      ))}
    </span>
  );
}

/** Map RSSI (dBµV, 0–127 from the SI4732) onto the five bars. */
export function rssiToLevel(rssi) {
  if (!Number.isFinite(rssi) || rssi <= 5) return 0;
  if (rssi < 15) return 1;
  if (rssi < 25) return 2;
  if (rssi < 35) return 3;
  if (rssi < 45) return 4;
  return 5;
}
