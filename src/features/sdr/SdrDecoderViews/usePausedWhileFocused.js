'use client';

// App code (not a port).
// The pause rules of an updating list (WCAG 2.2.2, the Signals grid
// pattern): the content holds still while focus is inside
// `ref` and while the "Pause updates" toggle is on, and resumes, showing
// the latest, when both end. A hidden surface (useSurfaceShown false)
// holds it too, so its memoised rows do not render for output nobody sees.
//
//   const { paused, toggle, frozen } = usePausedWhileFocused(ref, rows);
//   const shownRows = frozen(rows);
//
// `value` is what the caller would show now; `frozen(v)` is the held value
// while held, else `v`. The held value is state, adjusted during render
// (never a ref read in render).

import { Pause, Play } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import { useSurfaceShown } from '../surfaceShown';

export function usePausedWhileFocused(ref, value) {
  const shown = useSurfaceShown();
  const [held, setHeld] = useState(false);
  const [inside, setInside] = useState(false);
  const [kept, setKept] = useState(value);
  const paused = held || inside;
  const holding = paused || !shown;
  // Not holding: follow the latest (the adjust-during-render pattern).
  if (!holding && kept !== value) setKept(value);
  const showing = holding ? kept : value;

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const onIn = () => setInside(true);
    const onOut = event => {
      if (event.relatedTarget && el.contains(event.relatedTarget)) return;
      setInside(false);
    };
    el.addEventListener('focusin', onIn);
    el.addEventListener('focusout', onOut);
    if (el.contains(el.ownerDocument.activeElement)) setInside(true);
    return () => {
      el.removeEventListener('focusin', onIn);
      el.removeEventListener('focusout', onOut);
    };
  }, [ref]);

  const toggle = useCallback(() => setHeld(on => !on), []);
  const frozen = useCallback(next => (holding ? showing : next), [holding, showing]);
  return { paused, held, inside, toggle, frozen, value: showing };
}

/** The "Pause updates" toggle (aria-pressed), above the list. */
export function PauseToggle({ held, onToggle, className }) {
  const t = useTranslations('SdrDecoderViews');
  return (
    <Button
      variant={held ? 'secondary' : 'ghost'}
      size="sm"
      icon={held ? Play : Pause}
      aria-pressed={held}
      onClick={onToggle}
      className={className}
    >
      {t('pause')}
    </Button>
  );
}

/** The note BELOW the list (a note above it moved rows under the pointer). */
export function PauseNote({ held, inside, className }) {
  const t = useTranslations('SdrDecoderViews');
  return <p className={className}>{held ? t('paused') : inside ? t('pausedFocus') : ''}</p>;
}

export default usePausedWhileFocused;
