'use client';

// App code (not a port).
// The CTCSS / DCS badge of a VFO:
// while a `tones` decoder reads this VFO and has heard a tone, "CTCSS 88.5"
// or "DCS 023N" under the frequency, plain text (no live region: it is a
// reading, WCAG 4.1.3 only for the change), and for CTCSS "Use as squelch
// tone", the same setter as the Radio section's tone list. A change of tone
// is said once in a status region mounted while the run reads this VFO; a
// tone already heard when the bar mounts (the language switch's remount)
// is not news.

import { memo, useEffect, useId, useRef } from 'react';
import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useDecoderTone } from '../useDecoderTone';
import { useSdrFormat } from '../useSdrFormat';
import S from './VfoBar.module.scss';

const WRAP = Object.freeze({ flexWrap: 'wrap', rowGap: 'var(--space-1)' });

function ToneLine({ vfoId, ctcssHz }) {
  const t = useTranslations('SdrWorkspace');
  const fmt = useSdrFormat();
  const { service } = useSdr();
  const { running, tone } = useDecoderTone(vfoId);
  const id = useId();
  const sayRef = useRef(null);
  const text = !tone ? '' : tone.kind === 'ctcss'
    ? t('tone.ctcss', { value: fmt.number(Number(tone.value), 1, 1) })
    : t('tone.dcs', { value: `${String(tone.value).padStart(3, '0')}${tone.inverted ? 'I' : 'N'}` });
  const set = tone?.kind === 'ctcss' && Number(tone.value) === ctcssHz;

  // One announcement per change of tone (or of "set as squelch tone").
  const said = useRef(null);
  const news = !tone ? '' : set ? t('tone.setSay', { id: vfoId, value: fmt.number(Number(tone.value), 1, 1) }) : t('tone.heard', { id: vfoId, tone: text });
  useEffect(() => {
    if (said.current === null) {
      said.current = news;
      return;
    }
    if (news === said.current) return;
    said.current = news;
    // A tone that goes empties the region: its words are no longer true,
    // and the same tone heard again is then a change that is said.
    if (sayRef.current) sayRef.current.textContent = news;
  }, [news]);

  return (
    <>
      {tone && (
        // The RDS line's look (no CSS of its own: VfoBar's module rides
        // every page's initial CSS, budget ±0), wrapping for long labels.
        <p className={S.rds} style={WRAP} data-sdr-tone={tone.kind}>
          <span id={`${id}-tone`} className={S.rdsName}>{text}</span>
          {tone.kind === 'ctcss' && (
            // Kept mounted once set (a face that changes, aria-disabled), so
            // focus stays on it after the press (2.4.3).
            <Button
              variant="ghost"
              size="sm"
              aria-describedby={`${id}-tone`}
              aria-disabled={set || undefined}
              onClick={() => {
                if (set) return;
                service?.setVfoCtcssHz?.(vfoId, Number(tone.value));
              }}
            >
              {set ? t('tone.isSet') : t('tone.use')}
            </Button>
          )}
        </p>
      )}
      {/* Mounted while a tones run reads this VFO (from its start, before
          any tone): no extra status region in the bar otherwise. */}
      {running && <VisuallyHidden ref={sayRef} role="status" />}
    </>
  );
}

export default memo(ToneLine);
