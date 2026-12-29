/* Contract: a capture of a file stops by itself when the
 * file ends (auto-stop `fileEnded`): that is expected news, a polite toast
 * in words of its own, through the recording toast policy (useSdrNews). A
 * Record press at a speed other than 1x is refused (`speed`) with its own
 * reason, not "could not write the file". */
import { useEffect } from 'react';
import { act } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { useTranslations } from 'next-intl';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { toastStartRefusal } from '../recordingToast';
import useSdrNews from '../useSdrNews';

function News() {
  useSdrNews();
  return null;
}

function Grab({ onT }) {
  const t = useTranslations('SdrRecording');
  useEffect(() => onT(t), [onT, t]);
  return null;
}

describe('file news', () => {
  it('the file ending a capture is a polite toast of its own', () => {
    const { control } = renderWithDevice(<News />);
    act(() => eventBus.emit('sdrRecordingAutoStopped', 'fileEnded'));
    expect(control.toast.showToast).toHaveBeenCalledTimes(1);
    expect(control.toast.showToast).toHaveBeenCalledWith(
      'Recording stopped — the file ended. Play it again to record more.', 'warning', undefined, null, { live: 'polite' },
    );
  });

  it('a Record press refused at another speed says to go back to 1x', () => {
    let translate = null;
    renderWithDevice(<Grab onT={t => { translate = t; }} />);
    const showToast = vi.fn();
    toastStartRefusal(showToast, translate, { ok: false, reason: 'speed' });
    expect(showToast).toHaveBeenCalledWith(
      'Set the playback speed to 1× first: recordings keep real time.', 'warning', undefined, null, { live: 'polite' },
    );
  });
});
