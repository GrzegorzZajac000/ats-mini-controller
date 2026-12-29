import S from './StatusPage.module.scss';

const BARS = 12;

/**
 * The radio's display tuned to 404.000 kHz with no signal.
 * Decorative: the page's heading says what happened. The labels
 * are the radio's own, which are English on every firmware.
 */
export default function OffAirDisplay() {
  return (
    <div className={S.lcd} aria-hidden="true">
      <div className={S.lcdStatus}>
        <span>BAND --</span>
        <span>MODE --</span>
        <span className={S.lcdNoSignal}>NO SIGNAL</span>
      </div>
      <div className={S.lcdFrequency}>
        404.000<span className={S.lcdUnit}>kHz</span>
      </div>
      <div className={S.lcdMeter}>
        {Array.from({ length: BARS }, (_, i) => <span key={i} style={{ height: 6 + i }} className={i === 0 ? S.lcdLit : undefined} />)}
        <span className={S.lcdS}>S0</span>
      </div>
    </div>
  );
}
