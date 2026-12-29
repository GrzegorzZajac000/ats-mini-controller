'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

const COPIED_MS = 2000;
const ZERO_WIDTH = '\u200b';

/**
 * Copy feedback for a MODAL dialog. A toast cannot be used there: the toast
 * stack is not in the top layer and the page behind a modal is inert, so it
 * is neither seen nor announced. Instead: `copied` names the field just
 * copied (its button shows a check for 2 s; the button keeps its name),
 * `announcement` feeds a polite live region inside the dialog, and `failed`
 * an inline role="alert" whose text depends on what was copied (`failedKind`
 * picks the text: the password reads differently while it is shown). The same
 * text twice within the 2 s gets a zero-width space added or dropped, so the
 * live region sees a change and announces it again. `reset()` clears it all
 * (the owner calls it when the dialog's stage changes or it closes).
 */
export default function useInlineCopy({ messages, failedMessages }) {
  const [state, setState] = useState({ copied: null, announcement: '', failed: null, failures: 0 });
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const reset = useCallback(() => {
    clearTimeout(timer.current);
    setState(prev => (prev.copied === null && prev.announcement === '' && prev.failed === null && prev.failures === 0
      ? prev
      : { copied: null, announcement: '', failed: null, failures: 0 }));
  }, []);
  const copy = useCallback(async (kind, text, failedKind = kind) => {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text);
      setState(prev => ({
        copied: kind,
        announcement: prev.announcement === messages[kind] ? messages[kind] + ZERO_WIDTH : messages[kind],
        failed: null,
        failures: 0,
      }));
      timer.current = setTimeout(() => setState(prev => ({ ...prev, copied: null, announcement: '' })), COPIED_MS);
      return true;
    } catch {
      setState(prev => ({ copied: null, announcement: '', failed: failedKind, failures: prev.failures + 1 }));
      return false;
    }
  }, [messages]);
  // `failureKey` changes with every failure: rendering the alert under it makes the same message a new
  // node, which a screen reader announces again.
  return { copied: state.copied, announcement: state.announcement, failed: state.failed !== null, failedMessage: state.failed ? failedMessages[state.failed] : '', failureKey: state.failures, copy, reset };
}
