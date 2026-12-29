'use client';
import { useState, useRef, useCallback, useEffect, useSyncExternalStore } from 'react';
import { track } from '@/analytics/track';

// Document Picture-in-Picture (Chromium ≥116, desktop only). The PiP window
// shares the JS context with the opener, so serialService/EventBus keep
// working — we only need a DOM node inside the PiP document to portal into.

const noopSubscribe = () => () => {};
const getSupportSnapshot = () =>
  typeof window !== 'undefined' && 'documentPictureInPicture' in window;
const getFalseServerSnapshot = () => false;

// The PiP document starts empty — clone the app's stylesheets into it so
// SCSS-module class names resolve (standard Document PiP pattern). Same-origin
// sheets are inlined; cross-origin ones (cssRules throws) are re-linked.
const copyStyleSheets = pipWindow => {
  [...document.styleSheets].forEach(sheet => {
    try {
      const css = [...sheet.cssRules].map(rule => rule.cssText).join('');
      const style = pipWindow.document.createElement('style');
      style.textContent = css;
      pipWindow.document.head.appendChild(style);
    } catch {
      if (sheet.href) {
        const link = pipWindow.document.createElement('link');
        link.rel = 'stylesheet';
        link.href = sheet.href;
        if (sheet.media?.mediaText) link.media = sheet.media.mediaText;
        pipWindow.document.head.appendChild(link);
      }
    }
  });
};

// Copies the opener's appearance onto the PiP document's root. The canvas
// colour is read back from the opener's body rather than hard-coded, so the
// window matches whichever interface and theme opened it.
export const mirrorAppearance = target => {
  const source = document.documentElement;
  const theme = source.getAttribute('data-theme');
  if (theme) target.setAttribute('data-theme', theme);
  else target.removeAttribute('data-theme');
  target.className = source.className;
  target.style.background = getComputedStyle(document.body).backgroundColor;
};

export default function useDocumentPip({ width = 360, height = 240, title = '' } = {}) {
  const supported = useSyncExternalStore(
    noopSubscribe, getSupportSnapshot, getFalseServerSnapshot,
  );
  // The portal target inside the PiP document; null while closed.
  const [container, setContainer] = useState(null);
  // The API object exists but the browser refuses to ever open a window
  // (disabled by settings/enterprise policy, or we are framed). Latched on the
  // first such refusal so the caller can drop the button instead of offering a
  // control that silently does nothing.
  const [blocked, setBlocked] = useState(false);
  const pipWindowRef = useRef(null);

  const open = useCallback(async () => {
    if (!getSupportSnapshot()) return;
    if (pipWindowRef.current) {
      pipWindowRef.current.focus();
      return;
    }
    let pipWindow;
    try {
      pipWindow = await window.documentPictureInPicture.requestWindow({ width, height });
    } catch (err) {
      // NotSupportedError = permanently unavailable here; NotAllowedError with
      // no transient activation is retryable (gesture expired, or a browser
      // PiP session is already active), so only the former latches.
      if (err?.name === 'NotSupportedError') setBlocked(true);
      return;
    }
    track('feature_use', { feature: 'mini_window' });
    copyStyleSheets(pipWindow);
    pipWindow.document.title = title;
    pipWindow.document.documentElement.lang = document.documentElement.lang || 'en';
    // The appearance travels with the window: the forced theme (data-theme)
    // and the font classes next/font puts on <html>, kept in sync while the
    // window is open. "System" needs nothing: the PiP document evaluates
    // prefers-color-scheme itself.
    const syncAppearance = () => mirrorAppearance(pipWindow.document.documentElement);
    syncAppearance();
    const observer = new MutationObserver(syncAppearance);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    pipWindow.document.body.style.margin = '0';

    const root = pipWindow.document.createElement('div');
    pipWindow.document.body.appendChild(root);

    // Fired when the user closes the PiP window (or close() is called);
    // unmounts the portal without touching the main app.
    pipWindow.addEventListener('pagehide', () => {
      observer.disconnect();
      pipWindowRef.current = null;
      setContainer(null);
    });

    pipWindowRef.current = pipWindow;
    setContainer(root);
  }, [width, height, title]);

  const close = useCallback(() => {
    // close() triggers pagehide, which resets the state above.
    pipWindowRef.current?.close();
  }, []);

  // Toggle lives here (not in the caller) so it can read the window ref
  // instead of `container` state — that keeps its identity stable for the
  // memoized components it is passed to.
  const toggle = useCallback(() => {
    if (pipWindowRef.current) pipWindowRef.current.close();
    else open();
  }, [open]);

  // Leaving the page (locale switch, navigation) closes the orphan window.
  useEffect(() => () => pipWindowRef.current?.close(), []);

  return {
    // Feature detection is the whole gate: Document PiP is desktop-only on
    // every engine that ships it (Chrome 116+ desktop, Firefox 151+ desktop;
    // Android/iOS builds do not expose the interface at all), so mobile
    // browsers report false here and the caller renders no button. A UA or
    // `pointer: coarse` check would be worse — it would also hide the button
    // on touchscreen laptops and convertibles, where the API works.
    supported: supported && !blocked,
    container,
    isOpen: container != null,
    open,
    close,
    toggle,
  };
}
