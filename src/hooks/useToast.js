'use client';
import { useState, useCallback, useRef, useEffect } from 'react';

// WCAG 2.2.1: a message that disappears on its own must stay long enough to
// read; six seconds is the floor for every timed toast, whatever the caller
// asked for. Hover or focus pauses it (pauseToast / resumeToast).
export const MIN_TOAST_MS = 6000;
// More than this at once is noise: the oldest one goes.
export const MAX_TOASTS = 3;

/**
 * Notifications as a short queue (ToastStack shows `toasts`).
 * `showToast(message, type, duration, action, options)`; `dismissToast(id)`
 * removes one. `duration` 0 keeps a toast until it is dismissed.
 * `action` (optional): { label, onClick }, a button inside the toast.
 * `options.live: 'polite'` announces a warning or error politely (the stack
 * otherwise puts those in its assertive region).
 */
export default function useToast() {
  const [toasts, setToasts] = useState([]);
  const seq = useRef(0);
  // id -> { timer, deadline, remaining }; timers live outside state so
  // pausing one never re-renders the stack.
  const timers = useRef(new Map());

  useEffect(() => () => {
    for (const entry of timers.current.values()) clearTimeout(entry.timer);
  }, []);

  const remove = useCallback(id => {
    const entry = timers.current.get(id);
    if (entry) clearTimeout(entry.timer);
    timers.current.delete(id);
    setToasts(list => list.filter(item => item.id !== id));
  }, []);

  const arm = useCallback((id, ms) => {
    const timer = setTimeout(() => remove(id), ms);
    timers.current.set(id, { timer, deadline: Date.now() + ms, remaining: ms });
  }, [remove]);

  const showToast = useCallback((message, type = 'info', duration = 5000, action = null, options = null) => {
    seq.current += 1;
    const id = seq.current;
    const live = options?.live === 'polite' ? 'polite' : null;
    setToasts(list => [...list, { id, message, type, action, live }].slice(-MAX_TOASTS));
    if (duration > 0) arm(id, Math.max(duration, MIN_TOAST_MS));
  }, [arm]);

  // Trimmed toasts drop their timers too.
  useEffect(() => {
    const live = new Set(toasts.map(item => item.id));
    for (const [id, entry] of timers.current) {
      if (!live.has(id)) {
        clearTimeout(entry.timer);
        timers.current.delete(id);
      }
    }
  }, [toasts]);

  const dismissToast = remove;

  const pauseToast = useCallback(id => {
    const entry = timers.current.get(id);
    if (!entry || entry.timer == null) return;
    clearTimeout(entry.timer);
    timers.current.set(id, { timer: null, deadline: 0, remaining: Math.max(0, entry.deadline - Date.now()) });
  }, []);

  const resumeToast = useCallback(id => {
    const entry = timers.current.get(id);
    if (!entry || entry.timer != null) return;
    // Back from a pause with at least a moment to read it again.
    arm(id, Math.max(entry.remaining, 2000));
  }, [arm]);

  return { toasts, showToast, dismissToast, pauseToast, resumeToast };
}
